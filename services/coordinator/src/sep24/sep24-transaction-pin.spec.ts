import { serializeSep24, Sep24Record } from './sep24-transaction';

const BASE = {
  baseUrl: 'https://api.lolipay.app',
  usdcIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
};
const LOCK = 'a'.repeat(64);
const SETTLE = 'b'.repeat(64);
const STATUSES = ['CREATED', 'MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID', 'RELEASED', 'REFUNDED', 'DISPUTED', 'EXPIRED', 'CANCELLED'] as const;

function record(flow: 'TOP_UP' | 'WITHDRAW', status: string, claimed: boolean, hashes: boolean): Sep24Record {
  return {
    id: '7a1f0c9e-0000-4000-8000-000000000001',
    stellarAccount: 'GBKBPRR63VBOLS6MCWSC6ZRXVHBHYLEECZ627PH3LWJCRCI3LKWKJSWU',
    startedAt: new Date('2026-08-28T10:00:00.000Z'),
    kycVerified: true,
    flow,
    order: {
      status,
      usdcAmount: 111_7000000n,
      fiatAmount: 200000n,
      fiatCurrency: 'IDR',
      platformFeeBps: 30,
      lpFeeBps: 120,
      lockTxHash: hashes ? LOCK : null,
      settlementTxHash: hashes ? SETTLE : null,
      settledAt: new Date('2026-12-19T00:00:00.000Z'),
      ref: 'LP-1',
      payDeadline: 4_000_000_000n,
      confirmDeadline: 4_000_003_600n,
      userClaimedPaidAt: claimed ? new Date('2026-12-18T00:00:00.000Z') : null,
    },
  } as unknown as Sep24Record;
}

describe('every record a wallet reads, except a refund, is served exactly as before the refund record existed', () => {
  it('serves each flow, status, claim and hash combination byte for byte', () => {
    const out: Record<string, string> = {};
    for (const flow of ['TOP_UP', 'WITHDRAW'] as const) {
      for (const status of STATUSES) {
        for (const claimed of [false, true]) {
          for (const hashes of [false, true]) {
            if (status === 'REFUNDED' && hashes) continue;
            out[`${flow} ${status} claimed=${claimed} hashes=${hashes}`] = JSON.stringify(serializeSep24(record(flow, status, claimed, hashes), BASE));
          }
        }
      }
    }
    expect(Object.keys(out)).toHaveLength(76);
    expect(out).toMatchSnapshot();
  });
});
