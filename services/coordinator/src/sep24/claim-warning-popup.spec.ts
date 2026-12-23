import { Sep24Service } from './sep24.service';
import { mintInteractiveToken } from './interactive-token';
import { EARLY_CLAIMER_SENTENCES } from './sep24-transaction';

const cfg = {
  anchorBaseUrl: 'https://api.lolipay.app',
  usdcAssetCode: 'USDC',
  usdcAssetIssuer: 'GISSUER',
  networkPassphrase: 'Test SDF Network ; September 2015',
  kycRequireAml: true,
  jwtSecret: ['unit', 'test', 'key', '0123456789'].join('-'),
  jwtIssuer: 'https://lolipay.app',
  jwtAudience: 'lolipay-app',
} as any;

const EARLY_CLAIMER =
  '<p>If you have not sent any rupiah yet, this deposit closes without moving anything of yours as long as you send none now and, if you open it at app.lolipay.app, do not mark it as paid there. <strong>If you have sent the rupiah, do not send it again.</strong></p>';
const AFTER_DEADLINE_SENTENCE =
  '<p>The time to send the rupiah has passed, so do not start a transfer now. If you have not sent any, this deposit closes without moving anything of yours. If you have, do not send it again.</p>';
const BUTTON_WARNING =
  '<p>Tell us, and we will ask the provider to check their account. This does not move any USDC and it does not finish your deposit. <strong>Once you press the button below, neither this window nor app.lolipay.app shows the account to pay again, and that cannot be undone.</strong></p>';

function render(
  userClaimedPaidAt: Date | null,
  timing: { payDeadlineOffset: number; confirmDeadlineOffset: number } = { payDeadlineOffset: 1800, confirmDeadlineOffset: 3600 },
) {
  const now = Math.floor(Date.now() / 1000);
  const order = {
    id: 'order-1',
    status: 'FUNDED',
    personId: 'person-1',
    flow: 'TOP_UP',
    usdcAmount: 111700000n,
    fiatAmount: 200000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 30,
    lpFeeBps: 120,
    payDeadline: BigInt(now + timing.payDeadlineOffset),
    confirmDeadline: BigInt(now + timing.confirmDeadlineOffset),
    ref: 'LP-42',
    lpPaymentLabel: 'BCA',
    lpPaymentDetails: '1231231231',
    rail: 'BANK',
    userClaimedPaidAt,
  };
  const row = { id: 'tx-1', orderId: 'order-1', stellarAccount: 'GUSER', personId: 'person-1', flow: 'TOP_UP', startedAt: new Date('2026-09-25T00:00:00.000Z'), order };
  const accepted = { customerRef: 'GUSER', personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
  const prisma: any = {
    sep24Transaction: { findUnique: async () => row },
    order: { findUnique: async () => order },
    kycVerification: {
      findUnique: async () => accepted,
      findFirst: async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted),
      findMany: async () => [],
    },
  };
  const orderStatusService: any = { refreshOrderStatus: async () => order };
  const people: any = { lookupPerson: async () => ({ id: 'person-1' }) };
  const service = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, people, {} as any, orderStatusService, { isConfigured: false } as any);
  return service.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GUSER'));
}

describe('the popup warns a depositor, before and after they claim, what the claim does to the account', () => {
  it('(a) tells an early claimer to send nothing, before the pay deadline, and does not carry the after-deadline sentence', async () => {
    const html = await render(new Date());
    expect(html).toContain(EARLY_CLAIMER);
    expect(html).not.toContain(AFTER_DEADLINE_SENTENCE);
  });

  it('(a2) tells a depositor who has already sent the money, before the pay deadline, not to send it again', async () => {
    const html = await render(new Date());
    expect(html).toContain(' <strong>If you have sent the rupiah, do not send it again.</strong></p>');
    expect(html).toContain('as long as you send none now and, if you open it at app.lolipay.app, do not mark it as paid there. <strong>If you have sent the rupiah, do not send it again.</strong></p>');
  });

  it('(b) shows the after-deadline do-not-start-a-transfer sentence without the app clause between the pay deadline and the refund instant, where the app no longer offers the control, and keeps the rest of the screen', async () => {
    const html = await render(new Date(), { payDeadlineOffset: -60, confirmDeadlineOffset: 3600 });
    expect(html).toContain('We have asked the provider to check their account');
    expect(html).toContain('The provider has to see the money in their own account before the USDC can be released.');
    expect(html).toContain('<strong>Keep your transfer receipt.</strong>');
    expect(html).toContain(AFTER_DEADLINE_SENTENCE);
    expect(html).not.toContain(EARLY_CLAIMER);
    expect(html).not.toMatch(/do not mark it as paid/i);
  });

  it('(b2) swaps in the after-deadline do-not-start-a-transfer sentence at the very second the pay deadline is reached', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000);
    try {
      const html = await render(new Date(), { payDeadlineOffset: 0, confirmDeadlineOffset: 3600 });
      expect(html).toContain('We have asked the provider to check their account');
      expect(html).toContain(AFTER_DEADLINE_SENTENCE);
      expect(html).not.toContain(EARLY_CLAIMER);
    } finally {
      spy.mockRestore();
    }
  });

  it('(c) leaves both the early-claimer and the after-deadline sentences off the screen shown after the confirmation time has passed', async () => {
    const html = await render(new Date(), { payDeadlineOffset: -7200, confirmDeadlineOffset: -3600 });
    expect(html).toContain('The time to confirm this deposit has passed');
    expect(html).not.toContain(EARLY_CLAIMER_SENTENCES);
    expect(html).not.toMatch(/do not mark it as paid|as long as you send none now/i);
    expect(html).not.toMatch(/do not start a transfer now/i);
    expect(html).not.toContain(AFTER_DEADLINE_SENTENCE);
  });

  it('(d) never carries the earlier wording that named a button the screen does not have', async () => {
    for (const html of [await render(new Date()), await render(null)]) {
      expect(html).not.toContain('If you pressed this before sending any money');
    }
  });

  it('(e) warns above the claim button that pressing it hides the account here and in the app and cannot be undone', async () => {
    const html = await render(null);
    expect(html).toContain('<h2>Already sent it?</h2>');
    expect(html).toContain(BUTTON_WARNING);
    expect(html.indexOf(BUTTON_WARNING)).toBeLessThan(html.indexOf('I have sent the rupiah'));
    expect(html).not.toContain('it only records that you say the transfer is on its way');
  });

  it('(f) leaves the warning off the claim control shown after the pay deadline, where the account is already gone from this window', async () => {
    const html = await render(null, { payDeadlineOffset: -60, confirmDeadlineOffset: 3600 });
    expect(html).toContain('<h2>Did you already send it?</h2>');
    expect(html).not.toContain('the account to pay again');
  });
});
