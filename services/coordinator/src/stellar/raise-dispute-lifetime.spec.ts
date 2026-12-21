import { Account, Transaction } from '@stellar/stellar-sdk';
import { StellarReadService } from './stellar-read.service';

const SOURCE = 'GBEIUZUZ625KNMPNMKX7HSF2GPXZRD6CL7OUH7JD5CQQXNTTKLZNMSIA';
const CONTRACT = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const PASSPHRASE = 'Test SDF Network ; September 2015';

function harness() {
  const svc = new StellarReadService({
    rpcUrl: 'x',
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
