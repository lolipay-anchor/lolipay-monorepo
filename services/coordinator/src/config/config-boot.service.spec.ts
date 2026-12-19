import { Logger } from '@nestjs/common';
import { Networks } from '@stellar/stellar-sdk';
import { BOOT_CHAIN_READ_MS, ConfigBootService } from './config-boot.service';
import { AppConfigService } from './app-config.service';
import { RPC_TIMEOUT_MS } from '../stellar/stellar-read.service';

const WALLET = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';
const OTHER_WALLET = 'GCMUR7GXQPMY4XSMHEQO4EHPGXQ72RQTLYSMJ2VQ7NPCBHKRJ7NTTUSD';

const savedDiditEnvironment = process.env.DIDIT_ENVIRONMENT;
function rpcAnswers(answer: string | undefined | 'agree') {
  return jest
    .spyOn(ConfigBootService.prototype as any, 'readRpcPassphrase')
    .mockImplementation(async function (this: any) {
      return answer === 'agree' ? this.cfg.networkPassphrase : answer;
    });
}

beforeEach(() => {
  process.env.DIDIT_ENVIRONMENT = 'live';
  rpcAnswers('agree');
});
afterEach(() => {
  jest.restoreAllMocks();
  if (savedDiditEnvironment === undefined) delete process.env.DIDIT_ENVIRONMENT;
  else process.env.DIDIT_ENVIRONMENT = savedDiditEnvironment;
});

function makePrisma(row: Record<string, unknown>) {
  const configApi = {
    upsert: jest.fn(async (_args: any) => row),
    update: jest.fn(async ({ data }: any) => ({ ...row, ...data })),
  };
  return { prisma: { config: configApi } as any, configApi };
}

function makeStellar(over: Record<string, unknown> = {}) {
  return { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: WALLET })), ...over } as any;
}

function makeCfg(over: Record<string, unknown> = {}) {
  return {
    priceDeviationMaxBps: 100,
    platformWallet: WALLET,
    escrowContractId: 'CESCROW',
    anchorBaseUrl: 'https://api.lolipay.app',
    networkPassphrase: Networks.TESTNET,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    ...over,
  } as any;
}

