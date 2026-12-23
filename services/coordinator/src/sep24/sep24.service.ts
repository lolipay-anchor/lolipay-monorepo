import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { providerPageOrNull } from '../kyc/provider-page';
import { acceptedForFunds, popupMayOfferVendor } from '../kyc/screening-requirement';
import { KycStatus, OrderStatus, Prisma, Rail } from '../generated/prisma/client';
import { RESOLVER_WINDOW_SECS, signingCutoffSecs } from '../config/contract-limits';
import { refundOpensAt } from '../order/dispute.util';
import { RefundSignerService } from '../stellar/refund-signer.service';
import { StrKey } from '@stellar/stellar-sdk';
import { PrismaService } from '../prisma/prisma.service';
import { IDENTITY_TRY_AGAIN_SENTENCE, Sep12Service, needsNewSession } from '../kyc/sep12.service';
import { RateService } from '../rate/rate.service';
import { OrderService, validatePaymentDestination } from '../order/order.service';
import { OrderTxService } from '../order/order-tx.service';
import { OrderStatusService, REFRESH_FROM_CHAIN_STATUSES } from '../order/order-status.service';
import { accountOf } from '../sep10/account-signers.service';
import { AppConfigService } from '../config/app-config.service';
import { baseUnitsToUsdc, fiatDigits, fiatInputAccepted, FIAT_INPUT_REFUSAL, quoteFiat, splitFees } from '../money/money';
import { DEPOSIT_CLOSED_MESSAGE, EARLY_CLAIMER_SENTENCES, DEPOSIT_REFUNDED_REFUSED_MESSAGE, serializeSep24, Sep24Record, Sep24TransactionJson } from './sep24-transaction';
import {
  SEP24_INTERACTIVE_LINK_TTL_SECS,
  mintInteractiveToken,
  readInteractiveToken,
} from './interactive-token';
import { type InteractiveScreen, effectiveIdrPerUsdc, escapeHtml, formatFiat, formatUsdc, interactiveScreen, page, settledRefreshSecs, identityField, timeTag } from './interactive-page';
import { explorerTxUrl } from './explorer-url';
import { CLAIM_HAS_NO_PROVIDER_TO_NOTIFY_SENTENCE, IDENTITY_REFUSED_SENTENCE, withInteractiveSentence, withOwnSentence } from './interactive-sentence';
import { REQUIRED_KYC_FIELDS } from '../kyc/kyc-provider';
import { PersonService } from '../person/person.service';
import { sep24Status } from './sep24-status';
import { EMAIL_OUTBOX_KIND } from '../email/email.service';
import {
  SEP24_PAGE_DEFAULT,
  SEP24_PAGE_MAX,
  TransactionsQueryDto,
  TransactionQueryDto,
} from './sep24-query.dto';

const SIGN_IN_REQUIREMENT_SENTENCE = 'Signing in needs a wallet the app can connect to, such as Varial (formerly called Freighter), and a key that can send funds from this account on its own.';

const DEPOSIT_ORDER_RECEIPT_PARAGRAPH = '<p>You already have an order for this deposit. Do not send rupiah for it now. If you already sent it, keep your receipt and sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a> to see the order.</p>';

const DEPOSIT_ORDER_RECEIPT_REFUSED_PARAGRAPH = '<p>You already have an order for this deposit. Do not send rupiah for it now. If you already sent it, do not send it again, keep your receipt and write to support@lolipay.app.</p>';

const DEPOSIT_CLOSED_PARAGRAPH = `<p>${DEPOSIT_CLOSED_MESSAGE}</p>`;

const CLOSE_WINDOW_PARAGRAPH = '<p>You may close this window.</p>';

const DEPOSIT_RELEASED_REFUSED_PARAGRAPH = '<p>This deposit completed: the escrow released the USDC to this wallet. This refusal did not move it.</p>';

export const PAYMENT_HIDDEN_PARAGRAPHS = [
  'Do not send rupiah for this deposit. This page does not show an account to pay.',
  'If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app.',
] as const;

const MORE_INFO_AWAITING_PARAGRAPH =
  'This page shows no payment details, whoever opens it. The screen for this deposit is in the window the wallet opened for it. The link below can show that screen here, but only in the browser that showed that window, and only for a limited time.';

const MORE_INFO_AWAITING_LINK_TEXT = 'Open the screen for this deposit (only in the browser that showed its window)';

const DISPUTE_UNDECIDED_SENTENCE = 'This page cannot tell you when or how it will be decided.';

const DISPUTE_APP_POINTER_SENTENCE =
  'To see where the dispute stands, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence.';

const MORE_INFO_REFUNDED_MESSAGE =
  'This deposit closed without completing, so the escrow returned the USDC to the provider and sent none to you. If you sent no rupiah, there is nothing to do. If you did, keep your receipt and write to support@lolipay.app.';

const ORDER_FIELDS = {
  status: true,
  usdcAmount: true,
  fiatAmount: true,
  fiatCurrency: true,
  platformFeeBps: true,
  lpFeeBps: true,
  lockTxHash: true,
  settlementTxHash: true,
  settledAt: true,
  personId: true,
  ref: true,
  payDeadline: true,
  confirmDeadline: true,
  flow: true,
  rail: true,
  lpPaymentLabel: true,
  userClaimedPaidAt: true,
} as const;

type Sep24RowWithOrder = Prisma.Sep24TransactionGetPayload<{
  include: { order: { select: typeof ORDER_FIELDS } };
}>;

const MORE_INFO_FIELDS = { ...ORDER_FIELDS, lpPaymentLabel: false } as const;

type WireRow = Omit<Sep24RowWithOrder, 'order'> & { order: Omit<NonNullable<Sep24RowWithOrder['order']>, 'lpPaymentLabel'> | null };

const RAIL_WORDS: Record<Rail, string> = {
  BANK: 'bank account',
  EWALLET: 'e-wallet',
  QRIS: 'QRIS code',
};

const SIGNING_SCREENS: InteractiveScreen[] = ['waiting_on_escrow', 'sign_funding', 'waiting_on_fiat', 'sign_release'];

function ownOrder<T extends { personId: string }>(row: { personId: string; order: T | null }): T | null {
  return row.order && row.order.personId === row.personId ? row.order : null;
}

