import { Logger } from '@nestjs/common';
import { orderProofFor } from './test-helpers';

const RESOLVER = 'GRESOLVER';

function svcWith(opts: { disputeAt?: Date | null; live?: string | Error; contractId?: string | null; userAddress?: string } = {}) {
  const order = {
    id: 'order-1',
    userAddress: opts.userAddress ?? 'GUSER',
    lp: { stellarAddress: 'GLP', status: 'APPROVED' },
    contractId: opts.contractId === undefined ? 'COLD' : opts.contractId,
    disputeAt: opts.disputeAt === undefined ? new Date() : opts.disputeAt,
    proofUrl: 'proofs/a.png',
    disputeEvidenceUrl: 'evidence/a.pdf',
  };
  const prisma = { order: { findUnique: jest.fn().mockResolvedValue(order) } } as any;
  const live = opts.live ?? RESOLVER;
  const stellar = {
    readEscrowResolver: live instanceof Error ? jest.fn().mockRejectedValue(live) : jest.fn().mockResolvedValue(live),
  } as any;
  const cfg = { adminAddresses: ['GADMIN'], escrowContractId: 'CCURRENT', platformWallet: 'GP', resolverAddress: RESOLVER } as any;
  return { svc: orderProofFor(prisma, stellar, cfg, {} as any), stellar };
}

const readers: Array<['getProofFile' | 'getDisputeEvidenceFile', string]> = [
  ['getProofFile', 'proof'],
  ['getDisputeEvidenceFile', 'dispute evidence'],
];

describe.each(readers)('%s for the resolver', (method, kind) => {
  afterEach(() => jest.restoreAllMocks());

  it('admits the live resolver of the order\'s own escrow on a disputed order, and logs the read with the order id', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { svc, stellar } = svcWith();
    await expect((svc as any)[method]('order-1', RESOLVER, 'resolver')).resolves.toMatchObject({ key: expect.any(String) });
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('COLD');
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes('order-1') && l.includes(RESOLVER))).toHaveLength(1);
  });

  it(`refuses the ${kind} of an order with no dispute seen on chain`, async () => {
    const { svc } = svcWith({ disputeAt: null });
    await expect((svc as any)[method]('order-1', RESOLVER, 'resolver')).rejects.toThrow(/dispute/);
  });

  it('refuses a login the chain does not name, which is also what an old-escrow order does to the new resolver', async () => {
    const { svc } = svcWith({ live: 'GOLDRESOLVER' });
    await expect((svc as any)[method]('order-1', RESOLVER, 'resolver')).rejects.toThrow(/not the resolver/);
  });

  it('refuses rather than passes when the chain cannot be read', async () => {
    const { svc } = svcWith({ live: new Error('rpc down') });
    await expect((svc as any)[method]('order-1', RESOLVER, 'resolver')).rejects.toThrow(/cannot read/);
  });

  it('does not let party status stand in for the chain check', async () => {
    const { svc } = svcWith({ userAddress: RESOLVER, live: 'GOTHER' });
    await expect((svc as any)[method]('order-1', RESOLVER, 'resolver')).rejects.toThrow(/not the resolver/);
  });

  it('leaves the admin and the parties as they were, with no chain read', async () => {
    const { svc, stellar } = svcWith();
    await expect((svc as any)[method]('order-1', 'GADMIN', 'admin')).resolves.toBeDefined();
    await expect((svc as any)[method]('order-1', 'GUSER', 'user')).resolves.toBeDefined();
    expect(stellar.readEscrowResolver).not.toHaveBeenCalled();
  });
});