describe('ConfigBootService', () => {
  it('starts when the spread stays above the price-deviation allowance', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit()).resolves.toBeUndefined();
  });

  it('refuses to start when the settlement asset has no issuer, because every trustline check would quietly fail', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ usdcAssetIssuer: '' }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/USDC_ASSET_ISSUER/);
  });

  it('refuses to start when the issuer is not a Stellar address', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ usdcAssetIssuer: 'not-an-address' }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/USDC_ASSET_ISSUER/);
  });

  it('refuses to start when the settlement asset has no code', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ usdcAssetCode: '' }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/USDC_ASSET_CODE/);
  });

  it('refuses to start when the persisted platform fee leaves the provider nothing after the deviation band, because a withdrawal would then drain the provider while the record declares no fee', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 50, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit()).rejects.toThrow(/platformFeeBps/);
  });

  it('warns and still starts when the persisted platform fee differs from the escrow contract default, because refusing would also take down the reads and disputes the chain does not refuse, and the monitoring tick carries the alert', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const stellar = makeStellar({ readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 40, platformWallet: WALLET })) });
    await expect(new ConfigBootService(prisma, makeCfg(), stellar).onModuleInit()).resolves.toBeUndefined();
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(/default_platform_fee_bps \(40\)/);
    expect(stellar.readEscrowPlatformDefaults).toHaveBeenCalledWith('CESCROW');
  });

  it('warns and still starts when the persisted platform wallet differs from the escrow contract default', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const stellar = makeStellar({ readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: OTHER_WALLET })) });
    await expect(new ConfigBootService(prisma, makeCfg(), stellar).onModuleInit()).resolves.toBeUndefined();
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(new RegExp(`platformWallet \\(${WALLET}\\) differs from the escrow contract default_platform_wallet \\(${OTHER_WALLET}\\)`));
  });

  it('bounds the boot read above two full RPC attempts, because one read is two round trips and a cap below that never lets the check run', async () => {
    expect(BOOT_CHAIN_READ_MS).toBeGreaterThan(2 * RPC_TIMEOUT_MS);
    jest.useFakeTimers();
    try {
      const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 40, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const stellar = makeStellar({
        readEscrowPlatformDefaults: jest.fn(() => new Promise((resolve) => setTimeout(() => resolve({ platformFeeBps: 30, platformWallet: WALLET }), 2 * RPC_TIMEOUT_MS + 500))),
      });
      const boot = new ConfigBootService(prisma, makeCfg(), stellar).onModuleInit();
      await jest.advanceTimersByTimeAsync(2 * RPC_TIMEOUT_MS + 600);
      await boot;
      const warned = warn.mock.calls.map((c) => String(c[0])).join(' ');
      expect(warned).not.toMatch(/could not be read at boot/);
      expect(warned).toMatch(/default_platform_fee_bps \(30\)/);
    } finally {
      jest.useRealTimers();
    }
  });

  it('names a contract wallet on chain as a divergence the admin API cannot cure, at boot as in the tick', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const stellar = makeStellar({ readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: 'CDKJ5OX2WY424DXPMYRGI2TCMTI5LFGLSLHSBKA5AODIGTS4R2TIDK3Z' })) });
    await expect(new ConfigBootService(prisma, makeCfg(), stellar).onModuleInit()).resolves.toBeUndefined();
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(/cannot be patched to match/);
  });

  it('warns and starts when the escrow contract defaults cannot be read at boot, carrying the error so the operator knows why', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar({ readEscrowPlatformDefaults: jest.fn(async () => { throw new Error('rpc down'); }) })).onModuleInit()).resolves.toBeUndefined();
    const warned = warn.mock.calls.map((c) => String(c[0])).join(' ');
    expect(warned).toMatch(/could not be read at boot/);
    expect(warned).toMatch(/rpc down/);
  });

  it('refuses to start when the persisted pay window leaves nobody time to sign inside the contract floor', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 900, confirmWindowSecs: 1800, disputeWindowSecs: 7200 });
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit()).rejects.toThrow(/at least 1200/);
  });

  it('refuses to start when the spread does not cover the deviation allowance', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 100, platformFeeBps: 30, platformWallet: WALLET });
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit()).rejects.toThrow(/INV-30\.1/);
  });

  it('materialises the Config row so the first quote does not race a lazy upsert', async () => {
    const { prisma, configApi } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit();
    expect(configApi.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 1 }, update: {} }),
    );
  });

  it('seeds a newly created row with the validated platform wallet from the environment', async () => {
    const { prisma, configApi } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit();
    expect(configApi.upsert.mock.calls[0][0].create).toEqual({ id: 1, platformWallet: WALLET });
  });

  it('refuses to start when the stored platform wallet is empty', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: '' });
    await expect(new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit()).rejects.toThrow(
      /platformWallet/,
    );
  });

  it('keeps a stored platform wallet that disagrees with the environment, and says so', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { prisma, configApi } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: OTHER_WALLET });

    await new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit();

    expect(configApi.update).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(OTHER_WALLET));
  });

  it('stays quiet when the stored platform wallet matches the environment', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });

    await new ConfigBootService(prisma, makeCfg(), makeStellar()).onModuleInit();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a stack that only pretends to screen must never be the one taking real money', () => {
  const PUBLIC = 'Public Global Stellar Network ; September 2015';
  const TESTNET = 'Test SDF Network ; September 2015';
  const vendor = { diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 'shared' };

  const boot = (over: Record<string, unknown>) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    return new ConfigBootService(prisma, makeCfg({ ...vendor, ...over }), makeStellar()).onModuleInit();
  };

  it('refuses to start on the public network while pointed at a mocked environment', async () => {
    await expect(boot({ networkPassphrase: PUBLIC, diditEnvironment: 'sandbox' })).rejects.toThrow(
      /DIDIT_ENVIRONMENT/,
    );
  });

  it('refuses to start on the public network with no verification provider configured', async () => {
    await expect(
      boot({ networkPassphrase: PUBLIC, diditEnvironment: 'live', diditApiKey: '' }),
    ).rejects.toThrow(/DIDIT_API_KEY is empty in production/);
  });

  it('starts on the public network when it is pointed at the real thing', async () => {
    await expect(
      boot({ networkPassphrase: PUBLIC, diditEnvironment: 'live' }),
    ).resolves.toBeUndefined();
  });

  it('refuses to start with a provider configured and no shared secret to trust it by', async () => {
    await expect(
      boot({ networkPassphrase: TESTNET, diditEnvironment: 'sandbox', diditWebhookSecret: '' }),
    ).rejects.toThrow(/DIDIT_WEBHOOK_SECRET/);
  });

  it('leaves a test network alone, because there is no real money there to protect', async () => {
    await expect(
      boot({ networkPassphrase: TESTNET, diditEnvironment: 'sandbox', diditApiKey: '' }),
    ).resolves.toBeUndefined();
  });
});

