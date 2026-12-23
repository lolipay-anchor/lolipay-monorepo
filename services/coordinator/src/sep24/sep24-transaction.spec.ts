import { Account, MuxedAccount } from '@stellar/stellar-sdk';
import { serializeSep24, Sep24Record } from './sep24-transaction';
import { sessionCookieOptions } from './interactive-session';

const G = 'GBKBPRR63VBOLS6MCWSC6ZRXVHBHYLEECZ627PH3LWJCRCI3LKWKJSWU';
const MUXED = new MuxedAccount(new Account(G, '0'), '9').accountId();

const BASE = {
  baseUrl: 'https://api.lolipay.app',
  usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
};

const tx = (over: Partial<Sep24Record> = {}): Sep24Record => ({
  id: '7a1f0c9e-0000-4000-8000-000000000001',
  stellarAccount: 'GBKBPRR63VBOLS6MCWSC6ZRXVHBHYLEECZ627PH3LWJCRCI3LKWKJSWU',
  startedAt: new Date('2026-08-28T10:00:00.000Z'),
  kycVerified: false,
  flow: 'TOP_UP',
  order: null,
  ...over,
});

const CLAIMED = new Date('2026-09-25T00:00:00.000Z');

const order = (over: Record<string, unknown> = {}) => ({
  status: 'FUNDED',
  usdcAmount: 25_0000000n,
  fiatAmount: 4_000_000n,
  fiatCurrency: 'IDR',
  platformFeeBps: 50,
  lpFeeBps: 100,
  spreadBps: 0,
  lockTxHash: null,
  settlementTxHash: null,
  settledAt: null,
  ref: null,
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_003_600n,
  ...over,
}) as any;

