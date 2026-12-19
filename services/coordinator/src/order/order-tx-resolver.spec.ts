import { orderTxFor } from './test-helpers';

const USER = 'GUSER';
const LP = 'GLP';
const RESOLVER = 'GRESOLVER';
const CONTRACT_ADMIN = 'GCONTRACTADMIN';

function svcWith(opts: {
  resolverAddress?: string;
  disputeAt?: Date | null;
  contractId?: string | null;
  status?: 'DISPUTED' | 'REFUNDED';
  live?: string | Error;
} = {}) {
  const order = {
    id: 'order-1',
    tradeId: 'a'.repeat(64),
    contractId: opts.contractId === undefined ? 'COLDESCROW' : opts.contractId,
    userAddress: USER,
    flow: 'TOP_UP',
    status: opts.status ?? 'DISPUTED',
    fiatCurrency: 'IDR',
    usdcAmount: 100000000n,
    fiatAmount: 1600000n,
    platformFeeBps: 30,
    lpFeeBps: 120,
    platformWallet: 'GPLATFORM',
    lpWallet: LP,
    lpId: 'lp1',
    lp: { stellarAddress: LP },
    disputeAt: opts.disputeAt === undefined ? new Date() : opts.disputeAt,
    payDeadline: 4_000_000_000n,
    confirmDeadline: 4_000_003_600n,
    disputeDeadline: 4_000_009_000n,
    settledAt: new Date(),
    expiresAt: new Date(3_999_999_400_000),
    createdAt: new Date(),
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValue({ ...order }),
      update: jest.fn().mockResolvedValue({ ...order }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    config: { upsert: jest.fn().mockResolvedValue({ id: 1, requireProof: false, postSettleDisputeWindowSecs: 7200 }) },
  } as any;
  const live = opts.live ?? RESOLVER;
  const stellar = {
    readDisputeSigners: jest.fn().mockResolvedValue({ resolver: RESOLVER, admin: CONTRACT_ADMIN }),
    readEscrowResolver: live instanceof Error ? jest.fn().mockRejectedValue(live) : jest.fn().mockResolvedValue(live),
    buildResolveTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
    buildSlashTx: jest.fn().mockResolvedValue({ xdr: 'x', networkPassphrase: 'p' }),
    getTradeStatus: jest.fn().mockResolvedValue(null),
    getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'REFUNDED', liabilityEstablished: true, slashDeadline: 4_000_009_000n }),
    getSlashedSoFar: jest.fn().mockResolvedValue(0n),
  } as any;
  const cfg = { platformWallet: 'GPLATFORM', escrowContractId: 'CCURRENT', stakingContractId: 'CSTAKING', resolverAddress: opts.resolverAddress } as any;
  return { svc: orderTxFor(prisma, stellar, cfg), stellar };
}

describe('with RESOLVER_ADDRESS set, only the resolver builds a verdict or a slash', () => {
  it('builds resolve for the resolver the contract names', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER });
    await svc.buildResolveTx('order-1', RESOLVER, 'refund');
    expect(stellar.buildResolveTx).toHaveBeenCalled();
  });

  it('refuses resolve for the contract admin, which the unset state still accepts', async () => {
    const set = svcWith({ resolverAddress: RESOLVER });
    await expect(set.svc.buildResolveTx('order-1', CONTRACT_ADMIN, 'refund')).rejects.toThrow(/only its resolver/);
    expect(set.stellar.buildResolveTx).not.toHaveBeenCalled();
    const unset = svcWith({});
    await unset.svc.buildResolveTx('order-1', CONTRACT_ADMIN, 'refund');
    expect(unset.stellar.buildResolveTx).toHaveBeenCalled();
  });

  it('refuses slash for the contract admin, and checks the staking contract', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER, status: 'REFUNDED' });
    await expect(svc.buildSlashTx('order-1', CONTRACT_ADMIN, 1n)).rejects.toThrow(/only its resolver/);
    expect(stellar.readDisputeSigners).toHaveBeenCalledWith('CSTAKING');
    expect(stellar.buildSlashTx).not.toHaveBeenCalled();
  });

  it('builds slash for the resolver', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER, status: 'REFUNDED' });
    await svc.buildSlashTx('order-1', RESOLVER, 1n);
    expect(stellar.buildSlashTx).toHaveBeenCalled();
  });
});

describe('slash-state for a resolver', () => {
  const caller = { role: 'resolver', address: RESOLVER };

  it('is refused on an order with no dispute seen on chain', async () => {
    const { svc } = svcWith({ resolverAddress: RESOLVER, disputeAt: null });
    await expect(svc.orderForSlashState('order-1', caller)).rejects.toThrow(/dispute/);
  });

  it('asks the order\'s own escrow, and admits the live resolver of a disputed order', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER });
    await expect(svc.orderForSlashState('order-1', caller)).resolves.toMatchObject({ tradeId: 'a'.repeat(64) });
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('COLDESCROW');
  });

  it('asks the current escrow for an order that records no contract', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER, contractId: null });
    await svc.orderForSlashState('order-1', caller);
    expect(stellar.readEscrowResolver).toHaveBeenCalledWith('CCURRENT');
  });

  it('is refused when the chain names someone else, and when the chain cannot be read', async () => {
    await expect(svcWith({ resolverAddress: RESOLVER, live: 'GNEW' }).svc.orderForSlashState('order-1', caller)).rejects.toThrow(/not the resolver/);
    await expect(svcWith({ resolverAddress: RESOLVER, live: new Error('down') }).svc.orderForSlashState('order-1', caller)).rejects.toThrow(/cannot read/);
  });

  it('leaves the admin as it was, with no chain read', async () => {
    const { svc, stellar } = svcWith({ resolverAddress: RESOLVER, disputeAt: null });
    await expect(svc.orderForSlashState('order-1', { role: 'admin', address: 'GADMIN' })).resolves.toBeDefined();
    expect(stellar.readEscrowResolver).not.toHaveBeenCalled();
    await expect(svc.orderForSlashState('order-1')).resolves.toBeDefined();
  });
});
