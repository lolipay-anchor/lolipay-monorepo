import 'reflect-metadata';
import { providerPageOrNull } from './provider-page';
import { Sep12Service } from './sep12.service';
import { Sep24Service } from '../sep24/sep24.service';
import { mintInteractiveToken } from '../sep24/interactive-token';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';

const REF = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const BAD = [
  'https://verify.didit.me@evil.example/x',
  'https://user:pw@verify.didit.me/x',
  'https://user@verify.didit.me/x',
  'https://:pw@verify.didit.me/x',
  'https://verify.didit.me.evil.example/x',
  'https://evil.example/verify.didit.me',
  'https://sub.verify.didit.me/x',
  'https://verify.didit.me:8443/x',
  'https://example.com/s/1',
  'http://verify.didit.me/x',
  'not a url',
  '',
];

describe('providerPageOrNull', () => {
  it.each(BAD)('refuses %p', (url) => {
    expect(providerPageOrNull(url)).toBeNull();
  });
  it('refuses null and undefined', () => {
    expect(providerPageOrNull(null)).toBeNull();
    expect(providerPageOrNull(undefined)).toBeNull();
  });
  it('accepts the Didit host over https with a path and a query', () => {
    expect(providerPageOrNull('https://verify.didit.me/u/abc?x=1')).toBe('https://verify.didit.me/u/abc?x=1');
  });
});

describe('providerPageOrNull returns the parsed address, never the raw text', () => {
  it.each(['https://verify.didit.me/x; https://evil.example/y', 'https://verify.didit.me/x\nhttps://evil.example/y', 'https://verify.didit.me/a"b'])('for %j', (raw) => {
    const out = providerPageOrNull(raw);
    expect(out).not.toBeNull();
    expect(out).toBe(new URL(raw).href);
    expect(out).not.toMatch(/[\s"]/);
  });
});

describe('a stored link on another host is shown on neither surface', () => {
  const row = (verificationUrl: string) => ({
    customerRef: REF,
    personId: 'person-1',
    status: 'PROCESSING',
    providerRef: 'p1',
    updatedAt: new Date(),
    deliveredAt: null,
    verifiedAt: null,
    screenedAt: null,
    verificationUrl,
  });

  const sep12 = (r: any) => {
    const prisma: any = { kycVerification: { findUnique: jest.fn(async () => r), findFirst: jest.fn(async () => null) } };
    const people = { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any;
    const cfg = { diditEnvironment: 'sandbox', kycRequireAml: true } as any;
    return new Sep12Service(prisma, people, {} as any, cfg, new DiditRefusalsService());
  };

  const sep24 = (r: any) => {
    const prisma = {
      sep24Transaction: {
        findUnique: jest.fn(async () => ({ id: 'tx-1', stellarAccount: 'GABC', personId: 'person-1', orderId: null, startedAt: new Date(), flow: 'TOP_UP', order: null })),
      },
      kycVerification: { findUnique: jest.fn(async () => r), findFirst: jest.fn(async () => null) },
    } as any;
    const cfg = {
      anchorBaseUrl: 'https://api.lolipay.app',
      usdcAssetCode: 'USDC',
      usdcAssetIssuer: 'GISSUER',
      jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
      jwtIssuer: 'https://lolipay.app',
      jwtAudience: 'lolipay-app',
      kycRequireAml: false,
    } as any;
    const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, { lookupPerson: jest.fn(async () => ({ id: 'person-1' })) } as any, {} as any, {} as any, { isConfigured: false } as any);
    return { svc, cfg };
  };

  it.each(BAD.filter((u) => u.startsWith('https://')))('SEP-12 message omits %p', async (url) => {
    const res: any = await sep12(row(url)).get(REF);
    expect(JSON.stringify(res)).not.toContain(url);
  });

  it.each(BAD.filter((u) => u.startsWith('https://')))('SEP-24 page omits %p', async (url) => {
    const { svc, cfg } = sep24(row(url));
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).not.toContain('Open Didit verification');
    expect(html).not.toContain('evil.example');
  });

  it('both surfaces still show the real Didit link', async () => {
    const url = 'https://verify.didit.me/u/abc';
    const res: any = await sep12(row(url)).get(REF);
    expect(res.message).toContain(url);
    const { svc, cfg } = sep24(row(url));
    const html = await svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GABC'));
    expect(html).toContain('Open Didit verification');
    expect(html).toContain(url);
  });
});
