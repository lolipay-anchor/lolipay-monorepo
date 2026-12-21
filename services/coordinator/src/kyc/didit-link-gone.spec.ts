import 'reflect-metadata';
import { Sep12Service } from './sep12.service';
import { Sep24Service } from '../sep24/sep24.service';
import { mintInteractiveToken } from '../sep24/interactive-token';

const DAY = 24 * 60 * 60 * 1000;
const PERSON = 'person-1';
const REF = 'GABC';

const stale = () => new Date(Date.now() - 40 * DAY);
const fresh = () => new Date(Date.now() - 60_000);

function row(over: Record<string, unknown>) {
  return {
    customerRef: REF,
    personId: PERSON,
    status: 'NEEDS_INFO',
    providerRef: null,
    verificationUrl: null,
    rejectionReason: null,
    deliveredAt: null,
    screenedAt: null,
    verifiedAt: null,
    updatedAt: fresh(),
    ...over,
  } as any;
}

function matches(candidate: any, where: any): boolean {
  if (!candidate) return false;
  if (where.status !== undefined && candidate.status !== where.status) return false;
  if (where.customerRef !== undefined && candidate.customerRef !== where.customerRef) return false;
  if (where.personId !== undefined && candidate.personId !== where.personId) return false;
  if (where.screenedAt?.not === null && candidate.screenedAt === null) return false;
  if (where.deliveredAt?.not === null && candidate.deliveredAt === null) return false;
  if (where.NOT?.customerRef !== undefined && candidate.customerRef === where.NOT.customerRef) return false;
  if (
    where.OR !== undefined &&
    !where.OR.some((clause: any) => matches(candidate, clause))
  ) {
    return false;
  }
  return true;
}

const TX = {
  id: 'tx-1',
  stellarAccount: REF,
  personId: PERSON,
  orderId: null,
  startedAt: new Date(),
  flow: 'TOP_UP',
  order: null,
};

function prismaFor(stored: any) {
  return {
    person: { update: jest.fn(async () => ({})) },
    kycVerification: {
      findUnique: jest.fn(async ({ where }: any) => (matches(stored, where) ? stored : null)),
      findFirst: jest.fn(async ({ where }: any) => (matches(stored, where) ? stored : null)),
    },
    sep24Transaction: { findUnique: jest.fn(async () => TX) },
  } as any;
}

const people = { lookupPerson: jest.fn(async () => ({ id: PERSON })) } as any;

function sep12For(stored: any, kycRequireAml: boolean) {
  return new Sep12Service(prismaFor(stored), people, {} as any, { kycRequireAml } as any, {} as any);
}

function sep24For(stored: any, kycRequireAml: boolean) {
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    kycRequireAml,
  } as any;
  const svc = new Sep24Service(
    prismaFor(stored),
    cfg,
    {} as any,
    {} as any,
    {} as any,
    people,
    {} as any,
    {} as any,
    { isConfigured: false } as any,
  );
  return { svc, token: mintInteractiveToken(cfg, 'tx-1', REF) };
}


const TITLE = 'Your identity check cannot continue right now';
const POPUP_P1 = 'The problem is with us or our verification partner, not with the details you sent. Your identity was not refused.';
const POPUP_P2 =
  'There is nothing you need to do now. This page refreshes itself. When there is a next step, you see it here, for example a button to go on with the check, or the form to send your details again.';
const POPUP_P3 = 'You can close this page and come back later from your wallet. If you need help, write to support@lolipay.app.';
const CUSTOMER_MESSAGE =
  'Your identity check cannot continue right now. The problem is with us or our verification partner, not with the details you sent, and your identity was not refused. There is nothing you need to do now. Check again later. When there is a next step, you see it in place of this message, for example a link to go on with the check, or the form to send your details again. If you need help, write to support@lolipay.app.';

const noLink = (over: Record<string, unknown> = {}) =>
  row({ status: 'PROCESSING', providerRef: 'session-1', verificationUrl: null, ...over });

describe('a verification open at the provider with no usable link says so instead of promising a wait', () => {
  it.each([
    ['no link stored', null],
    ['a link on another host', 'https://evil.example/s/1'],
    ['a plain http link', 'http://verify.didit.me/s/1'],
    ['an empty link', ''],
  ])('tells the person in the popup, with %s', async (_n, url) => {
    const { svc, token } = sep24For(noLink({ verificationUrl: url }), false);
    const html = await svc.renderInteractive('tx-1', token);
    expect(/<h1>([^<]*)<\/h1>/.exec(html)?.[1]).toBe(TITLE);
    expect(html).toContain(`<p>${POPUP_P1}</p>`);
    expect(html).toContain(`<p>${POPUP_P2}</p>`);
    expect(html).toContain(`<p>${POPUP_P3}</p>`);
    expect(html).toContain('http-equiv="refresh" content="10"');
    expect(html).not.toContain('Open Didit verification');
    expect(html).not.toContain('class="btn"');
  });

  it.each([
    ['no link stored', null],
    ['a link on another host', 'https://evil.example/s/1'],
    ['a plain http link', 'http://verify.didit.me/s/1'],
  ])('tells the person on GET /customer, with %s', async (_n, url) => {
    const answer = await sep12For(noLink({ verificationUrl: url }), false).get(REF);
    expect(answer.status).toBe('PROCESSING');
    expect(answer.message).toBe(CUSTOMER_MESSAGE);
    expect(answer.message).not.toMatch(/deposit|trade|button|refreshes/i);
  });

  it('keeps the old texts where the link is usable, the delivery arrived, or the row is accepted', async () => {
    const usable = noLink({ verificationUrl: 'https://verify.didit.me/s/1' });
    const { svc, token } = sep24For(usable, false);
    expect(await svc.renderInteractive('tx-1', token)).toContain('Open Didit verification');
    expect((await sep12For(usable, false).get(REF)).message).toContain('/s/1');

    const delivered = noLink({ deliveredAt: fresh(), screenedAt: null });
    const d = sep24For(delivered, false);
    const dh = await d.svc.renderInteractive('tx-1', d.token);
    expect(/<h1>([^<]*)<\/h1>/.exec(dh)?.[1]).toBe('Checking your identity');
    expect((await sep12For(delivered, false).get(REF)).message).toContain('still open at the provider');

    const accepted = row({ status: 'ACCEPTED', verifiedAt: fresh() });
    const a = sep24For(accepted, false);
    const ah = await a.svc.renderInteractive('tx-1', a.token);
    expect(/<h1>([^<]*)<\/h1>/.exec(ah)?.[1]).toBe('Checking your identity');
    expect((await sep12For(accepted, false).get(REF)).message).toContain('has not yet received');
  });

  it('does not use the text for a stale row, which asks for the details again', async () => {
    const stale1 = noLink({ updatedAt: stale() });
    const { svc, token } = sep24For(stale1, false);
    expect(/<h1>([^<]*)<\/h1>/.exec(await svc.renderInteractive('tx-1', token))?.[1]).toBe('Verify your identity');
    expect((await sep12For(stale1, false).get(REF)).status).toBe('NEEDS_INFO');
  });
});
