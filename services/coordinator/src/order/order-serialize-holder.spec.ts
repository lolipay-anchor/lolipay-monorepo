import { serializeOrderBase } from './order.serialize';

const config = { postSettleDisputeWindowSecs: 3600 };
const future = 4_000_000_000n;

const base = {
  id: 'o1',
  tradeId: 'a'.repeat(64),
  userAddress: 'GUSER',
  lpWallet: 'GLP',
  rail: 'BANK',
  usdcAmount: 100000000n,
  fiatAmount: 1600000n,
  fiatCurrency: 'IDR',
  rateSnapshot: '16000',
  platformFeeBps: 30,
  lpFeeBps: 120,
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_001_800n,
  disputeDeadline: 4_000_009_000n,
  expiresAt: new Date(3_999_999_400_000),
  createdAt: new Date(),
  settledAt: new Date(),
  postSettleDeadline: future,
};

type Viewer = 'user' | 'lp' | 'admin' | undefined;

const rows: Array<{ flow: string; status: string; holder: 'user' | 'lp' }> = [
  { flow: 'TOP_UP', status: 'RELEASED', holder: 'user' },
  { flow: 'TOP_UP', status: 'REFUNDED', holder: 'lp' },
  { flow: 'WITHDRAW', status: 'RELEASED', holder: 'lp' },
  { flow: 'WITHDRAW', status: 'REFUNDED', holder: 'user' },
];

describe('post_settle_dispute_until is withheld from the party who holds the USDC', () => {
  const expected = new Date(Number(future) * 1000).toISOString();

  for (const r of rows) {
    const other = r.holder === 'user' ? 'lp' : 'user';
    const label = `${r.flow} ${r.status} (holder ${r.holder})`;

    it(`${label}: the holder gets null`, () => {
      const json = serializeOrderBase({ ...base, flow: r.flow, status: r.status }, config, r.holder);
      expect(json.post_settle_dispute_until).toBeNull();
    });

    it(`${label}: the other party gets the deadline`, () => {
      const json = serializeOrderBase({ ...base, flow: r.flow, status: r.status }, config, other as Viewer);
      expect(json.post_settle_dispute_until).toBe(expected);
    });

    it(`${label}: admin and an undefined viewer get the deadline`, () => {
      for (const v of ['admin', undefined] as Viewer[]) {
        const json = serializeOrderBase({ ...base, flow: r.flow, status: r.status }, config, v);
        expect(json.post_settle_dispute_until).toBe(expected);
      }
    });
  }
});