function awaitingTransfer(
  flow: string,
  o: { status: string; payDeadline: bigint | null; userClaimedPaidAt: Date | null } | null,
  now: number,
): boolean {
  return flow === 'TOP_UP' && !!o && o.status === 'FUNDED' && !o.userClaimedPaidAt && Number(o.payDeadline) * 1000 > now;
}

const textOf = (sentence: string): string => `<p>${escapeHtml(sentence)}</p>`;

function pageOwnedText(flow: string, o: { status: string; payDeadline: bigint | null; userClaimedPaidAt: Date | null } | null, now: number, id: string, popupLink: string): string | null {
  if (flow === 'TOP_UP') {
    if (awaitingTransfer(flow, o, now)) {
      return `${textOf(MORE_INFO_AWAITING_PARAGRAPH)}<p>${popupLink}</p>${textOf(PAYMENT_HIDDEN_PARAGRAPHS[1])}`;
    }
    if (o?.status === 'EXPIRED' || o?.status === 'CANCELLED') return textOf(DEPOSIT_CLOSED_MESSAGE);
    if (o?.status === 'REFUNDED') return textOf(MORE_INFO_REFUNDED_MESSAGE);
    if (o?.status === 'DISPUTED') {
      return `${textOf(`A dispute is open on this deposit. ${DISPUTE_UNDECIDED_SENTENCE}`)}<p>Do not send rupiah for this deposit. If you already sent some, keep your transfer receipt and this transaction id: <strong>${escapeHtml(id)}</strong>.</p>`;
    }
    return null;
  }
  if (o?.status === 'DISPUTED') return textOf(`A dispute is open on this withdrawal. ${DISPUTE_UNDECIDED_SENTENCE}`);
  return null;
}

function receiptClause(ref: string | null | undefined): string {
  return ref ? `, the reference <strong>${escapeHtml(ref)}</strong> and` : ' and';
}

function shortAccount(a: string): string {
  return `${a.slice(0, 5)}…${a.slice(-5)}`;
}

@Injectable()
export class Sep24Service {
  private readonly log = new Logger('Sep24');

  constructor(
    private prisma: PrismaService,
    private cfg: AppConfigService,
    private sep12: Sep12Service,
    private rate: RateService,
    private orders: OrderService,
    private people: PersonService,
    private orderTx: OrderTxService,
    private orderStatus: OrderStatusService,
    private refundSigner: RefundSignerService,
  ) {}

  private async indicativeRateLine(flow: 'TOP_UP' | 'WITHDRAW'): Promise<string> {
    try {
      const config = await this.prisma.config.findUnique({ where: { id: 1 } });
      if (!config) return '';
      if (config.paused) return '<p>This anchor is paused right now; an amount named now will be refused. Try again later.</p>';
      const price = await this.rate.getReferencePrice('IDR');
      const perUsdc = quoteFiat(10_000_000n, price, config.spreadBps, flow === 'WITHDRAW');
      const fee = flow === 'TOP_UP' ? ` A fee of ${(config.platformFeeBps + config.lpFeeBps) / 100}% is taken from the USDC you receive.` : '';
      return `<p>1 USDC ≈ <strong>${escapeHtml(formatFiat(perUsdc))}</strong> IDR right now. This is an estimate; the rate applied is fixed the moment you continue and may differ from this one.${fee}</p>`;
    } catch {
      return '';
    }
  }

  private assets() {
    return { baseUrl: this.cfg.anchorBaseUrl, usdcIssuer: this.cfg.usdcAssetIssuer };
  }

  private assertAssetServed(assetCode: string | undefined): void {
    if (assetCode !== undefined && assetCode !== this.cfg.usdcAssetCode) {
      throw new BadRequestException(`this anchor does not serve ${assetCode}`);
    }
  }

  async info() {
    const config = await this.prisma.config.findFirst();
    const code = this.cfg.usdcAssetCode;
    const bounds = {
      min_amount: baseUnitsToUsdc(config?.minOrder ?? 0n),
      max_amount: baseUnitsToUsdc(config?.maxOrder ?? 0n),
    };
    return {
      deposit: {
        [code]: {
          enabled: true,
          ...bounds,
          fee_percent: ((config?.platformFeeBps ?? 0) + (config?.lpFeeBps ?? 0)) / 100,
        },
      },
      withdraw: { [code]: { enabled: this.cfg.sep24WithdrawEnabled, ...bounds } },
      fee: { enabled: false },
      features: { account_creation: false, claimable_balances: false },
    };
  }

  private async screenedPeople(personIds: string[]): Promise<{ screened: Set<string>; refused: Set<string> }> {
    if (personIds.length === 0) return { screened: new Set(), refused: new Set() };
    const rows = await this.prisma.kycVerification.findMany({
      where: { personId: { in: personIds }, OR: [acceptedForFunds(this.cfg.kycRequireAml), { status: 'REJECTED' }] },
      select: { personId: true, status: true },
    });
    const refused = new Set(rows.filter((r) => r.status === 'REJECTED').map((r) => r.personId));
    return { screened: new Set(rows.filter((r) => r.status !== 'REJECTED' && !refused.has(r.personId)).map((r) => r.personId)), refused };
  }

  private dressRow(row: WireRow, people: { screened: Set<string>; refused: Set<string> }, now: number = Date.now()): Sep24TransactionJson {
    const record: Sep24Record = {
      id: row.id,
      stellarAccount: row.stellarAccount,
      startedAt: row.startedAt,
      kycVerified: people.screened.has(row.personId),
      kycRefused: people.refused.has(row.personId),
      flow: row.flow,
      order: ownOrder(row),
    };
    return serializeSep24(record, this.assets(), now);
  }

  private async dress(rows: Sep24RowWithOrder[]): Promise<Sep24TransactionJson[]> {
    const people = await this.screenedPeople([...new Set(rows.map((r) => r.personId))]);
    return rows.map((row) => this.dressRow(row, people));
  }

  async list(
    subject: string,
    query: TransactionsQueryDto,
  ) {
    this.assertAssetServed(query.asset_code);
    const kindFilter =
      query.kind === 'deposit'
        ? { flow: 'TOP_UP' as const }
        : query.kind === 'withdrawal'
          ? { flow: 'WITHDRAW' as const }
          : {};

    const since = query.no_older_than ? new Date(query.no_older_than) : undefined;
    if (since && Number.isNaN(since.getTime())) {
      throw new BadRequestException('no_older_than is not a readable time');
    }
    const take = Math.min(query.limit ?? SEP24_PAGE_DEFAULT, SEP24_PAGE_MAX);

    const rows = await this.prisma.sep24Transaction.findMany({
      where: {
        stellarAccount: subject,
        ...kindFilter,
        ...(since ? { startedAt: { gte: since } } : {}),
      },
      orderBy: { startedAt: 'desc' },
      take,
      include: { order: { select: ORDER_FIELDS } },
    });
    return { transactions: await this.dress(rows) };
  }

