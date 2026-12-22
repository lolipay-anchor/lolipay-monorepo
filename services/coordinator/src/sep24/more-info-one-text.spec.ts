import 'reflect-metadata';
import { OrderStatus } from '../generated/prisma/client';
import { Sep24Service } from './sep24.service';

const NOW_MS = 1_800_000_000_000;
const NOW_S = BigInt(NOW_MS / 1000);

type Arm = 'none' | 'rejected' | 'accepted_and_rejected';

const ARMS: Record<Arm, { personId: string; status: string }[]> = {
  none: [],
  rejected: [{ personId: 'person-1', status: 'REJECTED' }],
  accepted_and_rejected: [
    { personId: 'person-1', status: 'ACCEPTED' },
    { personId: 'person-1', status: 'REJECTED' },
  ],
};

const DEADLINES = {
  future: { payDeadline: NOW_S + 3600n, confirmDeadline: NOW_S + 7200n },
  within_confirm_window: { payDeadline: NOW_S - 60n, confirmDeadline: NOW_S + 7200n },
  past: { payDeadline: NOW_S - 7200n, confirmDeadline: NOW_S - 3600n },
} as const;

function orderRow(status: string, flow: string, over: Record<string, unknown> = {}) {
  return {
    personId: 'person-1',
    status,
    usdcAmount: 25_0000000n,
    fiatAmount: 4_000_000n,
    fiatCurrency: 'IDR',
    platformFeeBps: 50,
    lpFeeBps: 100,
    lockTxHash: null,
    settlementTxHash: null,
    settledAt: null,
    ref: 'REF77',
    userClaimedPaidAt: null,
    rail: 'BANK',
    lpPaymentLabel: 'BCA',
    lpPaymentDetails: 'ACCT-SECRET-999',
    flow,
    ...DEADLINES.future,
    ...over,
  };
}

function service(arm: Arm, flow: 'TOP_UP' | 'WITHDRAW', order: Record<string, unknown> | null) {
  const row = {
    id: 'tx-1',
    stellarAccount: 'GABC',
    personId: 'person-1',
    orderId: order ? 'order-1' : null,
    startedAt: new Date('2026-09-05T17:00:00.000Z'),
    flow,
    order,
  };
  const prisma: any = {
    sep24Transaction: { findUnique: jest.fn(async () => row), findFirst: jest.fn(async () => row), findMany: jest.fn(async () => [row]) },
    kycVerification: { findMany: jest.fn(async () => ARMS[arm]) },
  };
  const cfg = {
    anchorBaseUrl: 'https://api.lolipay.app',
    usdcAssetCode: 'USDC',
    usdcAssetIssuer: 'GISSUER',
    networkPassphrase: 'Test SDF Network ; September 2015',
    kycRequireAml: true,
  } as any;
  return new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, { isConfigured: false } as any);
}

interface Cell {
  flow: 'TOP_UP' | 'WITHDRAW';
  label: string;
  order: Record<string, unknown> | null;
}

function matrix(): Cell[] {
  const cells: Cell[] = [];
  for (const flow of ['TOP_UP', 'WITHDRAW'] as const) {
    cells.push({ flow, label: `${flow} no order`, order: null });
    for (const status of Object.values(OrderStatus)) {
      for (const claimed of [false, true]) {
        for (const [dname, deadline] of Object.entries(DEADLINES)) {
          for (const hash of [null, 'ab'.repeat(32)]) {
            cells.push({
              flow,
              label: `${flow} ${status} claimed=${claimed} ${dname} hash=${hash ? 'set' : 'none'}`,
              order: orderRow(status, flow, {
                userClaimedPaidAt: claimed ? new Date('2026-09-25T00:00:00.000Z') : null,
                settlementTxHash: hash,
                settledAt: hash ? new Date('2026-09-05T17:30:00.000Z') : null,
                ...deadline,
              }),
            });
          }
        }
      }
    }
  }
  return cells;
}

const HIDDEN_0 = '<p>Do not send rupiah for this deposit. This page does not show an account to pay.</p>';
const HIDDEN_1 = '<p>If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const FOOTER = '<p>If something is wrong with this deposit, write to support@lolipay.app.</p>';
const CLOSED = '<p>This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const REFUNDED =
  '<p>This deposit closed without completing, so the escrow returned the USDC to the provider and sent none to you. If you sent no rupiah, there is nothing to do. If you did, keep your receipt and write to support@lolipay.app.</p>';