describe('a SEP-24 transaction as third-party wallet software reads it', () => {
  it('carries what every status requires, whatever the state', () => {
    const out = serializeSep24(tx(), BASE);
    for (const key of ['id', 'kind', 'status', 'more_info_url', 'started_at', 'to']) {
      expect(out).toHaveProperty(key);
    }
    expect(out.kind).toBe('deposit');
  });

  it('says outright that no memo was used on a deposit, because the escrow releases to the base account and a custodian must reconcile by id', () => {
    const out = serializeSep24(tx(), BASE);
    expect(out).toHaveProperty('deposit_memo', null);
    expect(out).toHaveProperty('deposit_memo_type', null);
    const withdrawal = serializeSep24(tx({ flow: 'WITHDRAW' }), BASE);
    expect(withdrawal).not.toHaveProperty('deposit_memo');
    expect(withdrawal).toHaveProperty('withdraw_memo', null);
  });

  it('names the account it will pay, because the schema requires it at every status', () => {
    expect(serializeSep24(tx(), BASE).to).toBe(tx().stellarAccount);
  });

  it('writes started_at ending in Z, because the suite pastes it into a query string unencoded', () => {
    expect(serializeSep24(tx(), BASE).started_at).toBe('2026-08-28T10:00:00.000Z');
  });

  it('points a withdrawal at the page that can return it to signing, and a deposit at the public page', () => {
    const id = '7a1f0c9e-0000-4000-8000-000000000001';
    expect(serializeSep24(tx({ flow: 'WITHDRAW' }), BASE).more_info_url).toBe(
      `https://api.lolipay.app${sessionCookieOptions(id).path}/more-info`,
    );
    expect(serializeSep24(tx({ flow: 'TOP_UP' }), BASE).more_info_url).toBe(`https://api.lolipay.app/sep24/more-info/${id}`);
  });

  it('gives an absolute more_info_url, the one format the suite actually enforces', () => {
    expect(serializeSep24(tx(), BASE).more_info_url).toMatch(
      /^https:\/\/api\.lolipay\.app\/sep24\/more-info\//,
    );
  });

  it('reports kyc_verified so a wallet knows why it is still incomplete', () => {
    expect(serializeSep24(tx(), BASE).kyc_verified).toBe(false);
    expect(serializeSep24(tx({ kycVerified: true }), BASE).kyc_verified).toBe(true);
  });

  it('withholds the amount fields while incomplete, because no quote has produced them', () => {
    const out = serializeSep24(tx(), BASE);
    expect(out.status).toBe('incomplete');
    expect(out).not.toHaveProperty('amount_in');
  });

  it('carries all four amount fields the moment it reports any pending status', () => {
    const out = serializeSep24(tx({ kycVerified: true, order: order() }), BASE);
    expect(out.status).toBe('pending_user_transfer_start');
    expect(out.amount_in).toBe('4000000');
    expect(out.amount_in_asset).toBe('iso4217:IDR');
    expect(out.amount_out_asset).toMatch(/^stellar:USDC:G/);
  });

  it('promises only what the escrow will actually pay, after the fees it takes on chain', () => {
    const out = serializeSep24(tx({ order: order() }), BASE);
    expect(out.amount_out).toBe('24.6250000');
    expect(out.amount_out).not.toBe('25.0000000');
  });

  it.each([
    ['a bare subject', G, G],
    ['a memo-bearing subject', `${G}:2`, G],
    ['a muxed subject', MUXED, G],
  ])('reports the account a withdrawal is really funded from, for %s', (_n, stellarAccount, expected) => {
    const json = serializeSep24(tx({ flow: 'WITHDRAW', stellarAccount }), BASE);
    expect(json.from).toBe(expected);
  });

  it('leaves a withdrawal to empty, which SEP-24 asks to carry the external account and this anchor does not fill', () => {
    const json = serializeSep24(tx({ flow: 'WITHDRAW' }), BASE);
    expect(json.to).toBeNull();
    expect(json.withdraw_anchor_account).toBeNull();
  });

  it.each([
    ['a bare subject', G, G],
    ['a memo-bearing subject', `${G}:2`, G],
    ['a muxed subject', MUXED, G],
  ])('reports the account a deposit is really credited to, for %s', (_n, stellarAccount, expected) => {
    const json = serializeSep24(tx({ flow: 'TOP_UP', stellarAccount }), BASE);
    expect(json.to).toBe(expected);
  });

  it('never publishes a value no wallet could parse as an address', () => {
    for (const flow of ['TOP_UP', 'WITHDRAW'] as const) {
      for (const stellarAccount of [G, `${G}:2`, MUXED]) {
        const json = serializeSep24(tx({ flow, stellarAccount }), BASE);
        for (const value of [json.to, json.from]) {
          if (value !== null && value !== undefined) expect(value).toMatch(/^G[A-Z2-7]{55}$/);
        }
      }
    }
  });

  it('quotes the fee in the asset it is taken from, which is USDC and never rupiah', () => {
    const out = serializeSep24(tx({ order: order() }), BASE);
    expect(out.fee_details).toEqual({
      total: '0.3750000',
      asset: `stellar:USDC:${BASE.usdcIssuer}`,
    });
    expect(out).not.toHaveProperty('amount_fee');
  });

  it('adds up: what the user is promised plus the fee is the whole escrowed amount', () => {
    const out = serializeSep24(tx({ order: order() }), BASE);
    const asUnits = (v: string) => BigInt(v.replace('.', ''));
    expect(asUnits(out.amount_out!) + asUnits(out.fee_details!.total)).toBe(250000000n);
  });

  describe('a withdrawal record states the money that actually moves', () => {
    const withdrawal = (over: Record<string, unknown> = {}) =>
      order({ usdcAmount: 10_0000000n, fiatAmount: 176_315n, platformFeeBps: 30, lpFeeBps: 120, ...over });

    it('amount_in is the gross USDC the escrow locks, never the net the LP receives', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: withdrawal() }), BASE);
      expect(out.amount_in).toBe('10.0000000');
      expect(out.amount_in_asset).toBe(`stellar:USDC:${BASE.usdcIssuer}`);
    });

    it('amount_out is the order\'s rupiah amount, passed through unchanged', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: withdrawal() }), BASE);
      expect(out.amount_out).toBe('176315');
      expect(out.amount_out_asset).toBe('iso4217:IDR');
    });

    it.each([
      [30, 120],
      [60, 90],
      [0, 0],
      [500, 500],
    ])('declares a zero fee whatever the split (%i/%i bps), because nothing is deducted from what the user sends', (platformFeeBps, lpFeeBps) => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: withdrawal({ platformFeeBps, lpFeeBps }) }), BASE);
      expect(out.fee_details).toEqual({ total: '0.0000000', asset: `stellar:USDC:${BASE.usdcIssuer}` });
      expect(out.amount_in).toBe('10.0000000');
    });

    it('leaves the deposit record exactly as it was: net out, fee from the bps', () => {
      const out = serializeSep24(tx({ flow: 'TOP_UP', order: withdrawal() }), BASE);
      expect(out.amount_in).toBe('176315');
      expect(out.amount_out).toBe('9.8500000');
      expect(out.fee_details!.total).toBe('0.1500000');
    });
  });

  describe('user_action_required_by is published only where the escrow really does expire the user, which is the signing window alone', () => {
    const deadlines = { payDeadline: 4_000_000_000n, confirmDeadline: 4_000_003_600n };

    it('at MATCHED on a withdrawal it is the pay deadline less the ten minutes create_trade refuses inside, the last moment a signature is accepted', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'MATCHED', ...deadlines }) }), BASE);
      expect(out.status).toBe('pending_user');
      expect(out.user_action_required_by).toBe('2096-10-02T06:55:40.000Z');
    });

    it('at FIAT_PAID on a withdrawal it is absent, because confirm_and_release has no deadline and the refund is already closed, so a countdown would be a lie the provider could size', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'FIAT_PAID', ...deadlines }) }), BASE);
      expect(out.status).toBe('pending_user');
      expect(out).not.toHaveProperty('user_action_required_by');
    });

    it('at AWAITING_ONCHAIN on a withdrawal it is the same signing instant, because the popup still offers the signature there', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'AWAITING_ONCHAIN', ...deadlines }) }), BASE);
      expect(out.status).toBe('pending_user');
      expect(out.user_action_required_by).toBe('2096-10-02T06:55:40.000Z');
    });

    it.each(['CREATED', 'FUNDED', 'DISPUTED', 'RELEASED'])('is absent on a withdrawal at %s, where the user is not the one waited on', (status) => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status, ...deadlines }) }), BASE);
      expect(out).not.toHaveProperty('user_action_required_by');
    });

    it('is still published once the instant has passed, because the spec ties it to the status and the order has not moved yet, and the message then says the window closed', () => {
      const past = { payDeadline: 1_000_000_000n, confirmDeadline: 1_000_003_600n };
      const wd = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'MATCHED', ...past }) }), BASE);
      expect(wd.user_action_required_by).toBe('2001-09-09T01:35:40.000Z');
      expect(wd.message).toMatch(/signing window .* closed/i);
      expect(wd.message).not.toMatch(/finish in the withdrawal window/i);
      const dep = serializeSep24(tx({ kycVerified: true, flow: 'TOP_UP', order: order({ status: 'FUNDED', ...past }) }), BASE);
      expect(dep.user_action_required_by).toBe('2001-09-09T01:46:40.000Z');
      expect(dep.message).toMatch(/can now return the escrow to them/i);
      expect(dep.message).not.toMatch(/^send the rupiah/i);
    });

    it('at the refund instant itself, to the millisecond after the second boundary, still says a sent transfer can be confirmed, because the contract compares whole seconds and refuses refund at ts <= opens_at', () => {
      const refundAt = 1_000_003_600;
      jest.useFakeTimers().setSystemTime(refundAt * 1000 + 500);
      try {
        const dep = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', payDeadline: 1_000_000_000n, confirmDeadline: BigInt(refundAt) }) }), BASE);
        expect(dep.message).toMatch(/can still be confirmed/i);
        expect(dep.message).not.toMatch(/can now return/i);
      } finally {
        jest.useRealTimers();
      }
    });

    it('names the confirm-by instant in Jakarta local time, not a raw UTC string, because this message is read by a person', () => {
      const refundAt = 1_000_003_600;
      jest.useFakeTimers().setSystemTime(refundAt * 1000 - 500);
      try {
        const dep = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', payDeadline: 1_000_000_000n, confirmDeadline: BigInt(refundAt) }) }), BASE);
        expect(dep.message).toContain('9 September 2001 at 09:46 WIB');
        expect(dep.message).not.toContain('2001-09-09T02:46:40.000Z');
      } finally {
        jest.useRealTimers();
      }
    });

    it('between the send-by instant and the refund instant a deposit is told not to start a transfer, but that one already sent can still be confirmed, because the attestor has an hour of grace', () => {
      const now = Math.floor(Date.now() / 1000);
      const dep = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', payDeadline: BigInt(now - 600), confirmDeadline: BigInt(now + 1200) }) }), BASE);
      expect(dep.message).toMatch(/time to send the rupiah has passed/i);
      expect(dep.message).toMatch(/can still be confirmed/i);
      expect(dep.message).not.toMatch(/can now return/i);
    });

    it('on a deposit at FUNDED it is the pay deadline, the user\'s send-by, the same instant the instructions page prints and monitoring calls overdue', () => {
      const out = serializeSep24(tx({ kycVerified: true, flow: 'TOP_UP', order: order({ status: 'FUNDED', ...deadlines }) }), BASE);
      expect(out.status).toBe('pending_user_transfer_start');
      expect(out.user_action_required_by).toBe('2096-10-02T07:06:40.000Z');
    });

    it.each(['CREATED', 'MATCHED', 'FIAT_PAID', 'RELEASED'])('is absent on a deposit at %s', (status) => {
      const out = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status, ...deadlines }) }), BASE);
      expect(out).not.toHaveProperty('user_action_required_by');
    });

    it('is absent once the depositor has claimed they paid, ADR 0059, and the claim is told apart from ordinary pending_anchor by message alone', () => {
      const out = serializeSep24(
        tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z'), ...deadlines }) }),
        BASE,
      );
      expect(out.status).toBe('pending_anchor');
      expect(out).not.toHaveProperty('user_action_required_by');
      expect(out.message).toMatch(/told this anchor you sent the rupiah/);
    });
  });

  describe('message names the action a wallet is waiting on the user for, which the spec asks for wherever a deadline is published', () => {
    it('tells a withdrawing user at MATCHED to finish in the withdrawal window before the cutoff, and promises nothing about a page that may be closed', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'MATCHED' }) }), BASE);
      expect(out.message).toMatch(
        /^If you have not locked your USDC yet, finish in the withdrawal window before \d+ \w+ \d{4} at \d\d:\d\d WIB\. If it is not locked in time, nothing leaves your wallet and this withdrawal expires\.$/,
      );
    });

    it('tells a withdrawing user at FIAT_PAID to check the bank account before confirming, and never mentions a deadline', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'FIAT_PAID' }) }), BASE);
      expect(out.message).toBe(
        'The provider says the rupiah was sent. Check your bank account first. If the money is there, release the USDC in the withdrawal window. If it is not there, do not release it. Your USDC stays in escrow until you release it or a dispute is decided.',
      );
    });

    it('tells a depositing user at FUNDED to send the rupiah to the account on the deposit page they opened, because more_info_url cannot show that account', () => {
      const out = serializeSep24(tx({ kycVerified: true, flow: 'TOP_UP', order: order({ status: 'FUNDED' }) }), BASE);
      expect(out.message).toMatch(/send the rupiah/i);
      expect(out.message).toMatch(/deposit page you opened from your wallet/i);
    });

    it('tells a depositor who has claimed while the time to send is still ahead not to send a second time, and what the instant it names would mean, and tells one who has not sent yet that the deposit closes without moving anything as long as they send none and do not mark it paid at the app, without the popup-only do-not-send-again line, ADR 0059', () => {
      const out = serializeSep24(
        tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', userClaimedPaidAt: CLAIMED }) }),
        BASE,
      );
      expect(out.message).toBe(
        'You told this anchor you sent the rupiah, and the provider has been asked to check their account. Do not send it a second time. Keep your transfer receipt. If it is not confirmed by 2 October 2096 at 15:06 WIB, the escrow can be returned to the provider and this deposit closes. If you have not sent any rupiah yet, this deposit closes without moving anything of yours as long as you send none now and, if you open it at app.lolipay.app, do not mark it as paid there.',
      );
      expect(out.message).not.toContain('If you have sent it, do not send it again.');
      expect(out.message).not.toContain('If you have sent the rupiah, do not send it again.');
      expect(out.message).not.toMatch(/^send the rupiah/i);
      expect(out.message).not.toMatch(/nothing further is needed from you/i);
    });

    it('tells a depositor who has claimed after the time to send has passed not to start a transfer now, while still naming the instant one already sent can be confirmed by', () => {
      const refundAt = 1_000_003_600;
      jest.useFakeTimers().setSystemTime(refundAt * 1000 - 500);
      try {
        const out = serializeSep24(
          tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', userClaimedPaidAt: CLAIMED, payDeadline: 1_000_000_000n, confirmDeadline: BigInt(refundAt) }) }),
          BASE,
        );
        expect(out.message).toBe(
          'You told this anchor you sent the rupiah, and the provider has been asked to check their account. The time to send it has passed — do not start a transfer now. Keep your transfer receipt. One already sent can still be confirmed until 9 September 2001 at 09:46 WIB; after that anyone, including the provider, can return the escrow to them.',
        );
        expect(out.message).not.toMatch(/do not mark it as paid|send nothing now/i);
      } finally {
        jest.useRealTimers();
      }
    });

    it('leaves the early-claimer sentences off the claimed message at the very millisecond the pay deadline is reached', () => {
      const payAt = 1_000_000_000;
      jest.useFakeTimers().setSystemTime(payAt * 1000);
      try {
        const out = serializeSep24(
          tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', userClaimedPaidAt: CLAIMED, payDeadline: BigInt(payAt), confirmDeadline: BigInt(payAt + 3600) }) }),
          BASE,
        );
        expect(out.message).toContain('The time to send it has passed');
        expect(out.message).not.toMatch(/do not mark it as paid|send nothing now/i);
      } finally {
        jest.useRealTimers();
      }
    });

    it('tells a depositor who has claimed after the refund instant that the route is open to anyone, and names no instant at all, because every instant it could name is in the past', () => {
      const refundAt = 1_000_003_600;
      jest.useFakeTimers().setSystemTime(refundAt * 1000 + 1500);
      try {
        const out = serializeSep24(
          tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', userClaimedPaidAt: CLAIMED, payDeadline: 1_000_000_000n, confirmDeadline: BigInt(refundAt) }) }),
          BASE,
        );
        expect(out.message).toBe(
          'You told this anchor you sent the rupiah. The time to confirm it has passed, and anyone, including the provider, can now return the escrow to them. Do not send any more money for this deposit. Keep your transfer receipt.',
        );
        expect(out.message).not.toContain('WIB');
        expect(out.message).not.toMatch(/do not mark it as paid/i);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['TOP_UP', 'MATCHED'],
      ['TOP_UP', 'FIAT_PAID'],
      ['TOP_UP', 'RELEASED'],
      ['WITHDRAW', 'CREATED'],
      ['WITHDRAW', 'FUNDED'],
      ['WITHDRAW', 'RELEASED'],
      ['WITHDRAW', 'REFUNDED'],
    ])('says nothing on a %s at %s, where the user is not the one waited on', (flow, status) => {
      const out = serializeSep24(tx({ flow: flow as any, order: order({ status }) }), BASE);
      expect(out).not.toHaveProperty('message');
    });

    it('does not let a depositor who said they paid reach a refunded deposit in silence, and says the escrow sent them no USDC rather than that they were repaid', () => {
      const out = serializeSep24(
        tx({ flow: 'TOP_UP', order: order({ status: 'REFUNDED', userClaimedPaidAt: CLAIMED, settledAt: new Date('2026-09-26T00:00:00.000Z') }) }),
        BASE,
      );
      expect(out.status).toBe('refunded');
      expect(out.message).toBe(
        'This deposit closed without completing, and the escrow sent no USDC to you. If you sent no rupiah, there is nothing to do. If you did send the rupiah, keep your transfer receipt: sign in with this same wallet at app.lolipay.app, where the order shows whether a dispute can still be opened and until when.',
      );
      expect(out.message).not.toMatch(/refunded to you|your money back|fully refunded/i);
    });

    it('reaches a refunded deposit that was never claimed too, because the sentence asks whether they sent the rupiah instead of assuming a button was pressed, and it still asks nothing of them', () => {
      const out = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'REFUNDED', settledAt: new Date('2026-09-26T00:00:00.000Z') }) }), BASE);
      expect(out.status).toBe('refunded');
      expect(out.message).toBe(
        'This deposit closed without completing, and the escrow sent no USDC to you. If you sent no rupiah, there is nothing to do. If you did send the rupiah, keep your transfer receipt: sign in with this same wallet at app.lolipay.app, where the order shows whether a dispute can still be opened and until when.',
      );
      expect(out).not.toHaveProperty('user_action_required_by');
    });

    it.each(['CANCELLED', 'EXPIRED'])('tells a depositor on a %s deposit not to send rupiah, and a withdrawing user to check the wallet', (status) => {
      const out = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status }) }), BASE);
      expect(out.message).toBe(
        'This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app. A deposit can open again in rare cases. Open its page again to check, and send rupiah only if it then shows you an account to pay.',
      );
      expect(out).not.toHaveProperty('user_action_required_by');
      expect(serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status }) }), BASE).message).toBe(
        "This withdrawal was closed before lolipay saw your USDC locked. If you signed the lock, wait five minutes, then open this withdrawal's page again and check your wallet before you start a new withdrawal. If the lock still reaches the network, the withdrawal opens again.",
      );
    });

    it('says nothing before an order exists, where the popup itself is the message', () => {
      expect(serializeSep24(tx({ flow: 'WITHDRAW' }), BASE)).not.toHaveProperty('message');
    });
  });

  describe('stellar_transaction_id names the transfer that started a withdrawal and the transfer that settled a deposit', () => {
    const LOCK = 'a'.repeat(64);
    const SETTLE = 'b'.repeat(64);
    const settled = new Date('2026-12-19T00:00:00.000Z');

    it('is the lock hash on a finished withdrawal, never the settlement hash', () => {
      const out = serializeSep24(
        tx({ flow: 'WITHDRAW', order: order({ status: 'RELEASED', lockTxHash: LOCK, settlementTxHash: SETTLE, settledAt: settled }) }),
        BASE,
      );
      expect(out.status).toBe('completed');
      expect(out.stellar_transaction_id).toBe(LOCK);
    });

    it('is the lock hash on a refunded withdrawal too', () => {
      const out = serializeSep24(
        tx({ flow: 'WITHDRAW', order: order({ status: 'REFUNDED', lockTxHash: LOCK, settlementTxHash: SETTLE, settledAt: settled }) }),
        BASE,
      );
      expect(out.stellar_transaction_id).toBe(LOCK);
    });

    it('is the lock hash as soon as a withdrawal has one, before it settles', () => {
      const out = serializeSep24(tx({ flow: 'WITHDRAW', order: order({ status: 'FUNDED', lockTxHash: LOCK }) }), BASE);
      expect(out.stellar_transaction_id).toBe(LOCK);
    });

    it.each(['DISPUTED', 'EXPIRED', 'CANCELLED'] as const)('is still the lock hash on a withdrawal at %s, whatever was settled before', (status) => {
      const out = serializeSep24(
        tx({ flow: 'WITHDRAW', order: order({ status, lockTxHash: LOCK, settlementTxHash: SETTLE, settledAt: settled }) }),
        BASE,
      );
      expect(out.stellar_transaction_id).toBe(LOCK);
      expect(out).not.toHaveProperty('completed_at');
    });

    it('is null for a withdrawal recorded before the lock hash was kept, never its settlement hash', () => {
      const out = serializeSep24(
        tx({ flow: 'WITHDRAW', order: order({ status: 'RELEASED', lockTxHash: null, settlementTxHash: SETTLE, settledAt: settled }) }),
        BASE,
      );
      expect(out.stellar_transaction_id).toBeNull();
    });

    it('stays the settlement hash on a deposit, and is absent from an unfinished one', () => {
      const done = serializeSep24(
        tx({ flow: 'TOP_UP', order: order({ status: 'RELEASED', lockTxHash: LOCK, settlementTxHash: SETTLE, settledAt: settled }) }),
        BASE,
      );
      expect(done.stellar_transaction_id).toBe(SETTLE);
      const open = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'FUNDED', lockTxHash: LOCK }) }), BASE);
      expect(open).not.toHaveProperty('stellar_transaction_id');
    });
  });

  describe('a refunded withdrawal names the transaction that returned the USDC to the person', () => {
    const LOCK = 'a'.repeat(64);
    const RETURN = 'c'.repeat(64);
    const SETTLED = new Date('2026-12-19T00:00:00.000Z');
    const refundedWithdrawal = (over: Record<string, unknown> = {}) =>
      serializeSep24(
        tx({ flow: 'WITHDRAW', order: order({ status: 'REFUNDED', lockTxHash: LOCK, settlementTxHash: RETURN, settledAt: SETTLED, ...over }) }),
        BASE,
      );
    const units = (s: string) => BigInt(s.replace('.', ''));

    it('carries the return transaction in refunds.payments, for the whole amount locked and no fee', () => {
      const out = refundedWithdrawal();
      expect(out.status).toBe('refunded');
      expect(out.refunds).toEqual({
        amount_refunded: '25.0000000',
        amount_fee: '0.0000000',
        payments: [{ id: RETURN, id_type: 'stellar', amount: '25.0000000', fee: '0.0000000' }],
      });
    });

    it('adds up by the formulas of the spec', () => {
      const out = refundedWithdrawal();
      const r = out.refunds!;
      expect(r.amount_refunded).toBe(out.amount_in);
      expect(r.payments.reduce((n, p) => n + units(p.amount), 0n)).toBe(units(r.amount_refunded));
      expect(r.payments.reduce((n, p) => n + units(p.fee), 0n)).toBe(units(r.amount_fee));
      expect(units(out.amount_in!) - units(out.fee_details!.total) - units(r.amount_refunded) - units(r.amount_fee)).toBe(0n);
      expect(out.amount_out).toBe('0');
    });

    it('still names the lock as stellar_transaction_id, and the return only inside refunds', () => {
      const out = refundedWithdrawal();
      expect(out.stellar_transaction_id).toBe(LOCK);
      expect(out.completed_at).toBe(SETTLED.toISOString());
    });

    it('names no refund and leaves the amount as it was while the return transaction is not recorded', () => {
      const out = refundedWithdrawal({ settlementTxHash: null });
      expect(out).not.toHaveProperty('refunds');
      expect(out.amount_out).toBe('4000000');
    });

    it('is withdrawal-only: a refunded deposit carries no refunds, because the escrow returns to the provider and not to the person', () => {
      const out = serializeSep24(tx({ flow: 'TOP_UP', order: order({ status: 'REFUNDED', settlementTxHash: RETURN, settledAt: SETTLED }) }), BASE);
      expect(out.status).toBe('refunded');
      expect(out).not.toHaveProperty('refunds');
    });
  });

  describe('a refunded deposit was not completed by any transfer', () => {
    it('keeps the key and serves null, never the hash that returned the escrow to the provider', () => {
      const out = serializeSep24(
        tx({ flow: 'TOP_UP', order: order({ status: 'REFUNDED', lockTxHash: 'a'.repeat(64), settlementTxHash: 'c'.repeat(64), settledAt: new Date('2026-12-19T00:00:00.000Z') }) }),
        BASE,
      );
      expect(out).toHaveProperty('stellar_transaction_id', null);
      expect(out.completed_at).toBe('2026-12-19T00:00:00.000Z');
    });
  });

  it('adds the settlement hash and completion time only once released', () => {
    const done = serializeSep24(
      tx({ order: order({ status: 'RELEASED', settlementTxHash: 'abc123', settledAt: new Date('2026-08-28T11:00:00.000Z') }) }),
      BASE,
    );
    expect(done.status).toBe('completed');
    expect(done.stellar_transaction_id).toBe('abc123');
    expect(done.completed_at).toBe('2026-08-28T11:00:00.000Z');
  });

  it('publishes the external reference it also lets a wallet search by', () => {
    const out = serializeSep24(tx({ order: order({ ref: 'LP-2026-0042' }) }), BASE);
    expect(out.external_transaction_id).toBe('LP-2026-0042');
  });

  it('omits the external reference rather than sending null when there is none', () => {
    const out = serializeSep24(tx({ order: order({ ref: null }) }), BASE);
    expect(out).not.toHaveProperty('external_transaction_id');
  });

  it('dates a refund too, because the spec asks for the time it reached refunded as well', () => {
    const out = serializeSep24(
      tx({ order: order({ status: 'REFUNDED', settledAt: new Date('2026-08-28T12:00:00.000Z') }) }),
      BASE,
    );
    expect(out.status).toBe('refunded');
    expect(out.completed_at).toBe('2026-08-28T12:00:00.000Z');
  });

  it('never ships the counterparty, the wallets or the dispute note to a third-party wallet', () => {
    const out = serializeSep24(
      tx({ order: order({ lpWallet: 'GLP', userPaymentDetails: 'bank 123', disputeNote: 'he lied' }) }),
      BASE,
    );
    const flat = JSON.stringify(out);
    expect(flat).not.toMatch(/GLP|bank 123|he lied|lpWallet|disputeNote/);
  });

  it('names the issuer its configuration names, so testnet and mainnet cannot be confused', () => {
    const out = serializeSep24(tx({ order: order() }), { ...BASE, usdcIssuer: 'GMAINNETISSUER' });
    expect(out.amount_out_asset).toBe('stellar:USDC:GMAINNETISSUER');
  });

  it('carries the settlement keys at completed even when the chain hash never arrived, because the acceptance suite requires them present', () => {
    const done = serializeSep24(
      tx({ order: order({ status: 'RELEASED', settlementTxHash: null, settledAt: null }) }),
      BASE,
    );

    expect(done.status).toBe('completed');
    expect(Object.keys(done)).toContain('stellar_transaction_id');
    expect(Object.keys(done)).toContain('completed_at');
    expect(done.stellar_transaction_id).toBeNull();
    expect(done.completed_at).toBeNull();
  });
});