  async one(subject: string, query: TransactionQueryDto) {
    const where = query.id
      ? { id: query.id }
      : query.stellar_transaction_id
        ? {
            OR: [
              { flow: 'WITHDRAW' as const, order: { lockTxHash: query.stellar_transaction_id } },
              { flow: 'TOP_UP' as const, order: { settlementTxHash: query.stellar_transaction_id, OR: [{ status: 'RELEASED' as const }, { settledStatus: 'RELEASED' as const }] } },
            ],
          }
        : query.external_transaction_id
          ? { order: { ref: query.external_transaction_id } }
          : null;
    if (!where) throw new BadRequestException('name a transaction by id, stellar_transaction_id or external_transaction_id');

    const row = await this.prisma.sep24Transaction.findFirst({
      where: { ...where, stellarAccount: subject },
      include: { order: { select: ORDER_FIELDS } },
    });
    if (!row) throw new NotFoundException('this anchor holds no such transaction for you');
    const [transaction] = await this.dress([row]);
    return { transaction };
  }

  async openInteractive(
    subject: string,
    personId: string,
    body: Record<string, unknown> = {},
    flow: 'TOP_UP' | 'WITHDRAW' = 'TOP_UP',
  ) {
    const assetCode = body.asset_code;
    if (typeof assetCode !== 'string' || assetCode.length === 0) {
      throw new BadRequestException('asset_code is required');
    }
    if (assetCode !== this.cfg.usdcAssetCode) {
      throw new BadRequestException(`this anchor does not serve ${assetCode}`);
    }
    if (body.account !== undefined) {
      if (typeof body.account !== 'string' || body.account.length > 96) {
        throw new BadRequestException('account is not a Stellar address');
      }
      const named = body.account.split(':')[0];
      const known =
        StrKey.isValidEd25519PublicKey(named) ||
        StrKey.isValidMed25519PublicKey(named) ||
        StrKey.isValidContract(named);
      if (!known) {
        throw new BadRequestException('account is not a Stellar address');
      }
      if (body.account !== subject && accountOf(named) !== accountOf(subject)) {
        throw new BadRequestException(
          flow === 'WITHDRAW'
            ? 'this anchor withdraws from the account its token speaks for, and will not take another'
            : 'this anchor credits the account its token speaks for, and will not deposit to another',
        );
      }
    }

    const row = await this.prisma.sep24Transaction.create({
      data: { personId, stellarAccount: subject, assetCode, flow },
    });
    return {
      type: 'interactive_customer_info_needed',
      url: `${this.cfg.anchorBaseUrl}/sep24/interactive/${row.id}?token=${mintInteractiveToken(
        this.cfg,
        row.id,
        subject,
        SEP24_INTERACTIVE_LINK_TTL_SECS,
        'link',
      )}`,
      id: row.id,
    };
  }

  async interactiveState(id: string, token: string) {
    const { account } = readInteractiveToken(this.cfg, token, id);
    const row = await this.prisma.sep24Transaction.findUnique({
      where: { id },
      include: {
        order: {
          select: {
          ...ORDER_FIELDS,
          id: true,
          lpPaymentDetails: true,
          userPaymentDetails: true,
          expiresAt: true,
        },
        },
      },
    });
    if (!row || row.stellarAccount !== account) {
      throw new NotFoundException('this anchor holds no such transaction');
    }
    if (!(await this.people.lookupPerson(row.stellarAccount))) {
      throw new NotFoundException('this anchor holds no such transaction');
    }
    if (row.orderId && REFRESH_FROM_CHAIN_STATUSES.includes((row.order as any)?.status)) {
      const full = await this.prisma.order.findUnique({ where: { id: row.orderId } });
      const fresh = full
        ? await this.orderStatus.refreshOrderStatus(full.id, full).catch(() => null)
        : null;
      if (fresh) (row as any).order = { ...(row.order as any), status: fresh.status };
    }
    const [kyc, screenedElsewhere, refusedAnywhere] = await Promise.all([
      this.prisma.kycVerification.findUnique({ where: { customerRef: row.stellarAccount } }),
      this.prisma.kycVerification.findFirst({
        where: { personId: row.personId, ...acceptedForFunds(this.cfg.kycRequireAml) },
        select: { customerRef: true },
      }),
      this.prisma.kycVerification.findFirst({
        where: { personId: row.personId, status: 'REJECTED' },
        select: { customerRef: true },
      }),
    ]);
    return { row, kyc, account, screenedElsewhere, refusedAnywhere };
  }

  private formAction(id: string, suffix: string): string {
    return `/sep24/interactive/${encodeURIComponent(id)}${suffix}`;
  }

  async sessionFromLink(id: string, token: string): Promise<string> {
    const { account } = readInteractiveToken(this.cfg, token, id, 'link');
    const row = await this.prisma.sep24Transaction.findUnique({
      where: { id },
      select: { stellarAccount: true },
    });
    if (!row || row.stellarAccount !== account) {
      throw new NotFoundException('this anchor holds no such transaction');
    }
    if (!(await this.people.lookupPerson(row.stellarAccount))) {
      throw new NotFoundException('this anchor holds no such transaction');
    }
    return mintInteractiveToken(this.cfg, id, row.stellarAccount);
  }

