import { Account, Transaction } from '@stellar/stellar-sdk';
import { StellarReadService } from './stellar-read.service';

const SOURCE = 'GBEIUZUZ625KNMPNMKX7HSF2GPXZRD6CL7OUH7JD5CQQXNTTKLZNMSIA';
const CONTRACT = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const PASSPHRASE = 'Test SDF Network ; September 2015';

function harness(rpcUrl = 'x') {
  const svc = new StellarReadService({
    rpcUrl,
    networkPassphrase: PASSPHRASE,
    stakingContractId: CONTRACT,
    escrowContractId: CONTRACT,
  } as any);
  (svc as any).createRpcServer = () => ({
    getAccount: async () => new Account(SOURCE, '1'),
    prepareTransaction: async (tx: any) => ({ toXdr: () => tx.toEnvelope() }),
  });
  return svc;
}

describe('the dispute transaction is valid for about a minute, so it cannot outlive the check that allowed it', () => {
  it('maxTime is at most 61 seconds ahead', async () => {
    const now = Math.floor(Date.now() / 1000);
    const { xdr } = await harness().buildRaiseDisputeTx(CONTRACT, SOURCE, 'ab'.repeat(32));
    const maxTime = Number(new Transaction(xdr as any, PASSPHRASE).timeBounds!.maxTime);
    expect(maxTime).toBeGreaterThanOrEqual(now + 59);
    expect(maxTime).toBeLessThanOrEqual(now + 61);
  });
});

describe('the strict trade read passes its retry options down to the simulation', () => {
  it('forwards attempts', async () => {
    const svc = harness();
    const simulateCall = jest.fn(async (..._args: any[]) => null);
    (svc as any).simulateCall = simulateCall;
    await svc.getTradeStatusStrict(CONTRACT, 'ab'.repeat(32), { attempts: 1 });
    expect(simulateCall.mock.calls[0][3]).toEqual({ attempts: 1 });
  });
});

describe('a single-attempt strict read really makes one attempt in each rpc call it issues', () => {
  const { Server } = jest.requireActual('@stellar/stellar-sdk/rpc');
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const run = async (opts: { attempts: number } | undefined) => {
    const getAccount = jest.spyOn(Server.prototype, 'getAccount').mockRejectedValue(new Error('503 service unavailable'));
    const simulate = jest.spyOn(Server.prototype, 'simulateTransaction').mockRejectedValue(new Error('503 service unavailable'));
    const svc = harness('https://rpc.example.invalid');
    const pending = svc.getTradeStatusStrict(CONTRACT, 'ab'.repeat(32), opts).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(60_000);
    await pending;
    return { getAccount, simulate };
  };

  it('with attempts 1 the account load is tried once', async () => {
    expect((await run({ attempts: 1 })).getAccount).toHaveBeenCalledTimes(1);
  });

  it('without options the account load is retried', async () => {
    expect((await run(undefined)).getAccount.mock.calls.length).toBeGreaterThan(1);
  });

  it('with attempts 1 the simulation is tried once', async () => {
    const getAccount = jest.spyOn(Server.prototype, 'getAccount').mockResolvedValue(new Account(SOURCE, '1'));
    const simulate = jest.spyOn(Server.prototype, 'simulateTransaction').mockRejectedValue(new Error('503 service unavailable'));
    const svc = harness('https://rpc.example.invalid');
    const pending = svc.getTradeStatusStrict(CONTRACT, 'ab'.repeat(32), { attempts: 1 }).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(getAccount).toHaveBeenCalled();
    expect(simulate).toHaveBeenCalledTimes(1);
  });

  it('without options the simulation is retried', async () => {
    jest.spyOn(Server.prototype, 'getAccount').mockResolvedValue(new Account(SOURCE, '1'));
    const simulate = jest.spyOn(Server.prototype, 'simulateTransaction').mockRejectedValue(new Error('503 service unavailable'));
    const svc = harness('https://rpc.example.invalid');
    const pending = svc.getTradeStatusStrict(CONTRACT, 'ab'.repeat(32)).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(simulate.mock.calls.length).toBeGreaterThan(1);
  });
});
