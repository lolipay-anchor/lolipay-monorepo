import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { signingCutoffSecs } from '../config/contract-limits';
import { PrismaService } from '../prisma/prisma.service';
import { RecoveredFigureMovedError, StellarReadService } from '../stellar/stellar-read.service';
import { AppConfigService } from '../config/app-config.service';
import { ConfigCache } from '../config/config-cache';
import { OrderStatusService, disputeUnchecked } from './order-status.service';
import { mapRoles, Flow, getFiatPayer, requireLp } from './order.params';
import { describeContractError, describeStakingError } from './contract-error';
import { canDispute, holderOf } from './dispute.util';
import { DISPUTE_HOLDER } from './dispute-statement.sentences';
import { providerStoodDown } from '../lp/lp-standing';
import { assertResolverMayRead } from '../auth/resolver-scope';

export const RECOVERED_FIGURE_MOVED_SENTENCE =
  'Nothing was sent this time, because the recovered figure on the chain was not the one this page showed. This is usually because an earlier recovery went through. If the amount field is empty now, the figure below is the new one. Check it before you type again. If your amount is still there, this page has not read the new figure yet. Reload it before you try again.';

export const NO_LOCK_TO_SIGN =
  'This order has no lock to sign now, and nothing was signed this time. Reload the page. If the order is closed or no longer listed, do not lock USDC for it.';

