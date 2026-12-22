import 'reflect-metadata';
import { Sep12Service } from './sep12.service';
import { IDENTITY_REFUSED_SENTENCE } from '../sep24/interactive-sentence';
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

function prismaFor(stored: any, tx: any = TX) {
  return {
    person: { update: jest.fn(async () => ({})) },
    kycVerification: {
      findUnique: jest.fn(async ({ where }: any) => (matches(stored, where) ? stored : null)),
      findFirst: jest.fn(async ({ where }: any) => (matches(stored, where) ? stored : null)),
    },
    sep24Transaction: { findUnique: jest.fn(async () => tx) },
    order: { findUnique: jest.fn(async () => (tx as any).order) },
  } as any;
}

const people = { lookupPerson: jest.fn(async () => ({ id: PERSON })) } as any;

function sep12For(stored: any, kycRequireAml: boolean) {
  return new Sep12Service(prismaFor(stored), people, {} as any, { kycRequireAml } as any, {} as any);
}

function sep24For(stored: any, kycRequireAml: boolean, tx: any = TX) {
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
    prismaFor(stored, tx),
    cfg,
    {} as any,
    {} as any,
    {} as any,
    people,
    {} as any,
    { refreshOrderStatus: jest.fn(async (_id: string, o: any) => o) } as any,
    { isConfigured: false } as any,
  );
  return { svc, token: mintInteractiveToken(cfg, 'tx-1', REF) };
}


const TITLE = 'Your identity check cannot continue right now';
const POPUP_P1 = 'The problem is with us or our verification partner, not with the details you sent. We have no refusal of your identity on record.';
const POPUP_P2 =
  'There is nothing you need to do for this identity check now. This page refreshes itself. When there is a next step, you see it here, for example a button to go on with the check, or the form to send your details again.';
const POPUP_P3 = 'You can close this page and come back later from your wallet. If you need help, write to support@lolipay.app.';
const CUSTOMER_MESSAGE =
  'Your identity check cannot continue right now. The problem is with us or our verification partner, not with the details you sent, and we have no refusal of your identity on record. There is nothing you need to do for this identity check now. Check again later. When there is a next step, you see it in place of this message, for example a link to go on with the check, or the form to send your details again. If you need help, write to support@lolipay.app.';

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
    expect(answer.message).not.toMatch(/deposit|trade|button|refreshes|escrow|order/i);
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
    expect((await sep12For(delivered, false).get(REF)).message).toBe(
      'this verification is still open at the provider; if it has expired, submit your details again after a day and a new one will be opened',
    );

    const accepted = row({ status: 'ACCEPTED', verifiedAt: fresh() });
    const a = sep24For(accepted, false);
    const ah = await a.svc.renderInteractive('tx-1', a.token);
    expect(/<h1>([^<]*)<\/h1>/.exec(ah)?.[1]).toBe('Checking your identity');
    expect((await sep12For(accepted, false).get(REF)).message).toContain('has not yet received');
  });

  it('answers REJECTED with the refused sentence for a link-less in-flight row whose person is refused under another wallet', async () => {
    const prisma = prismaFor(noLink());
    prisma.kycVerification.findFirst = jest.fn(async ({ where }: any) => (where.status === 'REJECTED' ? { customerRef: 'GOTHER' } : null));
    const svc = new Sep12Service(prisma, people, {} as any, { kycRequireAml: false } as any, {} as any);
    const answer = await svc.get(REF);
    expect(answer.status).toBe('REJECTED');
    expect(answer.message).toBe(IDENTITY_REFUSED_SENTENCE);
  });

  it('does not use the text for a stale row, which asks for the details again', async () => {
    const stale1 = noLink({ updatedAt: stale() });
    const { svc, token } = sep24For(stale1, false);
    expect(/<h1>([^<]*)<\/h1>/.exec(await svc.renderInteractive('tx-1', token))?.[1]).toBe('Verify your identity');
    expect((await sep12For(stale1, false).get(REF)).status).toBe('NEEDS_INFO');
  });
});

