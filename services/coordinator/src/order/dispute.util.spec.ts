import { canDispute, evidenceUploadKey, isOwnEvidencePath, isUnsignedFiling, canSeeFiling, postSettleDeadlineMs, postSettleDisputeDeadline, refundOpensAt } from './dispute.util';
import { MAX_DISPUTE_WINDOW_SECS } from '../config/contract-limits';

const CONFIG = { postSettleDisputeWindowSecs: MAX_DISPUTE_WINDOW_SECS };

describe('canDispute', () => {
  it('FIAT_PAID is always disputable, regardless of settledAt', () => {
    expect(canDispute({ status: 'FIAT_PAID', settledAt: null })).toBe(true);
    expect(canDispute({ status: 'FIAT_PAID', settledAt: new Date(0) })).toBe(true);
  });

  it.each(['RELEASED', 'REFUNDED'])(
    '%s within the post-settle window is disputable',
    (status) => {
      const settledAt = new Date(Date.now() - 60_000);
      expect(canDispute({ status, settledAt })).toBe(true);
    },
  );

  it.each(['RELEASED', 'REFUNDED'])(
    '%s PAST the post-settle window is NOT disputable',
    (status) => {
      const settledAt = new Date(Date.now() - (CONFIG.postSettleDisputeWindowSecs + 60) * 1000);
      expect(canDispute({ status, settledAt })).toBe(false);
    },
  );

  it('boundary: exactly at the window edge is still disputable (inclusive)', () => {
    const now = new Date('2026-08-22T12:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    try {
      const settledAt = new Date(now.getTime() - CONFIG.postSettleDisputeWindowSecs * 1000);
      expect(canDispute({ status: 'RELEASED', settledAt })).toBe(true);

      const oneMsPast = new Date(settledAt.getTime() - 1);
      expect(canDispute({ status: 'RELEASED', settledAt: oneMsPast })).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('boundary: one second past the window edge is NOT disputable', () => {
    const settledAt = new Date(Date.now() - (CONFIG.postSettleDisputeWindowSecs * 1000 + 1000));
    expect(canDispute({ status: 'RELEASED', settledAt })).toBe(false);
  });

  it('RELEASED/REFUNDED with settledAt not yet stamped by the indexer → not disputable (fail closed, not a crash)', () => {
    expect(canDispute({ status: 'RELEASED', settledAt: null })).toBe(false);
    expect(canDispute({ status: 'REFUNDED', settledAt: null })).toBe(false);
  });

  it.each(['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED'])(
    '%s is never disputable',
    (status) => {
      expect(canDispute({ status, settledAt: null })).toBe(false);
      expect(canDispute({ status, settledAt: new Date() })).toBe(false);
    },
  );
});

describe('the window a trade settled under is the window it is judged by', () => {
  const settledAt = new Date(Date.now() - 7200 * 1000);
  const latched = BigInt(Math.floor(settledAt.getTime() / 1000) + 3600);

  it('refuses a dispute past the latched deadline even though the longest window the contract allows has not passed', () => {
    expect(canDispute({ status: 'RELEASED', settledAt, postSettleDeadline: latched })).toBe(
      false,
    );
    expect(canDispute({ status: 'RELEASED', settledAt })).toBe(true);
  });

  it('quotes the latched deadline rather than recomputing it', () => {
    const open = BigInt(Math.floor(Date.now() / 1000) + 1800);
    expect(
      postSettleDisputeDeadline(
        { status: 'RELEASED', settledAt, postSettleDeadline: open },
      ),
    ).toBe(new Date(Number(open) * 1000).toISOString());
  });

  it('falls back to the longest window the contract allows only when the chain never told us', () => {
    const recent = new Date(Date.now() - 60 * 1000);
    expect(
      postSettleDisputeDeadline(
        { status: 'RELEASED', settledAt: recent },
      ),
    ).toBe(new Date(recent.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000).toISOString());
  });
});

describe('refundOpensAt matches the escrow', () => {
  it('waits for the confirm deadline on a withdrawal', () => {
    expect(
      refundOpensAt({ flow: 'WITHDRAW', payDeadline: 1000n, confirmDeadline: 2000n }),
    ).toBe(2000n);
  });

  it('takes the earlier of the grace and the confirm deadline on a deposit', () => {
    expect(refundOpensAt({ flow: 'TOP_UP', payDeadline: 1000n, confirmDeadline: 9000n })).toBe(4600n);
    expect(refundOpensAt({ flow: 'TOP_UP', payDeadline: 1000n, confirmDeadline: 2000n })).toBe(2000n);
  });

  it('never opens before the party who must pay has run out of time', () => {
    for (const flow of ['TOP_UP', 'WITHDRAW']) {
      for (const confirm of [1001n, 2000n, 4600n, 90_000n]) {
        expect(refundOpensAt({ flow, payDeadline: 1000n, confirmDeadline: confirm })).toBeGreaterThan(
          1000n,
        );
      }
    }
  });
});

describe('a latched zero is the pre-settlement sentinel, not a closed window', () => {
  it('falls back to the longest window the contract allows when the chain reports zero', () => {
    const settledAt = new Date(Date.now() - 60_000);
    expect(
      postSettleDeadlineMs({ settledAt, postSettleDeadline: 0n }),
    ).toBe(settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000);
  });

  it('still allows a dispute rather than reporting the window already shut', () => {
    const settledAt = new Date(Date.now() - 60_000);
    expect(
      canDispute({ status: 'RELEASED', settledAt, postSettleDeadline: 0n }),
    ).toBe(true);
  });
});

describe('an unsigned filing does not close the post-settlement window', () => {
  const settled = new Date(Date.now() - 60_000);

  it('still reports the window once someone has filed, because an unsigned filing can be replaced', () => {
    expect(
      postSettleDisputeDeadline(
        { status: 'RELEASED', settledAt: settled, ...({ disputeBy: 'lp', disputeReason: 'WRONG_AMOUNT' } as object) }
      ),
    ).not.toBeNull();
  });

  it('still reports the window when the filing carries no reason', () => {
    expect(
      postSettleDisputeDeadline(
        { status: 'RELEASED', settledAt: settled, ...({ disputeBy: 'lp', disputeReason: null } as object) }
      ),
    ).not.toBeNull();
  });

  it('still reports the window while nobody has filed', () => {
    expect(
      postSettleDisputeDeadline(
        { status: 'RELEASED', settledAt: settled }
      ),
    ).not.toBeNull();
  });
});

describe('an evidence path belongs to the round it was uploaded in', () => {
  const closedAt = new Date(1_700_000_000_000);

  it('accepts the plain key while no round has been closed', () => {
    expect(isOwnEvidencePath('evidence/order-1-user.jpg', 'order-1', 'user', null)).toBe(true);
  });

  it('accepts only the key carrying the closed-round marker once a round has been closed', () => {
    expect(isOwnEvidencePath('evidence/order-1-user-1700000000000.jpg', 'order-1', 'user', closedAt)).toBe(true);
    expect(isOwnEvidencePath('evidence/order-1-user.jpg', 'order-1', 'user', closedAt)).toBe(false);
  });

  it('refuses a marked key while no round has been closed', () => {
    expect(isOwnEvidencePath('evidence/order-1-user-1700000000000.jpg', 'order-1', 'user', null)).toBe(false);
  });

  it('refuses the other party\'s marked key', () => {
    expect(isOwnEvidencePath('evidence/order-1-lp-1700000000000.jpg', 'order-1', 'user', closedAt)).toBe(false);
  });
});

describe('every evidence upload gets its own object name', () => {
  const UUID = '0b9f3c1e-6a47-4c0e-9d52-1f2a3b4c5d6e';

  it('two uploads of the same party in the same round never share a name', () => {
    const a = evidenceUploadKey('order-1', 'user', null, 'jpg');
    const b = evidenceUploadKey('order-1', 'user', null, 'jpg');
    expect(a).not.toBe(b);
  });

  it('a fresh name is accepted as the party\'s own path, in the round it was made in', () => {
    const closedAt = new Date(1_700_000_000_000);
    expect(isOwnEvidencePath(evidenceUploadKey('order-1', 'user', null, 'png'), 'order-1', 'user', null)).toBe(true);
    expect(isOwnEvidencePath(evidenceUploadKey('order-1', 'lp', closedAt, 'pdf'), 'order-1', 'lp', closedAt)).toBe(true);
  });

  it('a fresh name from another round, party or order is refused', () => {
    const closedAt = new Date(1_700_000_000_000);
    const key = evidenceUploadKey('order-1', 'user', null, 'jpg');
    expect(isOwnEvidencePath(key, 'order-1', 'user', closedAt)).toBe(false);
    expect(isOwnEvidencePath(key, 'order-1', 'lp', null)).toBe(false);
    expect(isOwnEvidencePath(key, 'order-2', 'user', null)).toBe(false);
  });

  it('a suffix that is not a generated id is refused', () => {
    expect(isOwnEvidencePath('evidence/order-1-user-1.jpg', 'order-1', 'user', null)).toBe(false);
    expect(isOwnEvidencePath(`evidence/order-1-user-${UUID}x.jpg`, 'order-1', 'user', null)).toBe(false);
    expect(isOwnEvidencePath(`evidence/order-1-user-${UUID}.exe`, 'order-1', 'user', null)).toBe(false);
  });

  it('a name made before this change is still accepted', () => {
    expect(isOwnEvidencePath('evidence/order-1-user.jpg', 'order-1', 'user', null)).toBe(true);
  });
});

describe('a filing is unsigned until the dispute is on chain', () => {
  it('is unsigned when someone filed and the status is not DISPUTED', () => {
    expect(isUnsignedFiling({ disputeBy: 'user', status: 'FIAT_PAID' })).toBe(true);
    expect(isUnsignedFiling({ disputeBy: 'lp', status: 'RELEASED' })).toBe(true);
  });

  it('is signed once the dispute is on chain under the filing party', () => {
    expect(isUnsignedFiling({ disputeBy: 'user', status: 'DISPUTED', userAddress: 'GUSER', lpWallet: 'GLP', onChainDisputedBy: 'GUSER' })).toBe(false);
  });

  it('is unsigned while the dispute is on chain with no signer or with the other party as signer', () => {
    expect(isUnsignedFiling({ disputeBy: 'user', status: 'DISPUTED', userAddress: 'GUSER', lpWallet: 'GLP' })).toBe(true);
    expect(isUnsignedFiling({ disputeBy: 'user', status: 'DISPUTED', userAddress: 'GUSER', lpWallet: 'GLP', onChainDisputedBy: 'GLP' })).toBe(true);
  });

  it('is not a filing when nobody filed, whatever disputeAt says', () => {
    expect(isUnsignedFiling({ disputeBy: null, status: 'RELEASED', disputeAt: new Date() } as any)).toBe(false);
  });

  it('shows an unsigned filing to its author and to an admin only', () => {
    const o = { disputeBy: 'user', status: 'FIAT_PAID' };
    expect(canSeeFiling(o, 'user')).toBe(true);
    expect(canSeeFiling(o, 'admin')).toBe(true);
    expect(canSeeFiling(o, 'lp')).toBe(false);
    expect(canSeeFiling(o, undefined)).toBe(false);
  });

  it('shows every filing to an admin, signed or not, whoever signed', () => {
    expect(canSeeFiling({ disputeBy: 'user', status: 'DISPUTED', userAddress: 'GUSER', lpWallet: 'GLP', onChainDisputedBy: 'GLP' }, 'admin')).toBe(true);
    expect(canSeeFiling({ disputeBy: 'user', status: 'DISPUTED' }, 'admin')).toBe(true);
  });

  it('shows a signed filing to everyone', () => {
    const o = { disputeBy: 'user', status: 'DISPUTED', userAddress: 'GUSER', lpWallet: 'GLP', onChainDisputedBy: 'GUSER' };
    expect(canSeeFiling(o, 'lp')).toBe(true);
    expect(canSeeFiling(o, undefined)).toBe(true);
  });
});
