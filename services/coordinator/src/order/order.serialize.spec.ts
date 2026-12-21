import { serializeOrderBase } from './order.serialize';

const KEYS_BEFORE = [
  'id', 'trade_id', 'user_address', 'lp_wallet', 'flow', 'rail', 'usdc_amount', 'fiat_amount',
  'fiat_currency', 'rate_snapshot', 'platform_fee_bps', 'lp_fee_bps', 'status', 'pay_deadline',
  'confirm_deadline', 'dispute_deadline', 'expires_at', 'sign_by', 'created_at', 'ref', 'proof_url',
  'proof_rrn', 'proof_amount', 'proof_paid_at', 'settled_at', 'dispute_by', 'dispute_reason',
  'dispute_note', 'dispute_evidence_url', 'dispute_at', 'resolution', 'resolver_disputed',
  'on_chain_disputed_by', 'post_settle_dispute_until',
];

const order = {
  id: 'o1',
  tradeId: 'a'.repeat(64),
  userAddress: 'GUSER',
  lpWallet: 'GLP',
  flow: 'TOP_UP',
  rail: 'BANK',
  usdcAmount: 100000000n,
  fiatAmount: 1600000n,
  fiatCurrency: 'IDR',
  rateSnapshot: '16000',
  platformFeeBps: 30,
  lpFeeBps: 120,
  status: 'RELEASED',
  payDeadline: 4_000_000_000n,
  confirmDeadline: 4_000_001_800n,
  disputeDeadline: 4_000_009_000n,
  expiresAt: new Date(3_999_999_400_000),
  createdAt: new Date(),
  settledAt: new Date(),
};

describe('an order carries the hash of the transaction that settled it', () => {
  it('publishes settlement_tx_hash once the indexer has recorded it', () => {
    const json = serializeOrderBase({ ...order, settlementTxHash: 'ab'.repeat(32) });
    expect(json.settlement_tx_hash).toBe('ab'.repeat(32));
  });

  it('publishes null before settlement, and null when the field is absent from the row', () => {
    expect(serializeOrderBase({ ...order, settlementTxHash: null }).settlement_tx_hash).toBeNull();
    expect(serializeOrderBase({ ...order }).settlement_tx_hash).toBeNull();
  });

  it('publishes exactly the keys it published before plus the settlement hash, the refund-opens-at instant, the settled status and the four statement fields', () => {
    expect(KEYS_BEFORE).toHaveLength(34);
    expect(Object.keys(serializeOrderBase(order)).sort()).toEqual(
      [
        ...KEYS_BEFORE,
        'settlement_tx_hash',
        'refund_opens_at',
        'settled_status',
        'dispute_user_statement',
        'dispute_user_statement_file',
        'dispute_lp_statement',
        'dispute_lp_statement_file',
      ].sort(),
    );
  });
});

describe('serializeOrderBase — settled_status', () => {
  it.each(['RELEASED', 'REFUNDED'])('reports where the USDC went on a settled order (%s)', (settled) => {
    expect(serializeOrderBase({ ...order, status: 'DISPUTED', settledStatus: settled }).settled_status).toBe(settled);
  });

  it('is null for an order that never settled, never undefined', () => {
    expect(serializeOrderBase({ ...order }).settled_status).toBeNull();
    expect(serializeOrderBase({ ...order, settledStatus: null }).settled_status).toBeNull();
  });
});

describe('an unsigned filing is hidden from the other party', () => {
  const filed = {
    ...order,
    status: 'FIAT_PAID',
    disputeBy: 'user',
    disputeReason: 'WRONG_AMOUNT',
    disputeNote: 'unsigned words',
    disputeEvidenceUrl: 'evidence/o1-user.jpg',
    disputeAt: new Date(),
  };
  const hidden = ['dispute_by', 'dispute_reason', 'dispute_note', 'dispute_evidence_url'];

  it('hides the four fields from the other side, and when no viewer is given', () => {
    for (const viewer of ['lp', undefined] as const) {
      const json = serializeOrderBase(filed, null, viewer);
      for (const k of hidden) expect(json[k]).toBeNull();
    }
  });

  it('shows them to the author and to an admin', () => {
    for (const viewer of ['user', 'admin'] as const) {
      const json = serializeOrderBase(filed, null, viewer);
      expect(json.dispute_note).toBe('unsigned words');
      expect(json.dispute_evidence_url).toBe('evidence/o1-user.jpg');
      expect(json.dispute_by).toBe('user');
    }
  });

  it('shows them to both sides once the dispute is on chain', () => {
    const json = serializeOrderBase({ ...filed, status: 'DISPUTED', onChainDisputedBy: 'GUSER' }, null, 'lp');
    expect(json.dispute_note).toBe('unsigned words');
  });

  it('hides a draft left behind on a settled order from the other side', () => {
    const json = serializeOrderBase({ ...filed, status: 'RELEASED' }, null, 'lp');
    expect(json.dispute_note).toBeNull();
  });

  it('keeps the filing time visible', () => {
    expect(serializeOrderBase(filed, null, 'lp').dispute_at).not.toBeNull();
  });
});
