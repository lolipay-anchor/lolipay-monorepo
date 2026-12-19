import { NotFoundException } from '@nestjs/common';
import { Sep24Controller } from './sep24.controller';
import { Sep24Service } from './sep24.service';
import { InteractiveErrorFilter } from './interactive-error.filter';
import { mintInteractiveToken } from './interactive-token';
import { sessionCookieName, sessionCookieOptions } from './interactive-session';
import { serializeSep24 } from './sep24-transaction';

const cfg = {
  anchorBaseUrl: 'https://api.lolipay.app',
  usdcAssetCode: 'USDC',
  usdcAssetIssuer: 'GISSUER',
  networkPassphrase: 'Test SDF Network ; September 2015',
  kycRequireAml: true,
  rpcUrl: 'https://rpc.example.test',
  jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
  jwtIssuer: 'https://lolipay.app',
  jwtAudience: 'lolipay-app',
} as any;

const ID = 'tx-1';
const OWNER = 'GOWNER';

function build(flow: 'TOP_UP' | 'WITHDRAW', status: string | null, opts: { known?: boolean; payDeadline?: bigint; settlementTxHash?: string | null; lockTxHash?: string | null } = {}) {
  const order = status && {
    id: 'order-1',
    status,
    personId: 'person-1',
    flow,
    usdcAmount: 111700000n,
    fiatAmount: 200000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    payDeadline: opts.payDeadline ?? 4_000_000_000n,
    confirmDeadline: 4_000_010_000n,
    ref: 'LP-42',
    lpPaymentLabel: 'BCA',
    lpPaymentDetails: '1231231231',
    userPaymentDetails: 'BCA 1234567890',
    rail: 'BANK',
    settlementTxHash: opts.settlementTxHash ?? null,
    lockTxHash: opts.lockTxHash ?? null,
    settledAt: null,
  };
  const row = { id: ID, orderId: order ? 'order-1' : null, stellarAccount: OWNER, personId: 'person-1', flow, startedAt: new Date('2026-12-18T00:00:00Z'), kycVerified: true, order };
  const accepted = { customerRef: OWNER, personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row },
    order: { findUnique: async () => order },
    kycVerification: {
      findMany: async () => [accepted],
      findUnique: async () => accepted,
      findFirst: async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted),
    },
    config: { findUnique: async () => null },
  };
  const orderStatusService: any = { refreshOrderStatus: async () => order };
  const people: any = { lookupPerson: async () => (opts.known === false ? null : { id: 'person-1' }) };
  const service = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, orderStatusService, { isConfigured: false } as any);
  const controller = new Sep24Controller(service, people, cfg);
  return { controller, row };
}

const cookieFor = (account: string, forId = ID, name = ID) =>
  `${sessionCookieName(name)}=${encodeURIComponent(mintInteractiveToken(cfg, forId, account))}`;
const reqWith = (cookie?: string) => ({ headers: cookie ? { cookie } : {} }) as any;
const resMock = () => ({ redirect: jest.fn(), cookie: jest.fn(), setHeader: jest.fn() }) as any;

async function visit(flow: 'TOP_UP' | 'WITHDRAW', status: string | null, cookie?: string, opts = {}) {
  const { controller } = build(flow, status, opts);
  const res = resMock();
  const out = await controller.returnToSigning(reqWith(cookie), ID, res);
  return { out, res };
}

describe('the withdrawal more-info route sends a live session back to the page that is waiting on it', () => {
  it.each(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID'])(
    'redirects to the interactive page, with no token in it, when the session is the account of the withdrawal at %s',
    async (status) => {
      const { out, res } = await visit('WITHDRAW', status, cookieFor(OWNER));
      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith(302, '/sep24/interactive/tx-1');
      expect(String(res.redirect.mock.calls[0][1])).not.toMatch(/token/i);
      expect(out).toBeUndefined();
    },
  );

  it('still redirects at MATCHED after the signing window closed, because the page it lands on says so', async () => {
    const { res } = await visit('WITHDRAW', 'MATCHED', cookieFor(OWNER), { payDeadline: 1n });
    expect(res.redirect).toHaveBeenCalledWith(302, '/sep24/interactive/tx-1');
  });

  it.each(['DISPUTED', 'RELEASED', 'REFUNDED', 'EXPIRED', 'CANCELLED'])(
    'serves the public page at %s even with a live session, because nothing is owed from the user',
    async (status) => {
      const { out, res } = await visit('WITHDRAW', status, cookieFor(OWNER));
      expect(res.redirect).not.toHaveBeenCalled();
      expect(out).toContain('lolipay withdrawal');
    },
  );

  it('serves the public page before any order exists', async () => {
    const { out, res } = await visit('WITHDRAW', null, cookieFor(OWNER));
    expect(res.redirect).not.toHaveBeenCalled();
    expect(out).toContain('lolipay withdrawal');
  });

  it.each([
    ['no cookie', undefined],
    ['garbage as the cookie', `${sessionCookieName(ID)}=not-a-token`],
    ['another transaction token under this cookie name', cookieFor(OWNER, 'tx-2')],
    ['an expired session under the right cookie name', `${sessionCookieName(ID)}=${encodeURIComponent(mintInteractiveToken(cfg, ID, OWNER, -60))}`],
    ['a session minted for a stranger account', cookieFor('GSTRANGER')],
  ])('serves the public page, with no control on it, for %s', async (_n, cookie) => {
    const { out, res } = await visit('WITHDRAW', 'FIAT_PAID', cookie);
    expect(res.redirect).not.toHaveBeenCalled();
    expect(out).toContain('lolipay withdrawal');
    for (const control of ['id="go"', 'fund.js', 'release.js', '<form', '<script']) expect(out).not.toContain(control);
  });

  it('serves the public page when the person behind the session has been revoked', async () => {
    const { out, res } = await visit('WITHDRAW', 'FIAT_PAID', cookieFor(OWNER), { known: false });
    expect(res.redirect).not.toHaveBeenCalled();
    expect(out).toContain('lolipay withdrawal');
  });

  it('sets no cookie and no token on the redirect or on the page', async () => {
    const a = await visit('WITHDRAW', 'FIAT_PAID', cookieFor(OWNER));
    const b = await visit('WITHDRAW', 'FIAT_PAID');
    for (const { res } of [a, b]) expect(res.cookie).not.toHaveBeenCalled();
  });

  it.each([
    ['with a live session', cookieFor(OWNER)],
    ['without one', undefined],
  ])('refuses a deposit at MATCHED %s, so the withdrawal URL is not a second public page for deposits', async (_n, cookie) => {
    const { controller } = build('TOP_UP', 'MATCHED');
    const res = resMock();
    await expect(controller.returnToSigning(reqWith(cookie), ID, res)).rejects.toBeInstanceOf(NotFoundException);
    expect(res.redirect).not.toHaveBeenCalled();
  });
});

