import { ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MatchingService, matchableLpWhere } from './matching.service';
import { LpService } from '../lp/lp.service';
import { PersonService } from '../person/person.service';
import { seedVerifiedProvider } from '../../test/e2e-provider';

describe('the shared matching rule, run against a real database', () => {
  let prisma: PrismaService;
  const stellar = {
    getStakeInfo: jest.fn(async () => ({ staked: '1000000000000', unbonding: '0', eligible: true })),
  } as any;

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.onModuleInit();
  });

  beforeEach(async () => {
    await prisma.order.deleteMany({});
    await prisma.paymentMethod.deleteMany({});
    await prisma.lp.deleteMany({});
  });

  afterAll(async () => {
    await prisma.onModuleDestroy();
  });

  const cfg = (requireAml: boolean) => ({ kycRequireAml: requireAml }) as any;

  async function readers(lp: { id: string; stellarAddress: string }, requireAml = true, now = new Date()) {
    const alertCount = await prisma.lp.count({ where: { ...matchableLpWhere(requireAml, now), id: lp.id } });
    const me = await new LpService(prisma, stellar, cfg(requireAml)).me(lp.stellarAddress);
    let picked = true;
    try {
      await new MatchingService(prisma, stellar, new PersonService(prisma), cfg(requireAml)).pickLp('BANK', 'IDR', 1n);
    } catch (e) {
      if (!(e instanceof ServiceUnavailableException)) throw e;
      picked = false;
    }
    expect([alertCount > 0, me!.matchable]).toEqual([picked, picked]);
    return { matchable: picked, identityAccepted: me!.identityAccepted };
  }

  async function provider(refFor?: (address: string) => string) {
    const lp = await seedVerifiedProvider(prisma);
    await prisma.paymentMethod.create({
      data: { lpId: lp.id, rail: 'BANK', label: 'BCA', details: 'BCA 1', active: true },
    });
    if (refFor) {
      await prisma.kycVerification.update({
        where: { customerRef: lp.stellarAddress },
        data: { customerRef: refFor(lp.stellarAddress) },
      });
    }
    return lp;
  }

  it('admits a provider that is approved, online, beating, linked and accepted under its plain address, and says its identity is accepted', async () => {
    const lp = await provider();
    expect(await readers(lp)).toEqual({ matchable: true, identityAccepted: true });
  });

  it('refuses a check accepted only under a memo reference, and says the identity is not accepted (security finding 3)', async () => {
    const lp = await provider((a) => `${a}:7001`);
    expect(await readers(lp)).toEqual({ matchable: false, identityAccepted: false });
  });

  it('refuses a check accepted only under a muxed reference', async () => {
    const lp = await provider((a) => `M${a.slice(1)}`);
    expect(await readers(lp)).toEqual({ matchable: false, identityAccepted: false });
  });

  it('refuses a plain accepted check when the same person was rejected under a memo reference', async () => {
    const lp = await provider();
    await prisma.kycVerification.create({
      data: { customerRef: `${lp.stellarAddress}:7001`, personId: lp.personId, status: 'REJECTED' },
    });
    expect(await readers(lp)).toEqual({ matchable: false, identityAccepted: false });
  });

  it('refuses a provider whose wallet link was revoked: the link is cleared and the provider is refused (security finding 2)', async () => {
    const lp = await provider();
    const second = (await seedVerifiedProvider(prisma)).stellarAddress;
    await prisma.walletLink.update({ where: { stellarAddress: second }, data: { personId: lp.personId } });
    await new PersonService(prisma).revokeWallet(second, lp.stellarAddress);
    expect((await prisma.lp.findUnique({ where: { id: lp.id } }))!.personId).toBeNull();
    expect(await readers(lp)).toEqual({ matchable: false, identityAccepted: false });
  });

  it('refuses a provider whose app has not beaten within the window, and admits it with a 30 second beat', async () => {
    const lp = await provider();
    const now = new Date();
    await prisma.lp.update({ where: { id: lp.id }, data: { lastHeartbeatAt: new Date(now.getTime() - 7 * 24 * 3600 * 1000) } });
    expect(await prisma.lp.count({ where: { ...matchableLpWhere(true, now), id: lp.id } })).toBe(0);
    await prisma.lp.update({ where: { id: lp.id }, data: { lastHeartbeatAt: new Date(now.getTime() - 30_000) } });
    expect(await prisma.lp.count({ where: { ...matchableLpWhere(true, now), id: lp.id } })).toBe(1);
  });

  it('refuses a provider that has never beaten', async () => {
    const lp = await provider();
    await prisma.lp.update({ where: { id: lp.id }, data: { lastHeartbeatAt: null } });
    expect((await readers(lp)).matchable).toBe(false);
  });

  it('refuses a provider with no linked person', async () => {
    const lp = await provider();
    await prisma.lp.update({ where: { id: lp.id }, data: { personId: null } });
    expect(await readers(lp)).toEqual({ matchable: false, identityAccepted: false });
  });

  it('refuses an accepted but unscreened check when screening is required, and admits it when it is not', async () => {
    const lp = await provider();
    await prisma.kycVerification.update({ where: { customerRef: lp.stellarAddress }, data: { screenedAt: null } });
    expect(await readers(lp, true)).toEqual({ matchable: false, identityAccepted: false });
    expect(await readers(lp, false)).toEqual({ matchable: true, identityAccepted: true });
  });
});