  async renderInteractive(id: string, token: string): Promise<string> {
    const state = await this.interactiveState(id, token);
    const { row, kyc } = state;
    const screen = this.screenFor(row, kyc, state);
    const post = (suffix: string) => this.formAction(id, suffix);
    const withdrawing = row.flow === 'WITHDRAW';
    const credits = withdrawing
      ? `<p>This withdrawal spends USDC from <code>${escapeHtml(row.stellarAccount)}</code>. If that is not your wallet, close this page.</p>`
      : `<p>This deposit credits <code>${escapeHtml(row.stellarAccount)}</code>. If that is not your wallet, close this page.</p>`;

    const own = ownOrder(row);

    if (screen === 'refused') {
      const escrowShown = withdrawing && own && !own.settledAt && ['FUNDED', 'DISPUTED'].includes(own.status);
      const escrow = escrowShown
        ? `<p>This refusal did not move the USDC you locked. This page last saw it in escrow, and you can check this withdrawal on its <a href="${escapeHtml(this.formAction(id, '/more-info'))}">status page</a>.</p>`
        : '';
      const deposit = !withdrawing && own ? this.refusedDepositParagraphs(id, own) : '';
      return page('Verification refused', `<p>${escapeHtml(IDENTITY_REFUSED_SENTENCE)}</p>${escrow}${deposit}${escrowShown ? '' : CLOSE_WINDOW_PARAGRAPH}`);
    }
    if (screen === 'identity') {
      const fields = REQUIRED_KYC_FIELDS.map((f) => identityField(f)).join('');
      const live = this.cfg.diditEnvironment === 'live';
      const restarted = needsNewSession(kyc, this.cfg.kycRequireAml)
        ? '<p>Your previous verification did not finish, so lolipay can no longer use it. Enter your details below and we will start a new one — this does not affect the USDC in your wallet.</p>'
        : kyc?.status === 'NEEDS_INFO' && kyc.deliveredAt !== null
          ? `<p>${escapeHtml(IDENTITY_TRY_AGAIN_SENTENCE)}</p>`
          : '';
      return page(
        'Verify your identity',
        `${credits}${restarted}${live ? '<p>Next, our verification partner Didit checks your document — have your KTP or passport ready and your phone nearby.</p>' : '<p>Next, our verification partner Didit runs this check in its test mode, which returns a test result and does not confirm a real document. Do not upload your own identity document. Use only a sample document that Didit offers you. Keep your phone nearby.</p>'}<form method="post" action="${escapeHtml(post('/identity'))}">${fields}<button type="submit">Continue</button></form>`,
      );
    }
    if (screen === 'waiting_on_identity') {
      const vendor = providerPageOrNull(kyc?.verificationUrl);
      if (vendor && popupMayOfferVendor(kyc)) {
        return page(
          'Verify your identity with Didit',
          `${credits}${this.cfg.diditEnvironment === 'live' ? '' : '<p>This is a test. Do not upload your own identity document. Use only a sample document that Didit offers you.</p>'}<a class="btn" href="${escapeHtml(vendor)}" target="_blank" rel="noopener">Open Didit verification</a><p class="hint">On a computer, Didit shows a QR code — scan it with your phone and finish there. Keep this window open; it refreshes itself. Already finished on your phone? This page updates on its own.</p>`,
          10,
        );
      }
      if (kyc?.status === 'PROCESSING' && popupMayOfferVendor(kyc)) {
        return page(
          'Your identity check cannot continue right now',
          `<p>The problem is with us or our verification partner, not with the details you sent. We have no refusal of your identity on record.</p>${withdrawing && own ? (!own.settledAt && own.status === 'FUNDED' ? `<p>This page last saw the USDC you locked in escrow. You can check this withdrawal on its <a href="${escapeHtml(this.formAction(id, '/more-info'))}">status page</a>.</p>` : '') : own && own.status !== 'RELEASED' ? DEPOSIT_ORDER_RECEIPT_PARAGRAPH : ''}<p>There is nothing you need to do for this identity check now. This page refreshes itself. When there is a next step, you see it here, for example a button to go on with the check, or the form to send your details again.</p><p>You can close this page and come back later from your wallet. If you need help, write to support@lolipay.app.</p>`,
          10,
        );
      }
      return page(
        'Checking your identity',
        '<p>This can take a few minutes. This page refreshes itself.</p>',
        10,
      );
    }
    if (screen === 'amount') {
      const indicative = await this.indicativeRateLine(withdrawing ? 'WITHDRAW' : 'TOP_UP');
      const bank = withdrawing
        ? '<p><label>The bank account to pay your rupiah into<br><input name="user_payment_method" maxlength="500" required></label></p>'
        : '';
      return page(
        withdrawing ? 'How much would you like to withdraw?' : 'How much would you like to deposit?',
        `${credits}${withdrawing ? '<p>You will sign in the Varial browser extension, formerly called Freighter, with the account above. This page signs only with Varial for now, so add that account to Varial in this browser before you continue.</p><p>Your first signature locks your USDC in escrow. Your second signature releases your USDC to the provider and cannot be undone. Give it only after you have seen the rupiah in your own bank account, even if this page says the provider has sent it.</p>' : ''}${indicative}<form method="post" action="${escapeHtml(post('/amount'))}"><p><label>Amount in IDR<br><input name="fiat_amount" inputmode="numeric" required></label></p>${bank}<button type="submit">Continue</button></form>`,
      );
    }
    if (screen === 'waiting_on_escrow') {
      return page(
        withdrawing ? 'Preparing your withdrawal' : 'Preparing your deposit',
        withdrawing
          ? '<p>Finding a provider for your withdrawal. This page refreshes itself.</p>'
          : '<p>A liquidity provider is locking the USDC in escrow. This page refreshes itself.</p>',
        10,
      );
    }
    if (screen === 'waiting_on_fiat') {
      const o = own!;
      const until = o.confirmDeadline ? timeTag(o.confirmDeadline) : null;
      return page(
        'Your USDC is in escrow',
        [
          `<p>The next step is for the provider to send <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)} to your bank account. They have not marked it as sent yet. This page refreshes itself.</p>`,
          '<p>When they mark it sent, a button appears here. <strong>That is their claim, not proof.</strong> Check your own bank account before you press it. It asks for your second signature, which releases your USDC to them.</p>',
          '<p>Keep this window open and your device awake. If it closes, the order carries on without it.</p>',
          until
            ? `<p>If they never mark it sent, your USDC can be refunded out of the escrow after <strong>${until}</strong> — that route is open to anyone, including you. Once they do mark it sent, it closes, and only your confirmation or a dispute can settle the trade.</p>`
            : '',
        ].join(''),
        30,
      );
    }
    if (screen === 'sign_funding' || screen === 'sign_release') {
      const funding = screen === 'sign_funding';
      const signer = accountOf(row.stellarAccount);
      const o = own!;
      const idrPerUsdc = effectiveIdrPerUsdc(o.fiatAmount, o.usdcAmount);
      const signBy = funding ? new Date(signingCutoffSecs(Number(o.payDeadline)) * 1000) : null;
      const config = funding ? await this.prisma.config.findUnique({ where: { id: 1 } }) : null;
      const anchorRefunds = Boolean(config?.autoRefund) && this.refundSigner.isConfigured;
      if (signBy && signBy.getTime() <= Date.now()) {
        return page(
          'This signing window has closed',
          `<p>The signing window for this withdrawal closed at <strong>${timeTag(signBy.getTime() / 1000)}</strong>. If you did not sign, nothing left your wallet and this withdrawal will expire on its own. If you did sign and it went through, this page will show your escrow once the network confirms it. Start a new withdrawal from your wallet when you are ready.</p>`,
        );
      }
      return page(
        funding ? 'Sign to lock your USDC' : 'Confirm your rupiah arrived',
        [
          '<div id="out" role="status"><p>Checking for Varial in this browser. The button turns on when it answers.</p></div>',
          `<p>Sign with the Varial browser extension, formerly called Freighter, using the account <code>${escapeHtml(shortAccount(signer))}</code>.</p>`,
          ...(funding
            ? [
                `<p>Your wallet will ask you to approve moving <strong>${escapeHtml(formatUsdc(o.usdcAmount))}</strong> USDC into escrow. The provider then pays <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)} to your bank account, and the escrow releases to them when you confirm it arrived. Nothing leaves your wallet until you approve it.</p>`,
                `<p>Sign before <strong>${timeTag(signBy!.getTime() / 1000)}</strong>. After that the escrow refuses the signature and this withdrawal expires.</p>`,
              ]
            : [
                `<p>The provider says they sent <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)} to:</p>`,
                `<pre>${escapeHtml(o.userPaymentDetails ?? 'the account you gave this anchor')}</pre>`,
                '<p><strong>Only press this if that money is actually in that account.</strong> Pressing it asks for your second signature, which releases your USDC to the provider and cannot be undone. If it has not arrived, do not press it — the escrow still holds your USDC, and you can raise a dispute.</p>',
              ]),
          `<p><button id="go" data-account="${escapeHtml(signer)}" disabled>${funding ? 'Sign in my wallet' : 'I received the rupiah — confirm'}</button></p>`,
          ...(funding
            ? [
                idrPerUsdc > 0n
                  ? `<p>Rate: 1 USDC ≈ <strong>${escapeHtml(formatFiat(idrPerUsdc))}</strong> ${escapeHtml(o.fiatCurrency)}, fixed for this order.</p>`
                  : '<p>Both amounts above are fixed for this order.</p>',
                `<p>If the provider never marks the rupiah sent, anyone, including you, can take the USDC back out of the escrow after <strong>${timeTag(refundOpensAt(o))}</strong>${anchorRefunds ? ', and this anchor\'s refund service does it for you' : '; this anchor will not do it for you, so the route is open on chain to anyone, including you'}. Once they do mark it sent, only your confirmation or a dispute can move it, decided by the resolver, or by the platform if the resolver does not act within ${RESOLVER_WINDOW_SECS / 3600} hours.</p>`,
              ]
            : []),
          `<script src="${escapeHtml(this.formAction(id, funding ? '/fund.js' : '/release.js'))}"></script>`,
        ].join(''),
      );
    }
    if (screen === 'claim_received') {
      const o = own!;
      const claimedSecs = Math.floor(new Date(o.userClaimedPaidAt!).getTime() / 1000);
      const refundAtSecs = Number(refundOpensAt(o));
      const now = Date.now();
      const confirmable = Math.floor(now / 1000) <= refundAtSecs;
      const middle = confirmable
        ? [
            '<p>The provider has to see the money in their own account before the USDC can be released. We cannot tell you how long that takes.</p>',
            `<p>If it is not confirmed by <strong>${timeTag(refundAtSecs)}</strong>, the escrow can be returned to the provider and this deposit closes without one. <strong>Keep your transfer receipt.</strong></p>`,
            ...(Number(o.payDeadline) * 1000 > now ? [`<p>${EARLY_CLAIMER_SENTENCES} <strong>If you have sent the rupiah, do not send it again.</strong></p>`] : ['<p>The time to send the rupiah has passed, so do not start a transfer now. If you have not sent any, this deposit closes without moving anything of yours. If you have, do not send it again.</p>']),
          ]
        : [
            `<p>The provider was asked to check their own account for it, and the time for that ran out at <strong>${timeTag(refundAtSecs)}</strong>. This anchor can no longer record the transfer as received, and from that time the escrow can be returned to the provider — that route is open on chain to anyone, including them.</p>`,
            '<p>Do not send any more money for this deposit, and do not start a new one to make up for it. <strong>Keep your transfer receipt.</strong></p>',
          ];
      return page(
        confirmable
          ? 'We have asked the provider to check their account'
          : 'The time to confirm this deposit has passed',
        [
          `<p>You told us at <strong>${timeTag(claimedSecs)}</strong> that you sent <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)}. That is recorded on this deposit.</p>`,
          ...middle,
          `<p>Keep this window open: it updates itself until the deposit completes or closes. If it is closed, your wallet may stop following this deposit. That changes nothing about the deposit itself. To check on it later, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there. ${SIGN_IN_REQUIREMENT_SENTENCE}</p>`,
        ].join(''),
        30,
      );
    }
    if (screen === 'refunded_claimed' || screen === 'refunded_unclaimed') {
      const o = own!;
      const claimed = screen === 'refunded_claimed';
      const ref = o.ref ? escapeHtml(o.ref) : null;
      const txId = escapeHtml(id);
      const opening = claimed
        ? [
            `<p>You told us at <strong>${timeTag(Math.floor(new Date(o.userClaimedPaidAt!).getTime() / 1000))}</strong> that you had sent <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)}. This deposit closed without completing, so the escrow returned the USDC to the provider. <strong>The escrow sent no USDC to you.</strong></p>`,
            `<p>If you did send that money, keep your transfer receipt. Keep ${ref ? `the reference <strong>${ref}</strong> and ` : ''}this transaction id: <strong>${txId}</strong>.</p>`,
          ]
        : [
            '<p>This deposit closed without completing, so the escrow returned the USDC to the provider. <strong>The escrow sent no USDC to you.</strong> If you sent no rupiah, there is nothing to do. If you were shown an account to pay, it belongs to the provider, not to this anchor.</p>',
            `<p>If you did send the rupiah, keep your transfer receipt${ref ? `, the reference <strong>${ref}</strong> and` : ' and'} this transaction id: <strong>${txId}</strong>.</p>`,
          ];
      return page(
        claimed ? 'This deposit was refunded to the provider' : 'This deposit was not completed',
        [
          ...opening,
          this.settlementLine('refunded', o.settlementTxHash),
          `<p>If you sent the rupiah, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence, and it shows whether a dispute can still be opened and until when. ${SIGN_IN_REQUIREMENT_SENTENCE}</p>`,
          claimed
            ? '<p>Do not send any more money for this deposit. Start a new one from your wallet when you are ready.</p>'
            : '<p>Start a new deposit from your wallet when you are ready.</p>',
          CLOSE_WINDOW_PARAGRAPH,
        ].join(''),
      );
    }
    if (screen === 'instructions') {
      const o = own!;
      const payment = this.paymentLine({ flow: row.flow, order: o }, Date.now());
      if (!payment) {
        const [tx] = await this.dress([row]);
        const nowSecs = Math.floor(Date.now() / 1000);
        const claimable = nowSecs <= Number(refundOpensAt(o));
        return page(
          'The time to pay has passed',
          [
            tx.message ? `<p>${escapeHtml(tx.message)}</p>` : '',
            claimable ? this.claimControl(id, false) : CLOSE_WINDOW_PARAGRAPH,
          ].join(''),
          30,
        );
      }
      const { platformFee, lpFee, net } = splitFees(o.usdcAmount, o.platformFeeBps, o.lpFeeBps);
      const idrPerUsdc = effectiveIdrPerUsdc(o.fiatAmount, o.usdcAmount);
      return page(
        'Send your rupiah',
        [
          payment,
          idrPerUsdc > 0n
            ? `<p>You receive <strong>${escapeHtml(formatUsdc(net))}</strong> USDC for it: 1 USDC ≈ <strong>${escapeHtml(formatFiat(idrPerUsdc))}</strong> ${escapeHtml(o.fiatCurrency)} on the <strong>${escapeHtml(formatUsdc(o.usdcAmount))}</strong> USDC escrowed, minus a fee of <strong>${escapeHtml(formatUsdc(platformFee + lpFee))}</strong> USDC (${(o.platformFeeBps + o.lpFeeBps) / 100}%), all fixed for this order.</p>`
            : `<p>You receive <strong>${escapeHtml(formatUsdc(net))}</strong> USDC for it, out of the <strong>${escapeHtml(formatUsdc(o.usdcAmount))}</strong> USDC escrowed, minus a fee of <strong>${escapeHtml(formatUsdc(platformFee + lpFee))}</strong> USDC (${(o.platformFeeBps + o.lpFeeBps) / 100}%), all fixed for this order.</p>`,
          `<p>After that a new transfer cannot be matched; one already sent can still be confirmed until <strong>${timeTag(refundOpensAt(o))}</strong>, after which the escrow can be returned to the provider.</p>`,
          this.claimControl(id, true),
        ].join(''),
        30,
      );
    }
    const status = sep24Status(own, row.flow);
    const [closing] = status === 'expired' ? await this.dress([row]) : [];
    const refresh = settledRefreshSecs(status);
    const dispute = !withdrawing && own?.status === 'DISPUTED' ? this.disputedDepositParagraphs(id, own) : '';
    return page(
      withdrawing ? 'Withdrawal status' : 'Deposit status',
      `<p>Status: <strong>${escapeHtml(status)}</strong></p>${closing?.message ? `<p>${escapeHtml(closing.message)}</p>` : ''}${dispute}${refresh === undefined ? CLOSE_WINDOW_PARAGRAPH : ''}`,
      refresh,
    );
  }

