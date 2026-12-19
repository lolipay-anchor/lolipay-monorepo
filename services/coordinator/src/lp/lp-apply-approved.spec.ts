import { ConflictException } from '@nestjs/common';
import { LpService, APPROVED_PROVIDER_APPLIED_AGAIN } from './lp.service';

describe('LpService.apply — an approved provider cannot be put back to waiting', () => {
  const ADDR = 'GLPWALLET';

  function makeSvc(status: string | null) {
    const prisma = {
      lp: {
        findUnique: jest.fn().mockResolvedValue(status ? { stellarAddress: ADDR, status } : null),
        create: jest.fn().mockResolvedValue({ status: 'PENDING' }),
        update: jest.fn().mockResolvedValue({ status: 'PENDING' }),
      },
      walletLink: { findUnique: jest.fn().mockResolvedValue(null) },
    } as any;
    const stellar = { hasUsdcTrustline: jest.fn().mockResolvedValue(true) } as any;
    return { svc: new LpService(prisma, stellar, { kycRequireAml: true } as any), prisma, stellar };
  }

  it('refuses an APPROVED provider with the named sentence and writes nothing', async () => {
    const { svc, prisma, stellar } = makeSvc('APPROVED');
    const err = await svc.apply(ADDR, 'a@b.co', 'proof').catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toBe(APPROVED_PROVIDER_APPLIED_AGAIN);
    expect(prisma.lp.update).not.toHaveBeenCalled();
    expect(prisma.lp.create).not.toHaveBeenCalled();
    expect(stellar.hasUsdcTrustline).not.toHaveBeenCalled();
  });

  it('still lets a PENDING provider re-submit', async () => {
    const { svc, prisma } = makeSvc('PENDING');
    await svc.apply(ADDR, 'a@b.co', 'proof');
    expect(prisma.lp.update).toHaveBeenCalledTimes(1);
  });

  it('still refuses SUSPENDED and REVOKED with the existing refusal, not the new one', async () => {
    for (const s of ['SUSPENDED', 'REVOKED']) {
      const { svc, prisma } = makeSvc(s);
      const err = await svc.apply(ADDR, 'a@b.co', 'proof').catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.message).not.toBe(APPROVED_PROVIDER_APPLIED_AGAIN);
      expect(prisma.lp.update).not.toHaveBeenCalled();
    }
  });
});
