import { resolveRole } from './role.util';

function makePrisma(lp: any) {
  return {
    walletLink: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) },
    lp: { findUnique: jest.fn().mockResolvedValue(lp) },
  } as any;
}

describe('resolveRole', () => {
  const ADMIN = 'GADMIN...';
  const LP_ADDR = 'GLP...';
  const USER_ADDR = 'GUSER...';

  it('returns admin for an allowlisted address without consulting the provider table', async () => {
    const prisma = makePrisma(null);
    await expect(resolveRole(ADMIN, prisma, [ADMIN], 'session')).resolves.toBe('admin');
    expect(prisma.lp.findUnique).not.toHaveBeenCalled();
  });

  it('returns lp for an APPROVED Lp row', async () => {
    const prisma = makePrisma({ stellarAddress: LP_ADDR, status: 'APPROVED' });
    await expect(resolveRole(LP_ADDR, prisma, [ADMIN], 'session')).resolves.toBe('lp');
  });

  it('returns user for a PENDING/suspended Lp row (not yet/no-longer approved)', async () => {
    const prisma = makePrisma({ stellarAddress: LP_ADDR, status: 'PENDING' });
    await expect(resolveRole(LP_ADDR, prisma, [ADMIN], 'session')).resolves.toBe('user');
  });

  it('returns user for an address with no Lp row at all', async () => {
    const prisma = makePrisma(null);
    await expect(resolveRole(USER_ADDR, prisma, [ADMIN], 'session')).resolves.toBe('user');
  });

  it('admin allowlist takes precedence even if that address ALSO has an Lp row', async () => {
    const prisma = makePrisma({ stellarAddress: ADMIN, status: 'APPROVED' });
    await expect(resolveRole(ADMIN, prisma, [ADMIN], 'session')).resolves.toBe('admin');
    expect(prisma.lp.findUnique).not.toHaveBeenCalled();
  });
});

describe('resolveRole with a resolver address', () => {
  const ADMIN = 'GADMIN...';
  const RESOLVER = 'GRESOLVER...';

  it('settles admin first, then resolver, then provider, then user', async () => {
    const prisma = makePrisma({ stellarAddress: RESOLVER, status: 'APPROVED' });
    await expect(resolveRole(RESOLVER, prisma, [ADMIN], 'session', RESOLVER)).resolves.toBe('resolver');
    expect(prisma.lp.findUnique).not.toHaveBeenCalled();
    await expect(resolveRole(ADMIN, makePrisma(null), [ADMIN], 'session', ADMIN)).resolves.toBe('admin');
  });

  it('grants the role to nobody while the setting is unset', async () => {
    await expect(resolveRole(RESOLVER, makePrisma(null), [ADMIN], 'session')).resolves.toBe('user');
    await expect(resolveRole(RESOLVER, makePrisma(null), [ADMIN], 'session', undefined)).resolves.toBe('user');
  });

  it('never promotes a token that may not be promoted', async () => {
    await expect(resolveRole(RESOLVER, makePrisma(null), [ADMIN], 'sep10', RESOLVER)).resolves.toBe('user');
  });

  it('leaves everyone else as before', async () => {
    await expect(resolveRole('GOTHER', makePrisma(null), [ADMIN], 'session', RESOLVER)).resolves.toBe('user');
  });
});