  async submitIdentity(id: string, token: string, fields: Record<string, string>): Promise<void> {
    const state = await this.interactiveState(id, token);
    const { row, kyc } = state;
    if (this.screenFor(row, kyc, state) !== 'identity') return;
    await this.sep12.put(row.stellarAccount, fields);
  }

  private screenFor(
    row: any,
    kyc:
      | { status: KycStatus; providerRef: string | null; updatedAt: Date | null; screenedAt: Date | null; deliveredAt: Date | null; verifiedAt: Date | null }
      | null,
    state?: { screenedElsewhere?: unknown; refusedAnywhere?: unknown },
  ) {
    const own = ownOrder<{ personId: string; status: OrderStatus; userClaimedPaidAt: Date | null }>(row);
    if (state?.refusedAnywhere) {
      return interactiveScreen({ kycStatus: 'REJECTED', screened: false, orderStatus: own?.status ?? null, flow: row.flow });
    }
    const screened = Boolean(state?.screenedElsewhere);
    return interactiveScreen({
      kycStatus: screened ? 'ACCEPTED' : needsNewSession(kyc, this.cfg.kycRequireAml) ? 'NEEDS_INFO' : (kyc?.status ?? null),
      screened,
      orderStatus: own?.status ?? null,
      flow: row.flow,
      userClaimedPaidAt: own?.userClaimedPaidAt ?? null,
    });
  }

