import { Prisma } from '../generated/prisma/client';
import { LpService } from './lp.service';

describe('LpService.apply — the loser of an application race', () => {
  const ADDR = 'GLPWALLET';
  const FULL_ROW: Record<string, unknown> = {
    id: 'lp1',
    stellarAddress: ADDR,
    status: 'PENDING',
    contact: 'a@b.co',
    liquidityProof: 'proof',
    online: false,
    lastHeartbeatAt: null,
    createdAt: new Date(0),
    approvedAt: null,
    paymentMethods: [],
    approvalNote: 'internal note about this applicant',
    alertEmail: 'private@example.com',
  };

  function project(row: Record<string, unknown>, select?: Record<string, boolean>) {
    if (!select) return { ...row };
    return Object.fromEntries(Object.entries(row).filter(([k]) => select[k]));
  }

  function makeSvc() {
    const findUnique = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockImplementation(async (args: any) => project(FULL_ROW, args.select));
    const prisma = {
      lp: {
        findUnique,
        create: jest.fn().mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'x' }),
        ),
        update: jest.fn(),
      },
      walletLink: { findUnique: jest.fn().mockResolvedValue(null) },
    } as any;
    const stellar = { hasUsdcTrustline: jest.fn().mockResolvedValue(true) } as any;
    return new LpService(prisma, stellar, { kycRequireAml: true } as any);
  }

  it('gets the pending application back without approvalNote or alertEmail', async () => {
    const out: any = await makeSvc().apply(ADDR, 'a@b.co', 'proof');
    expect(out.status).toBe('PENDING');
    expect(out.id).toBe('lp1');
    expect(out).not.toHaveProperty('approvalNote');
    expect(out).not.toHaveProperty('alertEmail');
  });
});