const CLOCK_SKEW_MARGIN_SECS = 900n;
const ESCROW_INVALID_STATE_RE = /Error\(Contract,\s*#9\)/i;

@Injectable()
export class OrderTxService {
  private readonly log = new Logger('OrderTxService');

  constructor(
    private prisma: PrismaService,
    private stellar: StellarReadService,
    private cfg: AppConfigService,
    private status: OrderStatusService,
  ) {}

  private escrowBuildFailure(
    fn: string,
    order: { id: string; tradeId: string; contractId?: string | null },
    err: unknown,
  ): ConflictException | ServiceUnavailableException {
    const raw = err instanceof Error ? err.message : String(err);
    const contractProblem = describeContractError(err);
    if (!contractProblem) {
      console.error(`${fn} error:`, raw);
      return new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
    if (ESCROW_INVALID_STATE_RE.test(raw)) {
      this.stellar.evictTradeStatus(this.status.contractIdFor(order), order.tradeId);
    }
    this.log.warn(`${fn} refused by the escrow for order ${order.id}: ${contractProblem} — ${raw}`);
    return new ConflictException(contractProblem);
  }

  async buildMarkFiatPaidTx(
    orderId: string,
    callerAddress: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const lp = requireLp(order);
    const fiatPayer = getFiatPayer(order.flow as Flow, order.userAddress, lp.stellarAddress);
    if (callerAddress !== fiatPayer) {
      throw new ForbiddenException('only the fiat payer may build this transaction');
    }

    const currentOrder = await this.status.refreshOrderStatus(orderId, order);

    if (currentOrder.status !== 'FUNDED') {
      throw new ConflictException('order must be in FUNDED status to mark fiat paid');
    }

    if (order.flow !== 'TOP_UP') {
      const config = await this.config();
      if (config.requireProof && !currentOrder.proofUrl) {
        throw new BadRequestException('payment proof required before marking paid');
      }
    }

    try {
      return await this.stellar.buildMarkFiatPaidTx(
        this.status.contractIdFor(currentOrder),
        callerAddress,
        currentOrder.tradeId,
        Number(currentOrder.flow === 'TOP_UP' ? currentOrder.payDeadline : currentOrder.confirmDeadline),
      );
    } catch (err) {
      throw this.escrowBuildFailure('buildMarkFiatPaidTx', currentOrder, err);
    }
  }

  async buildCreateTradeTx(
    orderId: string,
    callerAddress: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const lp = requireLp(order);
    const flow = order.flow as Flow;
    const roles = mapRoles(flow, order.userAddress, lp.stellarAddress);

    if (callerAddress !== roles.usdcProvider) {
      throw new ForbiddenException('only the usdc_provider may build this transaction');
    }

    const currentOrder = await this.status.refreshOrderStatus(orderId, order);

    const preChainCreateStatuses = ['MATCHED', 'AWAITING_ONCHAIN'];
    if (!preChainCreateStatuses.includes(currentOrder.status)) {
      throw new ConflictException(NO_LOCK_TO_SIGN);
    }
    if (await providerStoodDown(this.prisma, lp.id)) throw new ConflictException(NO_LOCK_TO_SIGN);
    if (signingCutoffSecs(Number(currentOrder.payDeadline)) * 1000 <= Date.now()) {
      throw new ConflictException('the signing window for this order has closed; it will expire on its own');
    }

    try {
      return await this.stellar.buildCreateTradeTx({
        contractId: this.status.contractIdFor(currentOrder),
        tradeIdHex: currentOrder.tradeId,
        usdcProvider: roles.usdcProvider,
        usdcRecipient: roles.usdcRecipient,
        confirmer: roles.confirmer,
        usdcAmount: currentOrder.usdcAmount,
        fiatAmount: currentOrder.fiatAmount,
        fiatCurrency: currentOrder.fiatCurrency,
        flow: currentOrder.flow,
        platformFeeBps: currentOrder.platformFeeBps,
        lpFeeBps: currentOrder.lpFeeBps,
        platformWallet: currentOrder.platformWallet,

        lpWallet: currentOrder.lpWallet ?? lp.stellarAddress,
        payDeadline: currentOrder.payDeadline,
        confirmDeadline: currentOrder.confirmDeadline,
        disputeDeadline: currentOrder.disputeDeadline,
      });
    } catch (err) {
      throw this.escrowBuildFailure('buildCreateTradeTx', currentOrder, err);
    }
  }

  async buildConfirmReleaseTx(
    orderId: string,
    callerAddress: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const lp = requireLp(order);
    const flow = order.flow as Flow;
    const roles = mapRoles(flow, order.userAddress, lp.stellarAddress);

    if (callerAddress !== roles.confirmer) {
      throw new ForbiddenException('only the confirmer may build this transaction');
    }

    const currentOrder = await this.status.refreshOrderStatus(orderId, order);

    if (currentOrder.status !== 'FIAT_PAID') {
      throw new ConflictException('order must be in FIAT_PAID status to confirm release');
    }

    try {
      return await this.stellar.buildConfirmReleaseTx(
        this.status.contractIdFor(currentOrder),
        callerAddress,
        currentOrder.tradeId,
      );
    } catch (err) {
      throw this.escrowBuildFailure('buildConfirmReleaseTx', currentOrder, err);
    }
  }

  async buildRaiseDisputeTx(
    orderId: string,
    callerAddress: string,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    const isParty =
      callerAddress === order.userAddress || callerAddress === order.lp?.stellarAddress;
    if (!isParty) {
      const resolver = await this.stellar
        .readEscrowResolver(this.status.contractIdFor(order))
        .catch(() => null);
      if (resolver === null || callerAddress !== resolver) {
        throw new ForbiddenException(
          'only a trade party or the escrow resolver may raise a dispute',
        );
      }
    }

    const currentOrder = await this.status.withPostSettleDeadline(await this.status.refreshOrderStatus(orderId, order));
    if (!canDispute(currentOrder)) {
      throw new ConflictException(
        `A dispute cannot be opened on this order now. One may already be open on it, or the time for it may be over. Reload the page to check. If you do not find the order there, write to support@lolipay.app and name case #${orderId.slice(-6).toUpperCase()}.`,
      );
    }
    const callerRole = callerAddress === order.userAddress ? 'user' : callerAddress === order.lp?.stellarAddress ? 'lp' : null;
    if (callerRole) await this.assertCallerMayRaise(currentOrder, callerRole);
    let built;
    try {
      built = await this.stellar.buildRaiseDisputeTx(
        this.status.contractIdFor(currentOrder),
        callerAddress,
        currentOrder.tradeId,
      );
    } catch (err) {
      throw this.escrowBuildFailure('buildRaiseDisputeTx', currentOrder, err);
    }
    if (callerRole) await this.assertCallerMayRaise(currentOrder, callerRole, { attempts: 1 });
    return built;
  }

  private async assertCallerMayRaise(order: any, role: 'user' | 'lp', opts?: { attempts: number }): Promise<void> {
    let live;
    try {
      live = await this.stellar.getTradeStatusStrict(this.status.contractIdFor(order), order.tradeId, opts);
    } catch {
      throw disputeUnchecked(order.id);
    }
    if (!live) throw disputeUnchecked(order.id);
    if (holderOf(order) === role || holderOf({ flow: order.flow, status: live.status }) === role) {
      throw new ConflictException(DISPUTE_HOLDER(order.id));
    }
    if (live.status === 'DISPUTED') {
      throw new ConflictException('A dispute cannot be opened on this order now. Reload the page to see its status.');
    }
  }

  private async assertDisputeSigner(contractId: string, callerAddress: string, contract: 'escrow' | 'staking contract'): Promise<void> {
    let signers: { resolver: string; admin: string };
    try {
      signers = await this.stellar.readDisputeSigners(contractId);
    } catch (err) {
      console.error('readDisputeSigners error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException(
        'cannot read who may settle this dispute right now — refusing rather than sending you to sign something that will be rejected',
      );
    }
    if (this.cfg.resolverAddress) {
      if (callerAddress !== signers.resolver) {
        const only =
          contract === 'escrow'
            ? `the escrow lets only its resolver ${signers.resolver} settle this dispute`
            : `the staking contract lets only its resolver ${signers.resolver} slash a provider`;
        throw new ForbiddenException(`${only}; ${callerAddress} is not it`);
      }
      return;
    }
    if (callerAddress !== signers.resolver && callerAddress !== signers.admin) {
      const rule =
        contract === 'escrow'
          ? `the escrow lets only its resolver ${signers.resolver} settle this dispute, or its admin ${signers.admin} once the resolver's day has passed`
          : `the staking contract lets only its resolver ${signers.resolver} or its admin ${signers.admin} slash a provider`;
      throw new ForbiddenException(`${rule}; ${callerAddress} is neither`);
    }
  }

  async buildResolveTx(
    orderId: string,
    callerAddress: string,
    outcome: 'release' | 'refund',
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');

    await this.assertDisputeSigner(this.status.contractIdFor(order), callerAddress, 'escrow');
    const currentOrder = await this.status.refreshOrderStatus(orderId, order);
    if (currentOrder.status !== 'DISPUTED') {
      throw new ConflictException('order is not in DISPUTED status');
    }
    try {
      return await this.stellar.buildResolveTx(
        this.status.contractIdFor(currentOrder),
        callerAddress,
        currentOrder.tradeId,
        outcome,
      );
    } catch (err) {
      throw this.escrowBuildFailure('buildResolveTx', currentOrder, err);
    }
  }

  async buildSlashTx(
    orderId: string,
    callerAddress: string,
    amount: bigint,
    role: string,
    expectedRecovered: bigint,
  ): Promise<{ xdr: string; networkPassphrase: string }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { lp: true },
    });
    if (!order) throw new NotFoundException('order not found');
    if (role === 'resolver') {
      await assertResolverMayRead(this.stellar, order, this.status.contractIdFor(order), callerAddress);
    }
    await this.assertDisputeSigner(this.cfg.stakingContractId, callerAddress, 'staking contract');
    const lp = requireLp(order);

    if (amount <= 0n) {
      throw new BadRequestException('amount must be positive');
    }

    const current = await this.status.refreshOrderStatus(orderId, order);
    const flow = current.flow as Flow;

    if (current.status === 'RELEASED' || current.status === 'REFUNDED') {
      const providerDefaulted = flow === 'TOP_UP' && current.status === 'REFUNDED';
      const recipientDefaulted = flow === 'WITHDRAW' && current.status === 'RELEASED';
      if (!providerDefaulted && !recipientDefaulted) {
        throw new ConflictException(
          'this settlement left the user holding the money, not the provider — there is no provider bond to draw on',
        );
      }
    } else if (current.status !== 'DISPUTED') {
      throw new ConflictException(
        'a slash is restitution after settlement — this order has not settled, and while it has not, releasing or refunding the escrow is the remedy',
      );
    }

    let chain;
    try {
      chain = await this.stellar.getTradeStatusStrict(
        this.status.contractIdFor(current),
        current.tradeId,
      );
    } catch (err) {
      console.error('buildSlashTx chain read:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException(
        'cannot read the verdict on chain right now — refusing rather than sending you to sign something that will be rejected',
      );
    }
    if (!chain) {
      throw new ConflictException('the escrow has no record of this trade');
    }
    if (typeof chain.liabilityEstablished !== 'boolean') {
      throw new ServiceUnavailableException(
        'the deployed escrow did not report whether liability was established — refusing rather than guessing at a verdict',
      );
    }
    if (!chain.liabilityEstablished) {
      throw new ConflictException(
        'no liability has been established on this trade — resolving a dispute against the party holding the money is what establishes it, and the contract will refuse a slash until then',
      );
    }
    const deadline = chain.slashDeadline ?? 0n;
    if (deadline === 0n) {
      throw new ConflictException(
        'the slash window on this trade has been closed by an exonerating verdict',
      );
    }
    if (BigInt(Math.floor(Date.now() / 1000)) > deadline + CLOCK_SKEW_MARGIN_SECS) {
      throw new ConflictException(
        'the window to slash this trade closed some time ago — the bond is no longer reachable for it',
      );
    }

    const { recovered, remaining } = await this.slashState(current);
    if (recovered !== expectedRecovered) {
      throw new ConflictException(RECOVERED_FIGURE_MOVED_SENTENCE);
    }
    if (remaining <= 0n) {
      throw new ConflictException(
        'this trade has already been recovered in full — nothing is left to take',
      );
    }
    if (amount > remaining) {
      throw new BadRequestException(
        `amount exceeds what is left on this trade — ${recovered} of ${order.usdcAmount} base units has already been recovered, leaving ${remaining}`,
      );
    }

    try {
      return await this.stellar.buildSlashTx(
        callerAddress,
        lp.stellarAddress,
        current.tradeId,
        amount,
        expectedRecovered,
      );
    } catch (err) {
      if (err instanceof RecoveredFigureMovedError) {
        throw new ConflictException(RECOVERED_FIGURE_MOVED_SENTENCE);
      }
      const raw = err instanceof Error ? err.message : String(err);
      const contractProblem = describeStakingError(err);
      if (contractProblem) {
        this.log.warn(
          `buildSlashTx refused by the staking contract for order ${orderId}: ${contractProblem} — ${raw}`,
        );
        throw new ConflictException(contractProblem);
      }
      console.error('buildSlashTx error:', raw);
      throw new ServiceUnavailableException('Stellar RPC unavailable, retry later');
    }
  }

  stakingContractId(): string {
    return this.cfg.stakingContractId;
  }

  async orderForSlashState(
    orderId: string,
    caller?: { role: string; address: string },
  ): Promise<{ tradeId: string; usdcAmount: bigint; contractId: string | null }> {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('order not found');
    if (caller?.role === 'resolver') {
      await assertResolverMayRead(this.stellar, order, this.status.contractIdFor(order), caller.address);
    }
    return {
      tradeId: order.tradeId,
      usdcAmount: order.usdcAmount,
      contractId: order.contractId,
    };
  }

  async slashState(order: {
    tradeId: string;
    usdcAmount: bigint;
    contractId?: string | null;
  }): Promise<{
    tradeAmount: bigint;
    recovered: bigint;
    remaining: bigint;
    deadline: number | null;
    liabilityEstablished: boolean | null;
  }> {
    let recovered: bigint;
    try {
      recovered = await this.stellar.getSlashedSoFar(order.tradeId);
    } catch (err) {
      console.error('slashState error:', err instanceof Error ? err.message : String(err));
      throw new ServiceUnavailableException(
        'cannot read how much has already been recovered on this trade — refusing rather than risking a double recovery',
      );
    }
    let deadline: number | null = null;
    let liabilityEstablished: boolean | null = null;
    try {
      const chain = await this.stellar.getTradeStatusStrict(
        order.contractId ?? this.cfg.escrowContractId,
        order.tradeId,
      );
      if (chain) {
        liabilityEstablished =
          typeof chain.liabilityEstablished === 'boolean' ? chain.liabilityEstablished : null;
        const d = chain.slashDeadline ?? 0n;
        deadline = d > 0n ? Number(d) : null;
      }
    } catch (err) {
      console.error('slashState chain read:', err instanceof Error ? err.message : String(err));
    }

    const remaining = order.usdcAmount - recovered;
    return {
      tradeAmount: order.usdcAmount,
      recovered,
      remaining: remaining > 0n ? remaining : 0n,
      deadline,
      liabilityEstablished,
    };
  }

  private configCache = new ConfigCache();
  private config() {
    return this.configCache.read(this.prisma, this.cfg.platformWallet);
  }
}