  async fundTx(id: string, token: string) {
    const { row } = await this.interactiveState(id, token);
    if (row.flow !== 'WITHDRAW') {
      throw new BadRequestException('only a withdrawal is funded by the person who opened it');
    }
    const order = ownOrder(row);
    if (!order) {
      throw new ConflictException('name an amount before this withdrawal can be funded');
    }
    return this.orderTx.buildCreateTradeTx(order.id, accountOf(row.stellarAccount));
  }

  async releaseTx(id: string, token: string) {
    const { row } = await this.interactiveState(id, token);
    if (row.flow !== 'WITHDRAW') {
      throw new BadRequestException('only a withdrawal is released by the person who opened it');
    }
    const order = ownOrder(row);
    if (!order) {
      throw new ConflictException('this withdrawal has no order to release');
    }
    return this.orderTx.buildConfirmReleaseTx(order.id, accountOf(row.stellarAccount));
  }

  private readonly amountInFlight = new Map<string, Promise<void>>();

  async submitAmount(
    id: string,
    token: string,
    rawAmount: unknown,
    rawPaymentMethod?: unknown,
  ): Promise<void> {
    const running = this.amountInFlight.get(id);
    if (running) {
      await this.interactiveState(id, token);
      return running;
    }
    const run = this.openOrderForAmount(id, token, rawAmount, rawPaymentMethod).finally(() => {
      this.amountInFlight.delete(id);
    });
    this.amountInFlight.set(id, run);
    return run;
  }

