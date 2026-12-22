import { INestApplication } from '@nestjs/common';
import { Keypair } from '@stellar/stellar-sdk';
import { bootAuthApp } from '../auth/auth-test-helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AppConfigService } from '../config/app-config.service';
import { Sep12Service } from './sep12.service';
import { readDiditDecision } from './didit-decision';
import { customerTag, customerTagKey } from './didit-signature';
import { FINAL_DECLINE } from './screening-requirement';

const clean = { status: 'Approved', total_hits: 0, hits: [], warnings: [] };

describe('two deliveries for one person at the same moment, against the real database lock', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let sep12: Sep12Service;
  let cfg: AppConfigService;

  const saved = { secret: process.env.DIDIT_WEBHOOK_SECRET, environment: process.env.DIDIT_ENVIRONMENT };

  beforeAll(async () => {
    process.env.DIDIT_WEBHOOK_SECRET = 'example-webhook-secret-not-a-real-one';
    process.env.DIDIT_ENVIRONMENT = 'sandbox';
    app = await bootAuthApp();
    prisma = app.get(PrismaService);
    sep12 = app.get(Sep12Service);
    cfg = app.get(AppConfigService);
  });

  afterAll(async () => {
    await app.close();
    if (saved.secret === undefined) delete process.env.DIDIT_WEBHOOK_SECRET;
    else process.env.DIDIT_WEBHOOK_SECRET = saved.secret;
    if (saved.environment === undefined) delete process.env.DIDIT_ENVIRONMENT;
    else process.env.DIDIT_ENVIRONMENT = saved.environment;
  });

  const signed = (ref: string) => `${ref}.${customerTag(customerTagKey(cfg), ref)}`;

  const approvedFor = (ref: string, session: string) =>
    readDiditDecision({
      status: 'Approved',
      session_id: session,
      environment: cfg.diditEnvironment,
      vendor_data: signed(ref),
      decision: { aml_screenings: [clean], id_verifications: [{ status: 'Approved' }] },
    });

  const declinedByHandFor = (ref: string, session: string) =>
    readDiditDecision({
      status: 'Declined',
      session_id: session,
      environment: cfg.diditEnvironment,
      vendor_data: signed(ref),
      decision: {
        aml_screenings: [clean],
        id_verifications: [{ status: 'Declined' }],
        reviews: [{ new_status: 'Declined', comment: 'decided by hand' }],
      },
    });

  async function personWith(...wallets: string[]): Promise<string> {
    const person = await prisma.person.create({ data: {} });
    for (const w of wallets) {
      await prisma.walletLink.create({ data: { stellarAddress: w, personId: person.id, authMethod: 'SEP10' } });
    }
    return person.id;
  }

  async function following(ref: string, personId: string, session: string) {
    await prisma.kycVerification.create({
      data: { customerRef: ref, personId, status: 'PROCESSING', providerRef: session, verificationUrl: 'https://verify.invalid/x' },
    });
  }

  const AT = new Date();
  const LATER = new Date(AT.getTime() + 1000);

  it.each([
    ['the approval first', true],
    ['the decline first', false],
  ])('one wallet: %s, started together, ends refused with the final reason', async (_n, approvalFirst) => {
    for (let round = 0; round < 5; round++) {
      const ref = Keypair.random().publicKey();
      const personId = await personWith(ref);
      await following(ref, personId, 'sess-2');
      const approval = () => sep12.applyDelivery(approvedFor(ref, 'sess-2'), AT);
      const decline = () => sep12.applyDelivery(declinedByHandFor(ref, 'sess-1'), LATER);
      await Promise.all(approvalFirst ? [approval(), decline()] : [decline(), approval()]);
      const row = await prisma.kycVerification.findUnique({ where: { customerRef: ref } });
      expect(row).toMatchObject({ status: 'REJECTED', rejectionReason: FINAL_DECLINE });
    }
  });

  it.each([
    ['approval first', true],
    ['decline first', false],
  ])('one wallet, one after the other, %s: ends refused with the final reason', async (_n, approvalFirst) => {
    const ref = Keypair.random().publicKey();
    const personId = await personWith(ref);
    await following(ref, personId, 'sess-2');
    const approval = () => sep12.applyDelivery(approvedFor(ref, 'sess-2'), AT);
    const decline = () => sep12.applyDelivery(declinedByHandFor(ref, 'sess-1'), LATER);
    if (approvalFirst) {
      await approval();
      await decline();
    } else {
      await decline();
      await approval();
    }
    const row = await prisma.kycVerification.findUnique({ where: { customerRef: ref } });
    expect(row).toMatchObject({ status: 'REJECTED', rejectionReason: FINAL_DECLINE });
  });

  it.each([
    ['the approval first', true],
    ['the decline first', false],
  ])('two wallets of one person: %s, started together, never leaves the person accepted', async (_n, approvalFirst) => {
    for (let round = 0; round < 5; round++) {
      const a = Keypair.random().publicKey();
      const b = Keypair.random().publicKey();
      const personId = await personWith(a, b);
      await following(a, personId, 'sess-2');
      const approval = () => sep12.applyDelivery(approvedFor(a, 'sess-2'), AT);
      const decline = () => sep12.applyDelivery(declinedByHandFor(b, 'sess-1'), LATER);
      await Promise.all(approvalFirst ? [approval(), decline()] : [decline(), approval()]);
      const refused = await prisma.kycVerification.count({ where: { personId, status: 'REJECTED', rejectionReason: FINAL_DECLINE } });
      expect(refused).toBe(1);
      const seen: any = await sep12.get(a);
      expect(seen.status).toBe('REJECTED');
    }
  });
});