describe('a production coordinator without its identity provider must not start, whatever network it runs on', () => {
  const TESTNET = 'Test SDF Network ; September 2015';
  const vendor = { diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 'shared', diditEnvironment: 'live' };
  const saved = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = saved;
  });

  const boot = (nodeEnv: string, over: Record<string, unknown>) => {
    process.env.NODE_ENV = nodeEnv;
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    return new ConfigBootService(prisma, makeCfg({ ...vendor, networkPassphrase: TESTNET, ...over }), makeStellar()).onModuleInit();
  };

  it.each([
    ['DIDIT_API_KEY', { diditApiKey: '' }],
    ['DIDIT_API_KEY', { diditApiKey: '   ' }],
    ['DIDIT_WORKFLOW_ID', { diditWorkflowId: '' }],
    ['DIDIT_WORKFLOW_ID', { diditWorkflowId: ' \t ' }],
  ])('refuses and names %s when it is missing', async (name, over) => {
    await expect(boot('production', over)).rejects.toThrow(new RegExp(`refusing to start: ${name} `));
  });

  it('never prints a value in the refusal', async () => {
    const err = await boot('production', { diditApiKey: '  ', diditWorkflowId: 'wf-secret-id' }).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(String((err as Error).message)).toMatch(/DIDIT_API_KEY/);
    expect(String((err as Error).message)).not.toContain('wf-secret-id');
  });

  it('names DIDIT_WORKFLOW_ID on the public network when only the workflow is empty', async () => {
    const PUBLIC = 'Public Global Stellar Network ; September 2015';
    await expect(boot('test', { networkPassphrase: PUBLIC, diditEnvironment: 'live', diditWorkflowId: '' })).rejects.toThrow(
      /DIDIT_WORKFLOW_ID/,
    );
  });

  it('refuses a webhook secret of only spaces, which would sign and verify with itself', async () => {
    await expect(boot('production', { diditWebhookSecret: '   ' })).rejects.toThrow(/DIDIT_WEBHOOK_SECRET/);
  });

  it('starts in production when both are set', async () => {
    await expect(boot('production', {})).resolves.toBeUndefined();
  });

  it.each(['development', 'test'])('keeps the stub allowed when NODE_ENV is %s', async (env) => {
    await expect(boot(env, { diditApiKey: '', diditWorkflowId: '' })).resolves.toBeUndefined();
  });
});

describe('a provider whose environment cannot be told is refused on every network', () => {
  const TESTNET = 'Test SDF Network ; September 2015';
  const boot = (over: Record<string, unknown>) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    const cfg = makeCfg({ diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 'shared', networkPassphrase: TESTNET, ...over });
    return new ConfigBootService(prisma, cfg, makeStellar()).onModuleInit();
  };

  it.each([undefined, '', '   ', 'Live', ' live ', 'staging'])('refuses %p and names DIDIT_ENVIRONMENT', async (value) => {
    if (value === undefined) delete process.env.DIDIT_ENVIRONMENT;
    else process.env.DIDIT_ENVIRONMENT = value;
    const err = await boot({}).catch((e: unknown) => e as Error);
    expect(String((err as Error).message)).toMatch(/refusing to start: DIDIT_ENVIRONMENT must be live or sandbox/);
  });

  it('reads the variable as written, so an unset value refuses even when the getter would say live', async () => {
    delete process.env.DIDIT_ENVIRONMENT;
    const err = await boot({ diditEnvironment: 'live' }).catch((e: unknown) => e as Error);
    expect(String((err as Error).message)).toMatch(/DIDIT_ENVIRONMENT must be live or sandbox/);
  });

  it('asks for nothing when only the key is set, because no provider runs without a workflow', async () => {
    delete process.env.DIDIT_ENVIRONMENT;
    await expect(boot({ diditWorkflowId: '' })).resolves.toBeUndefined();
  });

  it.each(['live', 'sandbox'])('starts with %s', async (value) => {
    process.env.DIDIT_ENVIRONMENT = value;
    await expect(boot({ diditEnvironment: value })).resolves.toBeUndefined();
  });

  it('does not ask for an environment when no provider is configured', async () => {
    delete process.env.DIDIT_ENVIRONMENT;
    await expect(boot({ diditApiKey: '', diditWorkflowId: '' })).resolves.toBeUndefined();
  });
});