  private async openOrderForAmount(
    id: string,
    token: string,
    rawAmount: unknown,
    rawPaymentMethod?: unknown,
  ): Promise<void> {
    const state = await this.interactiveState(id, token);
    const { row, kyc } = state;
    if (row.orderId) return;
    if (this.screenFor(row, kyc, state) !== 'amount') {
      throw withOwnSentence(
        new ForbiddenException(
          'this transaction is not at the point of naming an amount; reopen the page to see where it is',
        ),
      );
    }

    if (typeof rawAmount !== 'string') {
      throw withOwnSentence(new BadRequestException('name an amount in rupiah'));
    }
    if (!fiatInputAccepted(rawAmount)) {
      throw withOwnSentence(new BadRequestException(FIAT_INPUT_REFUSAL));
    }
    const digits = fiatDigits(rawAmount);
    if (digits.length === 0 || digits.length > 18 || BigInt(digits) === 0n) {
      throw withOwnSentence(new BadRequestException('name an amount in rupiah'));
    }

    const userPaymentMethod =
      row.flow === 'WITHDRAW' ? validatePaymentDestination(rawPaymentMethod) : undefined;

    const quote = await this.rate.createQuote(accountOf(row.stellarAccount), row.flow, 'BANK', {
      fiatAmount: BigInt(digits),
    });
    const created = await this.orders.createFromQuote(
      accountOf(row.stellarAccount),
      quote.id,
      userPaymentMethod,
    );
    const orderId = String((created.order as Record<string, unknown>).id);
    const linked = await this.prisma.sep24Transaction.updateMany({
      where: { id, orderId: null, stellarAccount: row.stellarAccount },
      data: { orderId },
    });
    if (linked.count !== 1) {
      const undone = await this.prisma.order.updateMany({
        where: { id: orderId, status: 'MATCHED' },
        data: { status: 'CANCELLED' },
      });
      if (undone.count === 1) {
        this.log.warn(
          `a second order ${orderId} was opened for SEP-24 transaction ${id} and has been cancelled rather than left holding provider capacity`,
        );
      } else {
        this.log.error(
          `a second order ${orderId} was opened for SEP-24 transaction ${id} and could NOT be cancelled (${undone.count} rows matched); it holds provider capacity until it expires`,
        );
      }
    }
  }

