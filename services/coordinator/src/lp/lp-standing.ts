import type { Prisma } from '../generated/prisma/client';

type Db = Pick<Prisma.TransactionClient, 'lp' | 'kycVerification'>;

export async function providerStoodDown(db: Db, lpId: string): Promise<boolean> {
  const lp = await db.lp.findUnique({ where: { id: lpId }, select: { status: true, personId: true } });
  if (!lp) return false;
  if (lp.status !== 'APPROVED') return true;
  if (!lp.personId) return false;
  const refusal = await db.kycVerification.findFirst({
    where: { personId: lp.personId, status: 'REJECTED' },
    select: { status: true },
  });
  return refusal !== null;
}