describe('the asset code never reaches the refusal about the issuer', () => {
  it('names USDC_ASSET_ISSUER only', async () => {
    const SEED = `S${'B'.repeat(55)}`;
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    const err = await new ConfigBootService(prisma, makeCfg({ usdcAssetCode: 'USDC', usdcAssetIssuer: 'bad' }), makeStellar())
      .onModuleInit()
      .catch((e: unknown) => e as Error);
    expect((err as Error).message).toContain('USDC_ASSET_ISSUER');
    expect((err as Error).message).not.toContain(SEED);
  });
});

describe('the boot warning about an unreadable contract', () => {
  it('keeps seed-shaped text out of the log, in either case, and keeps the cause readable', async () => {
    const SEED = `S${'B'.repeat(55)}`;
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    const stellar = makeStellar({ readEscrowPlatformDefaults: jest.fn(async () => { throw new Error(`Unsupported address type: ${SEED} ${SEED.toLowerCase()}`); }) });
    await new ConfigBootService(prisma, makeCfg(), stellar).onModuleInit();
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged.toLowerCase()).not.toContain(SEED.toLowerCase());
    expect(logged).toContain('Unsupported address type');
  });
});

describe('USDC_ASSET_CODE is one to twelve letters or digits, because /sep24/info publishes it', () => {
  const SEED = `S${'B'.repeat(55)}`;
  const boot = (code: string) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    return new ConfigBootService(prisma, makeCfg({ usdcAssetCode: code }), makeStellar()).onModuleInit();
  };

  it.each([
    ['a bare seed', SEED],
    ['a seed with a space', `${SEED} x`],
    ['a seed with a line break', `${SEED}\nx`],
    ['a seed inside a url', `https://x.test/${SEED}`],
    ['an empty value', ''],
    ['thirteen characters', 'ABCDEFGHIJKLM'],
    ['a code with a dash', 'US-DC'],
  ])('refuses %s and names only the setting', async (_n, code) => {
    const err = (await boot(code).catch((e: unknown) => e)) as Error;
    expect(err.message).toMatch(/refusing to start: USDC_ASSET_CODE/);
    expect(err.message).not.toContain(SEED);
    expect(err.message).not.toContain(code || '\u0000');
  });

  it.each(['USDC', 'a', 'ABCDEFGHIJKL', 'usdc1'])('admits %s', async (code) => {
    await expect(boot(code)).resolves.toBeUndefined();
  });
});

describe('the network is one of the two known passphrases, and the endpoint must agree', () => {
  const vendor = { diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 'shared', diditEnvironment: 'live' };
  const boot = (over: Record<string, unknown>) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    return new ConfigBootService(prisma, makeCfg({ ...vendor, ...over }), makeStellar()).onModuleInit();
  };
  const message = (p: Promise<unknown>) => p.then(() => '', (e: Error) => e.message);

  it.each([
    `${Networks.TESTNET} `,
    Networks.TESTNET.toLowerCase(),
    `"${Networks.TESTNET}"`,
    'Standalone Network ; February 2017',
    '',
  ])('refuses %p and names the setting', async (value) => {
    expect(await message(boot({ networkPassphrase: value }))).toMatch(/refusing to start: STELLAR_NETWORK_PASSPHRASE must be exactly/);
  });

  it.each([Networks.TESTNET, Networks.PUBLIC])('accepts %s', async (value) => {
    await expect(boot({ networkPassphrase: value })).resolves.toBeUndefined();
  });

  it.each([
    [Networks.TESTNET, Networks.PUBLIC],
    [Networks.PUBLIC, Networks.TESTNET],
  ])('refuses when the configured %s meets an endpoint that answers %s', async (configured, answered) => {
    rpcAnswers(answered);
    expect(await message(boot({ networkPassphrase: configured }))).toMatch(/refusing to start: STELLAR_RPC_URL answers for a different network/);
  });

  it('starts on testnet with one warning when the endpoint cannot answer, so a short outage does not take the service down', async () => {
    rpcAnswers(undefined);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(boot({ networkPassphrase: Networks.TESTNET })).resolves.toBeUndefined();
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => /network/i.test(l));
    expect(lines).toHaveLength(1);
  });

  it('refuses on the public network when the endpoint cannot answer', async () => {
    rpcAnswers(undefined);
    expect(await message(boot({ networkPassphrase: Networks.PUBLIC }))).toMatch(/refusing to start: STELLAR_RPC_URL could not be asked which network it serves/);
  });
});

