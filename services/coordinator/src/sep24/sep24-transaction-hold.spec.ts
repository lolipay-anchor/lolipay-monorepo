import { serializeSep24, Sep24Record } from './sep24-transaction';
import { PAYMENT_HIDDEN_PARAGRAPHS } from './sep24.service';

const BASE = {
  baseUrl: 'https://api.lolipay.app',
  usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
};
const HOLD =
  'Do not send rupiah for this deposit now. There is no account to show you at the moment. Look at this deposit again later to see if that has changed. If you already sent the rupiah, do not send it again, and keep your receipt. To see more about this order, sign in with this same wallet at app.lolipay.app.';

const record = (over: Partial<Sep24Record> = {}, orderOver: Record<string, unknown> = {}): Sep24Record => ({
  id: '7a1f0c9e-0000-4000-8000-000000000001',
  stellarAccount: 'GBKBPRR63VBOLS6MCWSC6ZRXVHBHYLEECZ627PH3LWJCRCI3LKWKJSWU',
  startedAt: new Date('2026-08-28T10:00:00.000Z'),
  kycVerified: false,
  flow: 'TOP_UP',
  order: {
    status: 'FUNDED',
    usdcAmount: 25_0000000n,
    fiatAmount: 4_000_000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 50,
    lpFeeBps: 100,
    lockTxHash: null,
    settlementTxHash: null,
    settledAt: null,
    ref: null,
    userClaimedPaidAt: null,
    payDeadline: 4_000_000_000n,
    confirmDeadline: 4_000_003_600n,
    ...orderOver,
  } as any,
  ...over,
});

describe('a funded deposit whose person is not accepted is held back in the wallet answer too', () => {
  it('before the pay deadline it is pending_anchor, carries the neutral message and asks for no action by a time', () => {
    const out = serializeSep24(record(), BASE);
    expect(out.status).toBe('pending_anchor');
    expect(out.message).toBe(HOLD);
    expect(out).not.toHaveProperty('user_action_required_by');
  });

  it('after the pay deadline it stays pending_anchor with the existing text and still no action time', () => {
    const out = serializeSep24(record({}, { payDeadline: 1n, confirmDeadline: 2n }), BASE);
    expect(out.status).toBe('pending_anchor');
    expect(out.message).toMatch(/^The time to send the rupiah has passed\./);
    expect(out).not.toHaveProperty('user_action_required_by');
  });

  it('an accepted person is unchanged', () => {
    const out = serializeSep24(record({ kycVerified: true }), BASE);
    expect(out.status).toBe('pending_user_transfer_start');
    expect(out.message).toMatch(/^Send the rupiah to the provider account/);
    expect(out.user_action_required_by).toBe('2096-10-02T07:06:40.000Z');
  });

  it('a claimed deposit, a withdrawal and a deposit at MATCHED are unchanged', () => {
    const claimed = serializeSep24(record({}, { userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z') }), BASE);
    expect(claimed.status).toBe('pending_anchor');
    expect(claimed.message).toMatch(/^You told this anchor/);
    const withdrawal = serializeSep24(record({ flow: 'WITHDRAW' }), BASE);
    expect(withdrawal.status).toBe('pending_anchor');
    expect(withdrawal.message).not.toBe(HOLD);
    const matched = serializeSep24(record({}, { status: 'MATCHED' }), BASE);
    expect(matched.message ?? '').not.toBe(HOLD);
  });

  it('the hidden-account paragraph is a fixed constant, and the wallet message no longer shares its first sentence with it', () => {
    expect(PAYMENT_HIDDEN_PARAGRAPHS[0]).toBe('Do not send rupiah for this deposit. This page does not show an account to pay.');
    expect(HOLD.startsWith('Do not send rupiah for this deposit now.')).toBe(true);
  });
});
