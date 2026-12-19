import { Networks } from '@stellar/stellar-sdk';
import { windowsFitTheContract } from './contract-limits';
import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { platformWalletRemedy } from './platform-wallet-remedy';
import { RPC_TIMEOUT_MS } from '../stellar/stellar-read.service';
import { readRpcPassphrase } from './rpc-network';
import { redactSecretSeeds } from '../order/payment-destination';

export const BOOT_CHAIN_READ_MS = 2 * RPC_TIMEOUT_MS + 1000;
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from './app-config.service';
import { StellarReadService, withRpcTimeout } from '../stellar/stellar-read.service';
import { resolverSettingProblem } from './resolver-setting';
import { spreadCoversPriceDeviation, platformFeeFitsSpread } from './rate-guard';

@Injectable()
export class ConfigBootService implements OnModuleInit {
  private readonly log = new Logger(ConfigBootService.name);

  constructor(
    private prisma: PrismaService,
    private cfg: AppConfigService,
    private readonly stellar: StellarReadService,
  ) {}

  protected readRpcPassphrase(): Promise<string | undefined> {
    return readRpcPassphrase(this.cfg.rpcUrl);
  }

  async onModuleInit(): Promise<void> {
    void [this.cfg.escrowContractId, this.cfg.stakingContractId, this.cfg.escrowContractIdsExtra];

    const budgetRaw = (process.env.DIDIT_DAILY_SESSION_BUDGET ?? '').trim();
    if (budgetRaw !== '' && !(Number.isFinite(Number(budgetRaw)) && Number(budgetRaw) >= 0)) {
      throw new Error(
        `refusing to start: DIDIT_DAILY_SESSION_BUDGET is not a number, and a spend ceiling that cannot be read would silently become the default`,
      );
    }

    const resolverProblem = resolverSettingProblem(this.cfg);
    if (resolverProblem) {
      throw new Error(`refusing to start: ${resolverProblem}`);
    }
    if (!this.cfg.resolverAddress !== !this.cfg.contractAdminAddress) {
      this.log.warn(
        'only one of RESOLVER_ADDRESS and CONTRACT_ADMIN_ADDRESS is set, so the contract role drift alert has nothing to compare and the settings are half-configured',
      );
    }
    if (!this.cfg.resolverAddress && !this.cfg.contractAdminAddress) {
      this.log.warn(
        'RESOLVER_ADDRESS and CONTRACT_ADMIN_ADDRESS are both unset, so nobody holds the resolver console role and the contract role drift alert is silent',
      );
    }

    const base = this.cfg.anchorBaseUrl ?? '';
    let parsed: URL | null = null;
    try {
      parsed = new URL(base);
    } catch {
      parsed = null;
    }
    if (
      !parsed ||
      parsed.protocol !== 'https:' ||
      !parsed.host ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      base !== parsed.origin
    ) {
      throw new Error(
        `refusing to start: ANCHOR_BASE_URL is not usable, and every URL this anchor hands a wallet is built from it — it must be a plain https origin with no path, trailing slash, credentials, query or fragment`,
      );
    }

    const rpc = this.cfg.rpcUrl;
    let rpcUrl: URL | null = null;
    try {
      rpcUrl = new URL(rpc);
    } catch {
      rpcUrl = null;
    }
    if (!rpcUrl || rpcUrl.protocol !== 'https:' || !rpcUrl.host || rpcUrl.username || rpcUrl.password) {
      throw new Error(
        'refusing to start: STELLAR_RPC_URL must be an https url with a host and no userinfo — the signing page hands it to the browser verbatim and builds its own content-security-policy from its origin, so a malformed one blocks every submit with nothing to show for it. A path and a query are admitted because providers use them, which means this check cannot stop an api key riding in one: the endpoint the browser is given must be keyless',
      );
    }

    if (this.cfg.networkPassphrase !== Networks.TESTNET && this.cfg.networkPassphrase !== Networks.PUBLIC) {
      throw new Error(
        'refusing to start: STELLAR_NETWORK_PASSPHRASE must be exactly the testnet or the public passphrase, character for character',
      );
    }

    if (process.env.NODE_ENV === 'production' || this.cfg.networkPassphrase === Networks.PUBLIC) {
      const missing = !this.cfg.diditApiKey?.trim()
        ? 'DIDIT_API_KEY'
        : !this.cfg.diditWorkflowId?.trim()
          ? 'DIDIT_WORKFLOW_ID'
          : null;
      if (missing) {
        throw new Error(
          `refusing to start: ${missing} is empty in production, so no real identity check would ever run`,
        );
      }
    }

    if (this.cfg.diditApiKey?.trim() && this.cfg.diditWorkflowId?.trim() && !['live', 'sandbox'].includes(process.env.DIDIT_ENVIRONMENT as string)) {
      throw new Error(
        'refusing to start: DIDIT_ENVIRONMENT must be live or sandbox while identity checks run through Didit, because without it no delivery can be matched to the environment that sent it',
      );
    }

    if (this.cfg.diditApiKey && this.cfg.diditWorkflowId && !this.cfg.diditWebhookSecret?.trim()) {
      throw new Error(
        'refusing to start: an identity provider is configured but DIDIT_WEBHOOK_SECRET is not, so every verdict it sends would be refused and no deposit could ever open',
      );
    }

    if (this.cfg.networkPassphrase === Networks.PUBLIC) {
      if (this.cfg.diditEnvironment !== 'live') {
        throw new Error(
          `refusing to start: DIDIT_ENVIRONMENT is not live while the network is public, and a mocked environment reports screenings that never happened`,
        );
      }
    }

    const served = await this.readRpcPassphrase();
    if (served === undefined) {
      if (this.cfg.networkPassphrase === Networks.PUBLIC) {
        throw new Error(
          'refusing to start: STELLAR_RPC_URL could not be asked which network it serves, and on the public network that is not left unchecked',
        );
      }
      this.log.warn('STELLAR_RPC_URL could not be asked which network it serves, so it is unchecked against STELLAR_NETWORK_PASSPHRASE for this start');
    } else if (served !== this.cfg.networkPassphrase) {
      throw new Error(
        'refusing to start: STELLAR_RPC_URL answers for a different network than STELLAR_NETWORK_PASSPHRASE names, and every transaction built here would be signed for the wrong one',
      );
    }

    if (!/^[A-Za-z0-9]{1,12}$/.test(this.cfg.usdcAssetCode ?? '')) {
      throw new Error(
        'refusing to start: USDC_ASSET_CODE must be one to twelve letters or digits, because it is published and names the asset the escrow settles in',
      );
    }
    if (!/^G[A-Z2-7]{55}$/.test(this.cfg.usdcAssetIssuer)) {
      throw new Error(
        `refusing to start: USDC_ASSET_ISSUER must be the Stellar address that issues the settlement asset — every trustline check compares issuer as well as code, so an unset one silently refuses every order`,
      );
    }

    const row = await this.prisma.config.upsert({
      where: { id: 1 },
      update: {},
      create: { id: 1, platformWallet: this.cfg.platformWallet },
    });

    const problem = spreadCoversPriceDeviation(row.spreadBps, this.cfg.priceDeviationMaxBps);
    if (problem) {
      throw new Error(`refusing to start: ${problem}`);
    }
    const feeProblem = platformFeeFitsSpread(row.platformFeeBps, row.spreadBps, this.cfg.priceDeviationMaxBps);
    if (feeProblem) {
      throw new Error(`refusing to start: ${feeProblem}`);
    }
    let chain: { platformFeeBps: number; platformWallet: string } | undefined;
    try {
      chain = await withRpcTimeout(this.stellar.readEscrowPlatformDefaults(this.cfg.escrowContractId), 'escrow get_config', BOOT_CHAIN_READ_MS);
    } catch (err) {
      this.log.warn(`the escrow contract defaults could not be read at boot, so Config.platformFeeBps and platformWallet are unchecked against them until the drift tick runs: ${redactSecretSeeds(String(err))}`);
    }
    if (chain && chain.platformFeeBps !== row.platformFeeBps) {
      this.log.warn(
        `Config.platformFeeBps (${row.platformFeeBps}) differs from the escrow contract default_platform_fee_bps (${chain.platformFeeBps}); create_trade will refuse every funding until the row is patched to match, and the drift tick will keep alerting`,
      );
    }
    if (chain && chain.platformWallet !== row.platformWallet) {
      this.log.warn(
        `Config.platformWallet (${row.platformWallet}) differs from the escrow contract default_platform_wallet (${chain.platformWallet}); create_trade will refuse every funding ${platformWalletRemedy(chain.platformWallet)}, and the drift tick will keep alerting`,
      );
    }
    const windowProblem = windowsFitTheContract(row.payWindowSecs, row.confirmWindowSecs, row.disputeWindowSecs);
    if (windowProblem) {
      throw new Error(`refusing to start: ${windowProblem}`);
    }

    if (!row.platformWallet) {
      throw new Error(
        'refusing to start: Config.platformWallet is empty, so every escrow lock would route the ' +
          'platform fee to no account and order creation would fail on-chain. Seed it first.',
      );
    }

    if (row.platformWallet !== this.cfg.platformWallet) {
      console.warn(
        `Config.platformWallet (${row.platformWallet}) differs from PLATFORM_WALLET ` +
          `(${this.cfg.platformWallet}); the stored value is the one that routes fees`,
      );
    }
  }
}