describe('the public more-info page is one text for a refused person, an accepted-and-refused one and a person with no record', () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
  });
  afterEach(() => spy.mockRestore());

  it('covers every flow, no order, every status, claimed or not, three deadlines and a hash or none', () => {
    expect(Object.values(OrderStatus)).toHaveLength(10);
    expect(matrix()).toHaveLength(2 * (1 + 10 * 2 * 3 * 2));
  });

  it('is byte-identical across the three identity arms on every cell', async () => {
    for (const cell of matrix()) {
      const none = await service('none', cell.flow, cell.order).moreInfo('tx-1');
      const rejected = await service('rejected', cell.flow, cell.order).moreInfo('tx-1');
      const both = await service('accepted_and_rejected', cell.flow, cell.order).moreInfo('tx-1');
      if (rejected !== none) throw new Error(`rejected differs from no record at ${cell.label}`);
      if (both !== none) throw new Error(`accepted-and-rejected differs from no record at ${cell.label}`);
    }
  });

  it('never names the app on a deposit page, and never says refused, identity or verified', async () => {
    for (const cell of matrix().filter((c) => c.flow === 'TOP_UP')) {
      for (const arm of Object.keys(ARMS) as Arm[]) {
        const html = await service(arm, 'TOP_UP', cell.order).moreInfo('tx-1');
        if (html.includes('app.lolipay.app')) throw new Error(`names the app at ${cell.label} for ${arm}`);
        if (/refus|identity|verif/i.test(html)) throw new Error(`names the identity at ${cell.label} for ${arm}`);
      }
    }
  });

  it('control: a withdrawal page still names the app, because its footer is chosen by flow', async () => {
    const cells = matrix().filter((c) => c.flow === 'WITHDRAW');
    expect(cells.length).toBeGreaterThan(100);
    for (const cell of cells) {
      expect(await service('none', 'WITHDRAW', cell.order).moreInfo('tx-1')).toContain('app.lolipay.app');
    }
  });

  it('control against a vacuous pass: the same refused fixture shows the refused sentence through one()', async () => {
    const funded = orderRow('FUNDED', 'TOP_UP');
    const viaWire = await service('rejected', 'TOP_UP', funded).one('GABC', { id: 'tx-1' } as any);
    expect(viaWire.transaction.message).toContain('This anchor has refused the identity behind it');
    const viaList = await service('rejected', 'TOP_UP', funded).list('GABC', {} as any);
    expect(viaList.transactions[0].message).toContain('This anchor has refused the identity behind it');
    const plain = await service('none', 'TOP_UP', funded).one('GABC', { id: 'tx-1' } as any);
    expect(plain.transaction.message).toContain('app.lolipay.app');
  });

  it('shows the page-owned text in each slot, whoever reads it', async () => {
    for (const arm of Object.keys(ARMS) as Arm[]) {
      const funded = await service(arm, 'TOP_UP', orderRow('FUNDED', 'TOP_UP')).moreInfo('tx-1');
      expect(funded).toContain(`${HIDDEN_0}${HIDDEN_1}`);
      expect(funded).not.toContain('ACCT-SECRET-999');
      expect(funded).toContain(FOOTER);
      for (const status of ['EXPIRED', 'CANCELLED']) {
        expect(await service(arm, 'TOP_UP', orderRow(status, 'TOP_UP')).moreInfo('tx-1')).toContain(CLOSED);
      }
      const refunded = await service(arm, 'TOP_UP', orderRow('REFUNDED', 'TOP_UP')).moreInfo('tx-1');
      expect(refunded).toContain(REFUNDED);
      expect(refunded).toContain(FOOTER);
      expect(await service(arm, 'TOP_UP', null).moreInfo('tx-1')).toContain(FOOTER);
    }
  });

  it('keeps the warnings of a claimed and of a late deposit, which carry neither the app nor a refusal', async () => {
    const claimed = await service('rejected', 'TOP_UP', orderRow('FUNDED', 'TOP_UP', { userClaimedPaidAt: new Date('2026-09-25T00:00:00.000Z') })).moreInfo('tx-1');
    expect(claimed).toContain('Do not send it a second time');
    const late = await service('rejected', 'TOP_UP', orderRow('FUNDED', 'TOP_UP', DEADLINES.past)).moreInfo('tx-1');
    expect(late).toContain('The time to send the rupiah has passed');
  });
});

describe('the public more-info page reads the clock once', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([0, 1, 2, 3, 4, 5, 6])('gives a refused and a plain reader the same pointer-free page when the deadline passes after read %i', async (k) => {
    const deadlineMs = Number(DEADLINES.future.payDeadline) * 1000;
    const pages: string[] = [];
    for (const arm of ['none', 'rejected'] as Arm[]) {
      let calls = 0;
      const spy = jest.spyOn(Date, 'now').mockImplementation(() => (calls++ < k ? deadlineMs - 1 : deadlineMs + 1));
      pages.push(await service(arm, 'TOP_UP', orderRow('FUNDED', 'TOP_UP')).moreInfo('tx-1'));
      spy.mockRestore();
    }
    expect(pages[1]).toBe(pages[0]);
    expect(pages[0]).not.toContain('app.lolipay.app');
    expect(pages[0]).not.toMatch(/refus|identity/i);
  });

  it('reads Date.now once and no more', async () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
    await service('rejected', 'TOP_UP', orderRow('FUNDED', 'TOP_UP')).moreInfo('tx-1');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('the settlement hash on the public page comes from the holder\'s own order', () => {
  it('shows none when the row points at another person\'s completed order', async () => {
    const foreign = orderRow('RELEASED', 'TOP_UP', { personId: 'person-OTHER', settlementTxHash: 'cd'.repeat(32), settledAt: new Date() });
    const html = await service('none', 'TOP_UP', foreign).moreInfo('tx-1');
    expect(html).not.toContain('cd'.repeat(32));
    expect(html).toContain('Status: <strong>incomplete</strong>');
  });
});