  async claimPaid(id: string, token: string): Promise<void> {
    const { row } = await this.interactiveState(id, token);
    const orderId = row.orderId;
    if (!orderId) return;
    const o = ownOrder(row);
    if (row.flow !== 'TOP_UP' || !o || o.status !== 'FUNDED' || o.userClaimedPaidAt) return;
    if (Math.floor(Date.now() / 1000) > Number(refundOpensAt(o))) return;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: { id: orderId, flow: 'TOP_UP', status: 'FUNDED', userClaimedPaidAt: null },
        data: { userClaimedPaidAt: new Date() },
      });
      if (updated.count !== 1) return;
      const claimed = await tx.order.findUnique({
        where: { id: orderId },
        select: { lpId: true, fiatAmount: true, fiatCurrency: true, ref: true, rail: true, payDeadline: true, confirmDeadline: true },
      });
      const lpId = claimed?.lpId ?? null;
      const lp = lpId
        ? await tx.lp.findUnique({ where: { id: lpId }, select: { alertEmail: true, stellarAddress: true } })
        : null;
      if (!claimed || !lpId || !lp) {
        throw withInteractiveSentence(
          new ServiceUnavailableException('this deposit has no provider on file to notify of the claim right now'),
          CLAIM_HAS_NO_PROVIDER_TO_NOTIFY_SENTENCE,
        );
      }
      const refundAtSecs = refundOpensAt({
        flow: 'TOP_UP',
        payDeadline: claimed.payDeadline,
        confirmDeadline: claimed.confirmDeadline,
      });
      const refundAtIso = new Date(Number(refundAtSecs) * 1000).toISOString();
      const refPart = claimed.ref ? `, reference ${claimed.ref}` : '';
      const subject = 'A depositor says they have sent your rupiah';
      const text =
        `A depositor on order ${orderId} says they have sent ${formatFiat(claimed.fiatAmount)} ${claimed.fiatCurrency} to your account${refPart}. That is their claim, not proof — check your own account.\n\n` +
        `Nothing has moved on chain. If the money is in your account, open lp.lolipay.app/assignments and press Confirm receipt & release before ${refundAtIso} and approve both requests in your wallet: that records the payment on chain and releases the USDC to the depositor. If it is not there, do not press it. After that time it can no longer be confirmed; the escrow can be returned to you — the route is open on chain to anyone, including you — and the order closes.`;
      if (lp.alertEmail) {
        await tx.outboxMessage.createMany({
          data: [
            {
              kind: EMAIL_OUTBOX_KIND,
              payload: { personId: null, lpId, subject, text } as Prisma.InputJsonValue,
              dedupeKey: `email:${orderId}:USER_CLAIMED_PAID:${lpId}`,
            },
          ],
          skipDuplicates: true,
        });
      }
      await tx.notification.createMany({
        data: [
          {
            address: lp.stellarAddress,
            orderId,
            event: 'USER_CLAIMED_PAID',
            title: subject,
            body: `Check your ${RAIL_WORDS[claimed.rail]} for ${formatFiat(claimed.fiatAmount)} ${claimed.fiatCurrency}. That is their claim, not proof. If it is there, open the order in the provider app and press Confirm receipt & release before ${refundAtIso}. If it is not, do not press it.`,
          },
        ],
        skipDuplicates: true,
      });
    });
  }

  private claimControl(id: string, beforeDeadline: boolean): string {
    const form = `<form method="post" action="${escapeHtml(this.formAction(id, '/paid'))}"><button type="submit">I have sent the rupiah</button></form>`;
    if (beforeDeadline) {
      return [
        '<h2>Already sent it?</h2>',
        '<p>Tell us, and we will ask the provider to check their account. This does not move any USDC and it does not finish your deposit. <strong>Once you press the button below, neither this window nor app.lolipay.app shows the account to pay again, and that cannot be undone.</strong></p>',
        form,
        '<p class="hint">Send the money first. Pressing this before you have sent it will not make the deposit arrive any sooner.</p>',
        '<p>Keep this window open: it updates itself until the deposit completes or closes. If it is closed, your wallet may stop following this deposit. The deposit itself carries on either way.</p>',
        `<p>Copy or write down the payment details above before you close this window: you may not be able to open this screen again. If you can sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>, the account is shown there too while this deposit is waiting for your transfer. ${SIGN_IN_REQUIREMENT_SENTENCE}</p>`,
      ].join('');
    }
    return [
      '<h2>Did you already send it?</h2>',
      '<p>If you sent the rupiah before the deadline, tell us now — it is what asks the provider to check their own account for it.</p>',
      form,
      '<p class="hint">If you have not sent it, do not send it now. Close this window and start a new deposit from your wallet.</p>',
    ].join('');
  }

  private refusedDepositParagraphs(id: string, o: any): string {
    if (o.status === 'RELEASED') return DEPOSIT_RELEASED_REFUSED_PARAGRAPH + this.settlementLine('completed', o.settlementTxHash);
    if (o.status === 'REFUNDED') return `<p>${DEPOSIT_REFUNDED_REFUSED_MESSAGE}</p>`;
    if (o.status === 'EXPIRED' || o.status === 'CANCELLED') return DEPOSIT_CLOSED_PARAGRAPH;
    if (o.status === 'DISPUTED') {
      return `<p>Separately from your identity, this deposit is in a dispute. Do not send rupiah for it. If you already sent some, keep your receipt${receiptClause(o.ref)} this transaction id: <strong>${escapeHtml(id)}</strong>, and write to support@lolipay.app.</p>`;
    }
    return DEPOSIT_ORDER_RECEIPT_REFUSED_PARAGRAPH;
  }

  private disputedDepositParagraphs(id: string, o: any): string {
    return [
      '<p>A dispute is open on this deposit. It is reviewed and then decided, and we cannot tell you how long that takes.</p>',
      o.settledAt ? '' : '<p>The USDC stays in escrow until the dispute is decided.</p>',
      `<p>Do not send rupiah for this deposit. If you already sent some, keep your transfer receipt${receiptClause(o.ref)} this transaction id: <strong>${escapeHtml(id)}</strong>.</p>`,
      `<p>${DISPUTE_APP_POINTER_SENTENCE}</p>`,
    ].join('');
  }

  private settlementLine(status: string, hash: string | null | undefined): string {
    if (!hash) return '';
    const label = status === 'refunded' ? 'Refunded on Stellar' : 'Settled on Stellar';
    const url = explorerTxUrl(this.cfg.networkPassphrase, hash);
    const shown = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(hash)}</a>` : escapeHtml(hash);
    return `<p>${label}: ${shown}</p>`;
  }

  private paymentLine(row: {
    flow: string;
    order: {
      status: string;
      fiatAmount: bigint;
      fiatCurrency: string;
      lpPaymentDetails: string | null;
      lpPaymentLabel: string | null;
      rail: Rail;
      ref: string | null;
      payDeadline: bigint | null;
      userClaimedPaidAt: Date | null;
    } | null;
  }, now: number): string {
    const o = row.order;
    if (!o || !awaitingTransfer(row.flow, o, now)) return '';
    const due = timeTag(o.payDeadline as bigint);
    const destination = o.lpPaymentLabel
      ? ` to the <span dir="ltr">${escapeHtml(o.lpPaymentLabel)}</span> ${escapeHtml(RAIL_WORDS[o.rail])} below`
      : ' to';
    const reference = o.ref
      ? `<p>Reference: <strong>${escapeHtml(o.ref)}</strong></p><p>Put this reference in the transfer note.</p>`
      : '';
    return [
      '<h2>How to pay</h2>',
      `<p dir="ltr">Send <strong>${escapeHtml(formatFiat(o.fiatAmount))}</strong> ${escapeHtml(o.fiatCurrency)}${destination}:</p>`,
      `<pre dir="ltr">${escapeHtml(o.lpPaymentDetails ?? '')}</pre>`,
      reference,
      `<p><strong>Send it before ${due}.</strong></p>`,
    ].join('');
  }

  async owesSignature(id: string, token: string): Promise<boolean> {
    let state: Awaited<ReturnType<Sep24Service['interactiveState']>>;
    try {
      state = await this.interactiveState(id, token);
    } catch (e) {
      if (e instanceof NotFoundException || e instanceof UnauthorizedException) return false;
      throw e;
    }
    if (state.row.flow !== 'WITHDRAW') return false;
    return SIGNING_SCREENS.includes(this.screenFor(state.row, state.kyc, state));
  }

  async moreInfo(id: string, withdrawalOnly = false): Promise<string> {
    const row = await this.prisma.sep24Transaction.findUnique({
      where: { id },
      include: { order: { select: MORE_INFO_FIELDS } },
    });
    if (!row || (withdrawalOnly && row.flow !== 'WITHDRAW')) {
      throw new NotFoundException('this anchor holds no such transaction');
    }
    const now = Date.now();
    const tx = this.dressRow(row, { screened: new Set(), refused: new Set() }, now);
    const order = ownOrder(row);
    const status = sep24Status(order, row.flow);
    const settled = status === 'completed' || status === 'refunded' ? (order?.settlementTxHash ?? null) : null;
    const deposit = row.flow === 'TOP_UP';
    const noun = deposit ? 'deposit' : 'withdrawal';
    const popupLink = `<a href="${escapeHtml(this.formAction(id, ''))}">${escapeHtml(MORE_INFO_AWAITING_LINK_TEXT)}</a>`;
    const owned = pageOwnedText(row.flow, order, now, id, popupLink);
    const footer = deposit
      ? '<p>If something is wrong with this deposit, write to support@lolipay.app.</p>'
      : order?.status === 'DISPUTED'
        ? `<p>${DISPUTE_APP_POINTER_SENTENCE}</p>`
        : '<p>If something is wrong with this withdrawal, sign in with the same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence, and it shows whether a dispute can still be opened and until when.</p>';
    const statusLine = deposit && order?.status === 'FUNDED' && !order.userClaimedPaidAt ? '' : `<p>Status: <strong>${escapeHtml(status)}</strong></p>`;
    return page(
      `lolipay ${noun}`,
      [
        statusLine,
        `<p>Started: ${escapeHtml(tx.started_at)}</p>`,
        owned ?? (tx.message ? `<p>${escapeHtml(tx.message)}</p>` : ''),
        this.settlementLine(status, settled),
        footer,
      ].join(''),
    );
  }
}
