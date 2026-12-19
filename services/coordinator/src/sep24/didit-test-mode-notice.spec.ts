import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';

const REF = 'GREFERENCE';
const PERSON = 'person-1';
const LIVE_SENTENCE = '<p>Next, our verification partner Didit checks your document — have your KTP or passport ready and your phone nearby.</p>';
const TEST_SENTENCE =
  '<p>Next, our verification partner Didit runs this check in its test mode, which returns a test result and does not confirm a real document. Do not upload your own identity document. Use only a sample document that Didit offers you. Keep your phone nearby.</p>';
const TEST_NOTICE = '<p>This is a test. Do not upload your own identity document. Use only a sample document that Didit offers you.</p>';

function matches(c: any, where: any): boolean {
  if (!c) return false;
  if (where.status !== undefined && c.status !== where.status) return false;
  if (where.customerRef !== undefined && c.customerRef !== where.customerRef) return false;
  if (where.personId !== undefined && c.personId !== where.personId) return false;
  if (where.OR !== undefined && !where.OR.some((w: any) => matches(c, w))) return false;
  return true;
}

function render(environment: string | undefined, stored: any) {
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml: true,
    ...(environment === undefined ? {} : { diditEnvironment: environment }),
  } as any;
  const tx = { id: 'tx-1', stellarAccount: REF, personId: PERSON, orderId: null, startedAt: new Date(), flow: 'TOP_UP', order: null };
  const prisma: any = {
    person: { update: async () => ({}) },
    kycVerification: {
      findUnique: async ({ where }: any) => (matches(stored, where) ? stored : null),
      findFirst: async ({ where }: any) => (matches(stored, where) ? stored : null),
    },
    sep24Transaction: { findUnique: async () => tx },
  };
  const people: any = { lookupPerson: async () => ({ id: PERSON }) };
  const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, {} as any, { isConfigured: false } as any);
  return svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', REF));
}

const WAITING = { customerRef: REF, personId: PERSON, status: 'PROCESSING', providerRef: 'sess-1', updatedAt: new Date(), verifiedAt: null, deliveredAt: null, screenedAt: null, verificationUrl: 'https://verify.didit.me/u/abc' };

describe('the identity screen says so when the check runs in the vendor test mode', () => {
  it('keeps the sentence about having a document ready when the environment is live', async () => {
    const html = await render('live', null);
    expect(html).toContain('Verify your identity');
    expect(html).toContain(LIVE_SENTENCE);
    expect(html).not.toContain('test mode');
  });

  it.each(['sandbox', 'mock', 'anything-else'])('tells the person not to upload their own document when the environment is %s', async (environment) => {
    const html = await render(environment, null);
    expect(html).toContain(TEST_SENTENCE);
    expect(html).not.toContain('have your KTP or passport ready');
  });
});

describe('the page that opens the vendor flow says so when the check runs in the vendor test mode', () => {
  it('adds nothing when the environment is live', async () => {
    const html = await render('live', WAITING);
    expect(html).toContain('Verify your identity with Didit');
    expect(html).not.toContain('This is a test.');
  });

  it.each(['sandbox', 'mock'])('puts the notice above the button when the environment is %s', async (environment) => {
    const html = await render(environment, WAITING);
    expect(html).toContain(TEST_NOTICE);
    expect(html.indexOf(TEST_NOTICE)).toBeLessThan(html.indexOf('Open Didit verification'));
  });
});
