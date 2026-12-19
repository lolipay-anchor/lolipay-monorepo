import { Networks } from '@stellar/stellar-sdk';
import { ConfigBootService } from './config-boot.service';
import { readRpcPassphrase } from './rpc-network';

jest.mock('./rpc-network', () => ({ readRpcPassphrase: jest.fn() }));

const WALLET = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';
const RPC_URL = 'https://rpc.configured.test';
const asked = readRpcPassphrase as jest.Mock;

const savedDiditEnvironment = process.env.DIDIT_ENVIRONMENT;
beforeEach(() => {
  process.env.DIDIT_ENVIRONMENT = 'live';
  asked.mockReset();
});
afterEach(() => {
  if (savedDiditEnvironment === undefined) delete process.env.DIDIT_ENVIRONMENT;
  else process.env.DIDIT_ENVIRONMENT = savedDiditEnvironment;
});

function boot(over: Record<string, unknown> = {}) {
  const row = { id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET };
  const prisma = { config: { upsert: jest.fn(async () => row), update: jest.fn(async () => row) } } as any;
  const stellar = { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: WALLET })) } as any;
  const cfg = {
    priceDeviationMaxBps: 100,
    platformWallet: WALLET,
    escrowContractId: 'CESCROW',
    anchorBaseUrl: 'https://api.lolipay.app',
    networkPassphrase: Networks.TESTNET,
    rpcUrl: RPC_URL,
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    ...over,
  } as any;
  return new ConfigBootService(prisma, cfg, stellar).onModuleInit();
}

describe('the start asks the configured endpoint which network it serves', () => {
  it('asks with STELLAR_RPC_URL and starts when the answer matches', async () => {
    asked.mockResolvedValue(Networks.TESTNET);
    await expect(boot()).resolves.toBeUndefined();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked).toHaveBeenCalledWith(RPC_URL);
  });

  it('refuses when the answer is the other network', async () => {
    asked.mockResolvedValue(Networks.PUBLIC);
    await expect(boot()).rejects.toThrow(/answers for a different network/);
  });
});
