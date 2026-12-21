import { decidedMessage, DecidedInput, PROVIDER_STAKE_SENTENCE } from './dispute-decided';
import { formatDeadline } from '../sep24/interactive-page';

const NOW = 1_800_000_000;
const base = (over: Partial<DecidedInput> = {}): DecidedInput => ({
  caseNo: '#ABC123',
  flow: 'TOP_UP',
  arm: 'post',
  released: true,
  verdictAtSecs: NOW - 100,
  nowSecs: NOW,
  settledStatus: 'RELEASED',
  chain: { status: 'RELEASED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: null },
  signer: null,
  ...over,
});
const disputedChain = (disputeAtSecs: number | null) => ({
  status: 'DISPUTED',
  disputeAtSecs,
  postSettleDeadline: NOW + 3600,
  slashDeadline: null,
});

describe('the decided notice, by the state of the chain read', () => {
  it('not DISPUTED: keeps its tail and the old closing sentence', () => {
    const m = decidedMessage(base({ settledStatus: 'REFUNDED', released: false, chain: { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: null } }), 'user');
    expect(m.body).toContain('so the order stays as it was settled');
    expect(m.body).toContain('you can still open one until');
    expect(m.body).not.toContain('Another dispute is already open');
  });

  it('DISPUTED with a dispute time later than the verdict: no tail, no closing sentence, the added line', () => {
    const m = decidedMessage(base({ chain: disputedChain(NOW - 50) }), 'user');
    expect(m.body).toContain('Another dispute is already open on this order. It is decided separately.');
    expect(m.body).not.toContain('stays as it was settled');
    expect(m.body).not.toContain('can still open');
  });

  it('DISPUTED with a dispute time equal to the verdict time: no added line', () => {
    const m = decidedMessage(base({ chain: disputedChain(NOW - 100) }), 'user');
    expect(m.body).not.toContain('Another dispute is already open');
    expect(m.body).not.toContain('stays as it was settled');
  });

  it('DISPUTED with no dispute time: no added line', () => {
    expect(decidedMessage(base({ chain: disputedChain(null) }), 'lp').body).not.toContain('Another dispute is already open');
  });

  it('a settlement the row never recorded says only who won and that no USDC moved', () => {
    const m = decidedMessage(base({ settledStatus: null, chain: disputedChain(NOW - 50) }), 'user');
    expect(m.title).toBe('Dispute decided for you');
    expect(m.body).toBe(
      'Case #ABC123: the dispute was decided for you. The decision moved no USDC. Another dispute is already open on this order. It is decided separately.',
    );
  });

  it('a failed chain read before settlement gives the old sentence without a date', () => {
    const m = decidedMessage(base({ arm: 'pre', flow: 'TOP_UP', released: false, settledStatus: 'REFUNDED', chain: null }), 'user');
    expect(m.body).toContain('While it shows a dispute deadline, you can open one more dispute.');
    expect(m.body).not.toContain('until');
  });

  it('before settlement with a readable chain the sentence carries the deadline', () => {
    const m = decidedMessage(base({ arm: 'pre', released: false, chain: { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: null } }), 'user');
    expect(m.body).toContain('you can open one more dispute until');
  });

  it('the time to take from the stake is already over', () => {
    const chain = { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: NOW - 10 };
    const input = base({ settledStatus: 'REFUNDED', released: true, chain });
    expect(decidedMessage(input, 'user').body).toContain('is already over, so no payment can follow');
    expect(decidedMessage(input, 'lp').body).toContain('the time to take anything from your stake is already over');
    const open = decidedMessage({ ...input, chain: { ...chain, slashDeadline: NOW + 10 } }, 'user');
    expect(open.body).toContain("You may be paid from the provider's stake");
  });

  it('a zero slash deadline is not read as already over', () => {
    const chain = { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: 0 };
    expect(decidedMessage(base({ settledStatus: 'REFUNDED', chain }), 'user').body).toContain("You may be paid from the provider's stake");
  });

  it('the party that signed the round is told its one dispute is used', () => {
    const m = decidedMessage(base({ settledStatus: 'REFUNDED', released: false, signer: 'user', chain: { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW + 3600, slashDeadline: null } }), 'user');
    expect(m.body).toContain('You have used your one dispute');
  });

  it('after the window nobody can open another', () => {
    const m = decidedMessage(base({ settledStatus: 'REFUNDED', chain: { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW - 5, slashDeadline: null } }), 'user');
    expect(m.body).toContain('so nobody can open another one');
  });

  it('before settlement, a deadline that has already passed says the time ended', () => {
    const m = decidedMessage(base({ arm: 'pre', released: false, chain: { status: 'REFUNDED', disputeAtSecs: null, postSettleDeadline: NOW - 5, slashDeadline: null } }), 'user');
    expect(m.body).toContain('The time to open a dispute on this order ended on');
    expect(m.body).toContain('so nobody can open another one.');
    expect(m.body).not.toContain('you can open one more dispute until');
  });
});

describe('the pre-settlement verdict, read by the provider who now holds the USDC', () => {
  const TAIL = 'If it is decided for them, up to the trade amount in total may be taken from your stake and paid to the user, so keep your bank records for this order.';
  const chain = (pd: number | null) => ({ status: 'RELEASED', disputeAtSecs: null, postSettleDeadline: pd, slashDeadline: null });
  const pre = (over: Partial<DecidedInput>) => base({ arm: 'pre', flow: 'WITHDRAW', released: true, settledStatus: 'RELEASED', chain: chain(NOW + 3600), ...over });

  it('WITHDRAW released, deadline ahead: the provider is told the user may still dispute, with the date', () => {
    const m = decidedMessage(pre({}), 'lp');
    expect(m.body).toContain(` The user may still open a dispute on this order until ${formatDeadline(NOW + 3600)}. `);
    expect(m.body.endsWith(TAIL)).toBe(true);
  });
  it('TOP_UP refunded, deadline ahead: same', () => {
    const m = decidedMessage(pre({ flow: 'TOP_UP', released: false, settledStatus: 'REFUNDED', chain: { ...chain(NOW + 3600), status: 'REFUNDED' } }), 'lp');
    expect(m.body.endsWith(TAIL)).toBe(true);
  });
  it('deadline passed: no tail', () => {
    expect(decidedMessage(pre({ chain: chain(NOW - 5) }), 'lp').body).not.toContain('may still open a dispute');
  });
  it('no deadline on the chain read: no tail', () => {
    expect(decidedMessage(pre({ chain: chain(null) }), 'lp').body).not.toContain('may still open a dispute');
    expect(decidedMessage(pre({ chain: null }), 'lp').body).not.toContain('may still open a dispute');
  });
  it('the provider does not hold the USDC (WITHDRAW refunded): no tail', () => {
    expect(decidedMessage(pre({ released: false, settledStatus: 'REFUNDED' }), 'lp').body).not.toContain('may still open a dispute');
  });
  it('another dispute already open on the chain: no tail, only the added line', () => {
    const m = decidedMessage(pre({ chain: { ...disputedChain(NOW - 50), postSettleDeadline: NOW + 3600 } }), 'lp');
    expect(m.body).not.toContain('may still open a dispute');
    expect(m.body).toContain('Another dispute is already open');
  });
  it('the user reading gets no provider tail', () => {
    expect(decidedMessage(pre({}), 'user').body).not.toContain('taken from your stake');
  });
});

describe('the shared stake sentence', () => {
  it('is pinned to its literal text', () => {
    expect(PROVIDER_STAKE_SENTENCE).toBe('If it is decided for them, up to the trade amount in total may be taken from your stake and paid to the user, so keep your bank records for this order.');
  });
});
