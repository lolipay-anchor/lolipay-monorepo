import { Keypair } from '@stellar/stellar-sdk';
import { PrismaService } from '../src/prisma/prisma.service';

export interface SeededProvider {
  id: string;
  stellarAddress: string;
  personId: string;
}

export async function seedVerifiedProvider(
  prisma: PrismaService,
  opts: { stellarAddress?: string; contact?: string } = {},
): Promise<SeededProvider> {
  const stellarAddress = opts.stellarAddress ?? Keypair.random().publicKey();
  const contact = opts.contact ?? 'lp@e2e.test';
  const person = await prisma.person.create({ data: {} });
  await prisma.walletLink.upsert({
    where: { stellarAddress },
    update: { personId: person.id, status: 'ACTIVE' },
    create: { stellarAddress, personId: person.id, authMethod: 'SEP53' },
  });
  await prisma.kycVerification.deleteMany({ where: { customerRef: stellarAddress } });
  await prisma.kycVerification.create({
    data: {
      customerRef: stellarAddress,
      personId: person.id,
      status: 'ACCEPTED',
      deliveredAt: new Date(),
      screenedAt: new Date(),
      verifiedAt: new Date(),
    },
  });
  const fields = {
    status: 'APPROVED' as const,
    online: true,
    lastHeartbeatAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    contact,
    liquidityProof: 'proof',
    approvedAt: new Date(),
    personId: person.id,
  };
  const lp = await prisma.lp.upsert({
    where: { stellarAddress },
    update: fields,
    create: { stellarAddress, ...fields },
  });
  return { id: lp.id, stellarAddress, personId: person.id };
}
