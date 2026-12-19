import { LpService } from './lp.service';
import { matchableLpWhere, providerIdentity } from '../matching/matching.service';

const LP_ADDR = 'GLPWALLET';
const NOW = new Date('2026-09-14T10:00:00.000Z');

const ROW = {
  id: 'lp1',
  stellarAddress: LP_ADDR,
  status: 'APPROVED',
  contact: 'provider@example.test',
  liquidityProof: 'proof',
  online: true,
  lastHeartbeatAt: NOW,
  createdAt: NOW,
  approvedAt: NOW,
  paymentMethods: [{ id: 'pm1', rail: 'BANK', active: true }],
};

function makePrisma(row: any, matchableCount: number, identityDone = matchableCount > 0) {
  return {
    lp: {
      findUnique: jest.fn().mockResolvedValue(row),
      count: jest.fn().mockImplementation(async ({ where }: any) => ('online' in where ? matchableCount : identityDone ? 1 : 0)),
    },
  } as any;
}

describe('LpService.me — the provider is told whether orders can reach them', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('asks the database the SHARED matchability rule for this one provider, with the config\'s screening requirement, so the badge cannot drift from the matcher', async () => {
    const prisma = makePrisma(ROW, 1);

    await new LpService(prisma, {} as any, { kycRequireAml: false } as any).me(LP_ADDR);

    expect(prisma.lp.count).toHaveBeenCalledWith({ where: { ...matchableLpWhere(false, NOW), id: 'lp1' } });
    expect(prisma.lp.count).not.toHaveBeenCalledWith({ where: { ...matchableLpWhere(true, NOW), id: 'lp1' } });
  });

  it('hands the config\'s screening requirement to the identity count too', async () => {
    const prisma = makePrisma(ROW, 1);

    await new LpService(prisma, {} as any, { kycRequireAml: false } as any).me(LP_ADDR);

    expect(prisma.lp.count).toHaveBeenCalledWith({ where: { id: 'lp1', person: providerIdentity(false) } });
  });

  it('asks whether the identity is Done with the same identity rule the gate uses', async () => {
    const prisma = makePrisma(ROW, 1);

    await new LpService(prisma, {} as any, { kycRequireAml: true } as any).me(LP_ADDR);

    expect(prisma.lp.count).toHaveBeenCalledWith({ where: { id: 'lp1', person: providerIdentity(true) } });
  });

  it('reports matchable true when the shared rule counts this provider, and changes nothing else in the response', async () => {
    const prisma = makePrisma(ROW, 1);

    const me = await new LpService(prisma, {} as any, { kycRequireAml: true } as any).me(LP_ADDR);

    expect(me).toMatchObject({ ...ROW, matchable: true });
  });

  it('reports matchable false when the shared rule does not count this provider, and changes nothing else in the response', async () => {
    const prisma = makePrisma(ROW, 0);

    const me = await new LpService(prisma, {} as any, { kycRequireAml: true } as any).me(LP_ADDR);

    expect(me).toMatchObject({ ...ROW, matchable: false });
  });

  it('returns null for a wallet that is not a provider, and never asks the matchability question', async () => {
    const prisma = makePrisma(null, 0);

    const me = await new LpService(prisma, {} as any, { kycRequireAml: true } as any).me(LP_ADDR);

    expect(me).toBeNull();
    expect(prisma.lp.count).not.toHaveBeenCalled();
  });

  describe('identityAccepted is true exactly when the provider passes the identity rule the gate uses', () => {
    const accepted = async (done: boolean, matchable = 0) =>
      (await new LpService(makePrisma(ROW, matchable, done), {} as any, { kycRequireAml: true } as any).me(LP_ADDR))!.identityAccepted;

    it('true when the shared identity rule counts the provider', async () => {
      expect(await accepted(true)).toBe(true);
    });

    it('false in every other case, including no linked person, and independent of the heartbeat', async () => {
      expect(await accepted(false)).toBe(false);
      expect(await accepted(true, 0)).toBe(true);
      expect(await accepted(false, 1)).toBe(false);
    });

    it('is a boolean, never the person id or a state', async () => {
      const me = await new LpService(makePrisma(ROW, 1), {} as any, { kycRequireAml: true } as any).me(LP_ADDR);
      expect(me).toHaveProperty('identityAccepted', true);
      expect(me).not.toHaveProperty('personId');
      expect(me).not.toHaveProperty('identity');
    });
  });

  it('Join-A: reports matchable false for a provider whose browser tab has been closed for a week, and true for a 30 second old beat', async () => {
    const mk = (beat: Date) => ({
      lp: {
        findUnique: jest.fn().mockResolvedValue({ ...ROW, lastHeartbeatAt: beat }),
        count: jest.fn().mockImplementation(async ({ where }: any) => {
          if (!('online' in where)) return 1;
          return beat.getTime() > where.lastHeartbeatAt.gt.getTime() ? 1 : 0;
        }),
      },
    }) as any;
    const cfg = { kycRequireAml: true } as any;
    const stale = await new LpService(mk(new Date(NOW.getTime() - 7 * 24 * 60 * 60 * 1000)), {} as any, cfg).me(LP_ADDR);
    const fresh = await new LpService(mk(new Date(NOW.getTime() - 30_000)), {} as any, cfg).me(LP_ADDR);
    expect(stale!.matchable).toBe(false);
    expect(fresh!.matchable).toBe(true);
  });
});
