import 'reflect-metadata';
import { Networks } from '@stellar/stellar-sdk';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from './app-config.service';
import { ConfigBootService } from './config-boot.service';
import { Sep24Service } from '../sep24/sep24.service';
import { mintInteractiveToken } from '../sep24/interactive-token';
import { Sep12Service } from '../kyc/sep12.service';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';

const real = (env: Record<string, string>) => new AppConfigService(new ConfigService(env));

describe('a missing DIDIT_ENVIRONMENT does not read as live', () => {
  const sharedSetting = process.env.DIDIT_ENVIRONMENT;
  beforeEach(() => {
    delete process.env.DIDIT_ENVIRONMENT;
  });
  afterEach(() => {
    if (sharedSetting === undefined) delete process.env.DIDIT_ENVIRONMENT;
    else process.env.DIDIT_ENVIRONMENT = sharedSetting;
  });
  it('is empty when unset, through the real getter', () => {
    expect(real({}).diditEnvironment).toBe('');
  });
  it('is empty when set to nothing', () => {
    expect(real({ DIDIT_ENVIRONMENT: '' }).diditEnvironment).toBe('');
  });
  it.each(['live', 'sandbox'])('keeps an explicit %s', (v) => {
    expect(real({ DIDIT_ENVIRONMENT: v }).diditEnvironment).toBe(v);
  });

  it('the popup then shows the test-mode notice, not the real-document one', async () => {
    const cfgBase = {
      anchorBaseUrl: 'https://api.lolipay.app',
      usdcAssetCode: 'USDC',
      usdcAssetIssuer: 'GISSUER',
      jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
      jwtIssuer: 'https://lolipay.app',
      jwtAudience: 'lolipay-app',
      kycRequireAml: false,
      get diditEnvironment() { return real({}).diditEnvironment; },
    } as any;
    const prisma = {
      sep24Transaction: { findUnique: jest.fn(async () => ({ id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', orderId: null, startedAt: new Date(), flow: 'TOP_UP', order: null })) },
      kycVerification: { findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) },
    } as any;
    const svc = new Sep24Service(prisma, cfgBase, {} as any, {} as any, {} as any, { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any, {} as any, {} as any, { isConfigured: false } as any);
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfgBase, 'tx-1', 'GABC'));
    expect(html).toContain('test mode');
    expect(html).not.toContain('have your KTP or passport ready');
  });

  it('a delivery from the live environment is refused rather than matched to the missing setting', async () => {
    const refusals = new DiditRefusalsService();
    const record = jest.spyOn(refusals, 'record');
    const prisma: any = { $transaction: jest.fn() };
    const svc = new Sep12Service(prisma, {} as any, {} as any, { diditEnvironment: real({}).diditEnvironment } as any, refusals);
    await svc.applyDelivery({ customerRef: 'GABC', environment: 'live' } as any, new Date());
    expect(record).toHaveBeenCalledWith('a delivery came from an environment this deployment is not configured for');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(['', undefined])('a delivery carrying environment %p is refused when none is configured', async (environment) => {
    const refusals = new DiditRefusalsService();
    const record = jest.spyOn(refusals, 'record');
    const prisma: any = { $transaction: jest.fn() };
    const people = { lookupPerson: jest.fn() } as any;
    const svc = new Sep12Service(prisma, people, {} as any, { diditEnvironment: '' } as any, refusals);
    await svc.applyDelivery({ customerRef: 'GABC', environment } as any, new Date());
    expect(record).toHaveBeenCalledWith('a delivery came from an environment this deployment is not configured for');
    expect(people.lookupPerson).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('boot refuses a provider with the setting missing', async () => {
    const WALLET = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';
    const cfg = {
      priceDeviationMaxBps: 100,
      platformWallet: WALLET,
      escrowContractId: 'CESCROW',
      anchorBaseUrl: 'https://api.lolipay.app',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      usdcAssetCode: 'USDC',
      usdcAssetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      networkPassphrase: Networks.PUBLIC,
      diditApiKey: 'k',
      diditWorkflowId: 'w',
      diditWebhookSecret: 's',
      diditEnvironment: real({}).diditEnvironment,
    } as any;
    const prisma = { config: { upsert: jest.fn(async () => ({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET })), update: jest.fn() } } as any;
    const stellar = { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: WALLET })) } as any;
    await expect(new ConfigBootService(prisma, cfg, stellar).onModuleInit()).rejects.toThrow(/must be live or sandbox/);
  });

  const bootOnPublic = (env: string, over: Record<string, unknown>) => {
    const WALLET = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';
    const saved = process.env.DIDIT_ENVIRONMENT;
    process.env.DIDIT_ENVIRONMENT = env;
    const cfg = {
      priceDeviationMaxBps: 100,
      platformWallet: WALLET,
      escrowContractId: 'CESCROW',
      anchorBaseUrl: 'https://api.lolipay.app',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      usdcAssetCode: 'USDC',
      usdcAssetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      networkPassphrase: Networks.PUBLIC,
      diditEnvironment: env,
      ...over,
    } as any;
    const prisma = { config: { upsert: jest.fn(async () => ({ id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET })), update: jest.fn() } } as any;
    const stellar = { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: WALLET })) } as any;
    return new ConfigBootService(prisma, cfg, stellar).onModuleInit().finally(() => {
      if (saved === undefined) delete process.env.DIDIT_ENVIRONMENT;
      else process.env.DIDIT_ENVIRONMENT = saved;
    });
  };

  it('the public-network sentence is reached with a valid sandbox setting', async () => {
    const provider = { diditApiKey: 'k', diditWorkflowId: 'w', diditWebhookSecret: 's' };
    await expect(bootOnPublic('sandbox', provider)).rejects.toThrow(/DIDIT_ENVIRONMENT is not live while the network is public/);
  });
});