describe('the identity-check page says what to do about an order the person already has, and only when the order is theirs', () => {
  const STATUS_B =
    '<p>This page last saw the USDC you locked in escrow. You can check this withdrawal on its <a href="/sep24/interactive/tx-1/more-info">status page</a>.</p>';
  const ORDER_C =
    '<p>You already have an order for this deposit. Do not send rupiah for it now. If you already sent it, keep your receipt and sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a> to see the order.</p>';
  const withOrder = (flow: string, status: string, over: Record<string, unknown> = {}) => ({
    ...TX,
    flow,
    orderId: 'order-1',
    order: { id: 'order-1', status, personId: PERSON, settledAt: null, expiresAt: new Date(Date.now() + 3600_000), ...over },
  });
  const popup = async (tx: any) => {
    const { svc, token } = sep24For(noLink(), false, tx);
    return svc.renderInteractive('tx-1', token);
  };

  it('a withdrawal with the USDC locked in escrow gets the status-page paragraph right after the first one', async () => {
    const html = await popup(withOrder('WITHDRAW', 'FUNDED'));
    expect(html).toContain(`<p>${POPUP_P1}</p>${STATUS_B}<p>${POPUP_P2}</p>`);
    expect(html).not.toContain('You already have an order');
  });

  it.each(['MATCHED', 'CREATED', 'AWAITING_ONCHAIN'])('a withdrawal at %s gets neither paragraph', async (status) => {
    const html = await popup(withOrder('WITHDRAW', status));
    expect(html).not.toContain('last saw the USDC');
    expect(html).not.toContain('You already have an order');
  });

  it('a settled FUNDED withdrawal gets neither paragraph', async () => {
    const html = await popup(withOrder('WITHDRAW', 'FUNDED', { settledAt: new Date() }));
    expect(html).not.toContain('last saw the USDC');
  });

  it.each(['FUNDED', 'MATCHED'])('a deposit at %s gets the receipt paragraph and no status link', async (status) => {
    const html = await popup(withOrder('TOP_UP', status));
    expect(html).toContain(`<p>${POPUP_P1}</p>${ORDER_C}<p>${POPUP_P2}</p>`);
    expect(html).not.toContain('more-info');
    expect(html).not.toContain('last saw the USDC');
  });

  it.each([
    ['REFUNDED', '<p>This deposit closed without completing, so the escrow returned the USDC to the provider.'],
    ['DISPUTED', '<p>A dispute is open on this deposit. It is reviewed and then decided, and we cannot tell you how long that takes.</p>'],
  ])('a deposit at %s no longer reaches this page and gets its own page instead', async (status, sentence) => {
    const html = await popup(withOrder('TOP_UP', status));
    expect(html).not.toContain(POPUP_P1);
    expect(html).not.toContain('You already have an order');
    expect(html).toContain(sentence);
  });

  it('a settled deposit at RELEASED gets no receipt paragraph', async () => {
    const html = await popup(withOrder('TOP_UP', 'RELEASED'));
    expect(html).not.toContain('You already have an order');
    expect(html).not.toContain('more-info');
    expect(html).not.toContain('last saw the USDC');
  });

  it('no order gets neither paragraph', async () => {
    const html = await popup(TX);
    expect(html).not.toContain('last saw the USDC');
    expect(html).not.toContain('You already have an order');
  });

  it('an order that belongs to another person counts as no order, for a withdrawal and for a deposit', async () => {
    for (const [flow, status] of [['WITHDRAW', 'FUNDED'], ['TOP_UP', 'FUNDED']]) {
      const html = await popup(withOrder(flow, status, { personId: 'someone-else' }));
      expect(html).not.toContain('last saw the USDC');
      expect(html).not.toContain('You already have an order');
    }
  });
});