describe('what keeps the popup alive when this route cannot answer normally', () => {
  const handler = Sep24Controller.prototype.returnToSigning;

  it('carries the interactive error filter, which sets the opener policy itself because a rate limit answers before any decorator runs', () => {
    const filters = Reflect.getMetadata('__exceptionFilters__', handler) as any[];
    expect(filters).toContain(InteractiveErrorFilter);
  });

  it('declares the opener policy that keeps the popup attached to its wallet, on the redirect and on the page', () => {
    const headers = Reflect.getMetadata('__headers__', handler) as Array<{ name: string; value: string }>;
    expect(headers).toContainEqual({ name: 'cross-origin-opener-policy', value: 'unsafe-none' });
  });

  it('is its own handler, so the old more-info path never redirects', () => {
    expect(Sep24Controller.prototype.moreInfo).not.toBe(handler);
    expect(Reflect.getMetadata('path', handler)).toBe('interactive/:id/more-info');
    expect(Reflect.getMetadata('path', Sep24Controller.prototype.moreInfo)).toBe('more-info/:id');
  });
});

describe('the public more-info page reads the settlement hash from the order', () => {
  const HASH = 'b'.repeat(64);

  it.each(['RELEASED', 'REFUNDED'])('shows the order settlement hash at %s', async (status) => {
    const { controller } = build('WITHDRAW', status, { settlementTxHash: HASH });
    const out = await controller.returnToSigning(reqWith(), ID, resMock());
    expect(out).toContain(HASH);
  });

  it.each(['RELEASED', 'REFUNDED'])('shows the settlement hash, and never the lock hash a withdrawal serves as its transaction id, at %s', async (status) => {
    const LOCK = 'c'.repeat(64);
    const { controller } = build('WITHDRAW', status, { settlementTxHash: HASH, lockTxHash: LOCK });
    const out = await controller.returnToSigning(reqWith(), ID, resMock());
    expect(out).toContain(HASH);
    expect(out).not.toContain(LOCK);
  });

  it('shows no settlement line when only the lock is known, rather than the lock under the settlement label', async () => {
    const LOCK = 'c'.repeat(64);
    const { controller } = build('WITHDRAW', 'RELEASED', { settlementTxHash: null, lockTxHash: LOCK });
    const out = await controller.returnToSigning(reqWith(), ID, resMock());
    expect(out).not.toContain(LOCK);
  });

  it('shows no settlement line while the order is still open, whatever the hash field holds', async () => {
    const { controller } = build('WITHDRAW', 'FIAT_PAID', { settlementTxHash: HASH });
    const out = await controller.returnToSigning(reqWith(), ID, resMock());
    expect(out).not.toContain(HASH);
  });
});

describe('the url the anchor serves is the url that returns the person', () => {
  it.each(['CREATED', 'MATCHED', 'FUNDED', 'FIAT_PAID'])(
    'redirects when the more_info_url served at %s is followed with the session cookie, and that url lies inside the cookie path',
    async (status) => {
      const { controller, row } = build('WITHDRAW', status);
      const served = serializeSep24(row as any, { baseUrl: cfg.anchorBaseUrl, usdcIssuer: 'GISSUER' });
      const url = new URL(served.more_info_url);
      const route = `/sep24/${Reflect.getMetadata('path', Sep24Controller.prototype.returnToSigning)}`.replace(':id', ID);
      expect(url.pathname).toBe(route);
      expect(url.pathname.startsWith(sessionCookieOptions(ID).path)).toBe(true);
      const res = resMock();
      await controller.returnToSigning(reqWith(cookieFor(OWNER)), url.pathname.split('/')[3], res);
      expect(res.redirect).toHaveBeenCalledWith(302, '/sep24/interactive/tx-1');
    },
  );
});

describe('the deposit more-info path is untouched', () => {
  it('still serves a deposit its public status page', async () => {
    const { controller } = build('TOP_UP', 'MATCHED');
    const out = await controller.moreInfo(ID, resMock());
    expect(out).toContain('lolipay deposit');
  });
});