describe('a pasted seed in a contract id setting stops the start instead of being swallowed by the chain read', () => {
  const SEED = `S${'B'.repeat(55)}`;
  const VALID = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
  it.each(['ESCROW_CONTRACT_ID', 'STAKING_CONTRACT_ID', 'ESCROW_CONTRACT_IDS_EXTRA'])('%s', async (name) => {
    const env: Record<string, string> = { ESCROW_CONTRACT_ID: VALID, STAKING_CONTRACT_ID: VALID, [name]: SEED };
    const real = new AppConfigService({ get: (k: string) => env[k] } as any);
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    const err = await new ConfigBootService(prisma, real, makeStellar()).onModuleInit().catch((e: unknown) => e as Error);
    expect((err as Error).message).toContain(name);
    expect((err as Error).message).not.toContain(SEED);
  });
});

describe('a refused boot setting is named and its pasted value is never printed', () => {
  const SEED = `S${'B'.repeat(55)}`;
  const savedBudget = process.env.DIDIT_DAILY_SESSION_BUDGET;
  afterEach(() => {
    if (savedBudget === undefined) delete process.env.DIDIT_DAILY_SESSION_BUDGET;
    else process.env.DIDIT_DAILY_SESSION_BUDGET = savedBudget;
  });
  const boot = (over: Record<string, unknown>) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    return new ConfigBootService(prisma, makeCfg(over), makeStellar()).onModuleInit().catch((e: unknown) => (e as Error).message);
  };

  it('DIDIT_DAILY_SESSION_BUDGET', async () => {
    process.env.DIDIT_DAILY_SESSION_BUDGET = SEED;
    const message = await boot({});
    expect(message).toContain('DIDIT_DAILY_SESSION_BUDGET');
    expect(message).not.toContain(SEED);
  });

  it('ANCHOR_BASE_URL', async () => {
    const message = await boot({ anchorBaseUrl: `https://${SEED}@lolipay.app` });
    expect(message).toContain('ANCHOR_BASE_URL');
    expect(message).not.toContain(SEED);
  });
});

describe('an anchor that cannot name itself cannot serve SEP-24', () => {
  it('refuses to start without an absolute https base url', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ anchorBaseUrl: '' }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/ANCHOR_BASE_URL/);
  });

  it.each([
    ['a host smuggled behind credentials', 'https://api.lolipay.app@evil.com'],
    ['a bare scheme with no host', 'https://'],
    ['a query string a wallet would carry into the webview', 'https://api.lolipay.app?next=evil'],
    ['a fragment', 'https://api.lolipay.app#evil'],
    ['a trailing slash, which would double the slash in every URL built from it and 404 more_info_url', 'https://api.lolipay.app/'],
    ['a path, which no SEP endpoint is served under', 'https://api.lolipay.app/anchor'],
  ])('refuses %s, because every URL handed to a wallet is built from this value', async (_n, value) => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ anchorBaseUrl: value }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/ANCHOR_BASE_URL/);
  });

  it.each([
    ['a value that is not a url at all', 'not a url'],
    ['plain http, which the inherited upgrade-insecure-requests would break anyway', 'http://rpc.local:8000'],
    ['a data url, whose origin parses as the string null', 'data:text/html,x'],
    ['an endpoint whose api key rides in the userinfo', 'https://user:key@rpc.example.com'],
  ])(
    'refuses %s for STELLAR_RPC_URL, because the signing page hands it to the browser verbatim',
    async (_n, value) => {
      const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
      await expect(
        new ConfigBootService(prisma, makeCfg({ rpcUrl: value }), makeStellar()).onModuleInit(),
      ).rejects.toThrow(/STELLAR_RPC_URL/);
    },
  );

  it('admits an https rpc endpoint that carries a path, which providers routinely use', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ rpcUrl: 'https://rpc.example.com/soroban/rpc' }), makeStellar()).onModuleInit(),
    ).resolves.toBeUndefined();
  });

  it('refuses a base url that is not https, because more_info_url must be absolute and trusted', async () => {
    const { prisma } = makePrisma({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET });
    await expect(
      new ConfigBootService(prisma, makeCfg({ anchorBaseUrl: 'http://api.lolipay.app' }), makeStellar()).onModuleInit(),
    ).rejects.toThrow(/ANCHOR_BASE_URL/);
  });
});
