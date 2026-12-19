import { unfundedSignerRead } from '../sep10/horizon.fake';
import { AccountSignersService } from '../sep10/account-signers.service';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { createHash } from 'crypto';
import { seedVerifiedProvider } from '../../test/e2e-provider';
import { APPROVED_PROVIDER_APPLIED_AGAIN, LP_NOT_ELIGIBLE_TO_APPLY } from '../lp/lp.service';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { PRICE_ADAPTER } from '../rate/rate.module';
import { ThrottlerStorage } from '@nestjs/throttler';

const noopStorage = {
  increment: async () => ({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 }),
};

async function mintJwt(app: INestApplication, kp: Keypair): Promise<string> {
  const ch = await request(app.getHttpServer()).post('/auth/challenge').send({ address: kp.publicKey() }).expect(201);
  const payload = Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(ch.body.nonce, 'utf8')]);
  const signature = Buffer.from(kp.sign(createHash('sha256').update(payload).digest())).toString('base64');
  const res = await request(app.getHttpServer())
    .post('/auth/verify')
    .send({ address: kp.publicKey(), nonce: ch.body.nonce, signature })
    .expect(201);
  return res.body.jwt as string;
}

let trustline: (address?: string) => Promise<boolean> = async () => true;

describe('POST /lp/apply through the real guards and a real row', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AccountSignersService)
      .useValue(unfundedSignerRead())
      .overrideProvider(PRICE_ADAPTER)
      .useValue({ name: 'fake', fetchPrices: jest.fn().mockResolvedValue({ IDR: '16000' }) })
      .overrideProvider(StellarReadService)
      .useValue({ hasUsdcTrustline: (...a: any[]) => trustline(...a) })
      .overrideProvider(ThrottlerStorage)
      .useValue(noopStorage)
      .compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = mod.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses an APPROVED provider with 409 and leaves status, approvedAt and contact as they were', async () => {
    const kp = Keypair.random();
    await seedVerifiedProvider(prisma, { stellarAddress: kp.publicKey(), contact: 'before@e2e.test' });
    const before = await prisma.lp.findUniqueOrThrow({ where: { stellarAddress: kp.publicKey() } });
    const jwt = await mintJwt(app, kp);
    const res = await request(app.getHttpServer())
      .post('/lp/apply')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ contact: 'after@e2e.test', liquidityProof: 'other proof' })
      .expect(409);
    expect(res.body.message).toBe(APPROVED_PROVIDER_APPLIED_AGAIN);
    const after = await prisma.lp.findUniqueOrThrow({ where: { stellarAddress: kp.publicKey() } });
    expect(after.status).toBe('APPROVED');
    expect(after.approvedAt?.getTime()).toBe(before.approvedAt?.getTime());
    expect(after.contact).toBe('before@e2e.test');
  });

  it.each([
    ['APPROVED', APPROVED_PROVIDER_APPLIED_AGAIN],
    ['SUSPENDED', LP_NOT_ELIGIBLE_TO_APPLY],
    ['REVOKED', LP_NOT_ELIGIBLE_TO_APPLY],
  ] as const)('a decision of %s that lands during the trustline call is not overwritten with PENDING', async (decision, sentence) => {
    const kp = Keypair.random();
    await prisma.lp.create({ data: { stellarAddress: kp.publicKey(), contact: 'c@e2e.test', liquidityProof: 'p' } });
    const jwt = await mintJwt(app, kp);
    trustline = async () => {
      await prisma.lp.update({
        where: { stellarAddress: kp.publicKey() },
        data: { status: decision, approvedAt: decision === 'APPROVED' ? new Date() : null },
      });
      return true;
    };
    try {
      const res = await request(app.getHttpServer())
        .post('/lp/apply')
        .set('Authorization', `Bearer ${jwt}`)
        .send({ contact: 'late@e2e.test', liquidityProof: 'late' })
        .expect(409);
      expect(res.body.message).toBe(sentence);
    } finally {
      trustline = async () => true;
    }
    const after = await prisma.lp.findUniqueOrThrow({ where: { stellarAddress: kp.publicKey() } });
    expect(after.status).toBe(decision);
    expect(after.contact).toBe('c@e2e.test');
  });

  it('a waiting applicant who applies again gets its own fields back and never the administrator note', async () => {
    const kp = Keypair.random();
    await prisma.lp.create({
      data: { stellarAddress: kp.publicKey(), contact: 'c@e2e.test', liquidityProof: 'p', approvalNote: 'internal note', alertEmail: 'alerts@e2e.test' },
    });
    const jwt = await mintJwt(app, kp);
    const res = await request(app.getHttpServer())
      .post('/lp/apply')
      .set('Authorization', `Bearer ${jwt}`)
      .send({ contact: 'again@e2e.test', liquidityProof: 'p2' })
      .expect(201);
    expect(res.body.status).toBe('PENDING');
    expect(res.body.contact).toBe('again@e2e.test');
    expect(res.body).not.toHaveProperty('approvalNote');
    expect(res.body).not.toHaveProperty('alertEmail');
  });

  it('two first applications at once give one row and no 500', async () => {
    const kp = Keypair.random();
    const jwt = await mintJwt(app, kp);
    trustline = async () => {
      await new Promise((r) => setTimeout(r, 150));
      return true;
    };
    try {
      const send = () =>
        request(app.getHttpServer())
          .post('/lp/apply')
          .set('Authorization', `Bearer ${jwt}`)
          .send({ contact: 'twice@e2e.test', liquidityProof: 'p' });
      const [a, b] = await Promise.all([send(), send()]);
      expect([a.status, b.status].filter((c) => c >= 500)).toEqual([]);
      expect([a.status, b.status].some((c) => c === 201)).toBe(true);
    } finally {
      trustline = async () => true;
    }
    expect(await prisma.lp.count({ where: { stellarAddress: kp.publicKey() } })).toBe(1);
  });
});
