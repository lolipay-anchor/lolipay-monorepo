import 'reflect-metadata';
import { OrderStatus } from '../generated/prisma/client';
import { Sep24Service } from './sep24.service';
import { PAYMENT_HIDDEN_PARAGRAPHS } from './sep24.service';
import { sep24Status } from './sep24-status';
import { mintInteractiveToken } from './interactive-token';

const NOW_MS = 1_800_000_000_000;
const NOW_S = BigInt(NOW_MS / 1000);

type Arm = 'none' | 'rejected' | 'accepted_and_rejected' | 'accepted';

const ARMS: Record<Arm, { personId: string; status: string }[]> = {
  none: [],
  accepted: [{ personId: 'person-1', status: 'ACCEPTED' }],
  rejected: [{ personId: 'person-1', status: 'REJECTED' }],
  accepted_and_rejected: [
    { personId: 'person-1', status: 'ACCEPTED' },
    { personId: 'person-1', status: 'REJECTED' },
  ],
};

const DEADLINES = {
  exact: { payDeadline: NOW_S, confirmDeadline: NOW_S + 7200n },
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

const EARLY_CLAIMER_LIMB =
  'If you reported the transfer before sending any money, send nothing now, and if you open this deposit at app.lolipay.app, do not mark it as paid there. This deposit then closes without moving anything of yours.';

let lastPrisma: any;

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
    kycVerification: { findMany: jest.fn(async () => ARMS[arm]), findFirst: jest.fn(async () => null), findUnique: jest.fn(async () => null) },
  };
  lastPrisma = prisma;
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
const FOOTER = '<p>If something is wrong with this deposit, write to support@lolipay.app.</p>';
const CLOSED = '<p>This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.</p>';
const AWAIT_TEXT =
  '<p>This page shows no payment details, whoever opens it. The screen for this deposit is in the window the wallet opened for it. The link below can show that screen here, but only in the browser that showed that window, and only for a limited time.</p><p><a href="/sep24/interactive/tx-1">Open the screen for this deposit (only in the browser that showed its window)</a></p>' +
  `<p>${PAYMENT_HIDDEN_PARAGRAPHS[1]}</p>`;
const DISPUTED_TOP_UP =
  '<p>A dispute is open on this deposit. This page cannot tell you when or how it will be decided.</p><p>Do not send rupiah for this deposit. If you already sent some, keep your transfer receipt and this transaction id: <strong>tx-1</strong>.</p>';
const DISPUTED_WITHDRAW = '<p>A dispute is open on this withdrawal. This page cannot tell you when or how it will be decided.</p>';
const DISPUTE_APP_POINTER = '<p>To see where the dispute stands, sign in with this same wallet at <a href="https://app.lolipay.app" target="_blank" rel="noopener">app.lolipay.app</a>: the order appears there with its evidence.</p>';
const REFUNDED =
  '<p>This deposit closed without completing, so the escrow returned the USDC to the provider and sent none to you. If you sent no rupiah, there is nothing to do. If you did, keep your receipt and write to support@lolipay.app.</p>';

async function instructionsScreen(): Promise<string> {
  {
    const order = { id: 'order-1', ...orderRow('FUNDED', 'TOP_UP') };
    const row = { id: 'tx-1', orderId: 'order-1', stellarAccount: 'GUSER', personId: 'person-1', flow: 'TOP_UP', order };
    const accepted = { customerRef: 'GUSER', personId: 'person-1', status: 'ACCEPTED', screenedAt: new Date(), deliveredAt: new Date() };
    const prisma: any = {
      sep24Transaction: { findUnique: async () => row },
      order: { findUnique: async () => order },
      kycVerification: { findUnique: async () => accepted, findFirst: async (a: any) => (a?.where?.status === 'REJECTED' ? null : accepted) },
    };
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
    const svc = new Sep24Service(prisma, cfg, {} as any, {} as any, {} as any, { lookupPerson: async () => ({ id: 'person-1' }) } as any, {} as any, { refreshOrderStatus: async () => order } as any, { isConfigured: false } as any);
    return svc.renderInteractive('tx-1', mintInteractiveToken(cfg, 'tx-1', 'GUSER'));
  }
}

describe('the public more-info page reads no identity: one page for a refused person, an accepted-and-refused one, an accepted one and a person with no record', () => {
  let spy: jest.SpyInstance;
  beforeEach(() => {
    spy = jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
  });
  afterEach(() => spy.mockRestore());

  it('covers every flow, no order, every status, claimed or not, four deadlines and a hash or none', () => {
    expect(Object.values(OrderStatus)).toHaveLength(10);
    expect(matrix()).toHaveLength(2 * (1 + 10 * 2 * 4 * 2));
    expect(Object.keys(ARMS)).toHaveLength(4);
  });

  it('is byte-identical across the four identity arms on every cell', async () => {
    for (const cell of matrix()) {
      const none = await service('none', cell.flow, cell.order).moreInfo('tx-1');
      for (const arm of ['rejected', 'accepted_and_rejected', 'accepted'] as Arm[]) {
        const html = await service(arm, cell.flow, cell.order).moreInfo('tx-1');
        if (html !== none) throw new Error(`${arm} differs from no record at ${cell.label}`);
      }
    }
  });

  it('asks nothing of the identity tables and selects neither the payment account nor its institution', async () => {
    for (const cell of matrix().filter((c) => c.order)) {
      const svc = service('accepted', cell.flow, cell.order);
      await svc.moreInfo('tx-1');
      const args = lastPrisma.sep24Transaction.findUnique.mock.calls[0][0];
      expect(args.include.order.select.lpPaymentDetails).toBeFalsy();
      expect(args.include.order.select.lpPaymentLabel).toBeFalsy();
      expect(lastPrisma.kycVerification.findMany).not.toHaveBeenCalled();
      expect(lastPrisma.kycVerification.findFirst).not.toHaveBeenCalled();
      expect(lastPrisma.kycVerification.findUnique).not.toHaveBeenCalled();
    }
  });

  it('leaves the Status line out of a deposit that is funded and not claimed, and shows the wire status everywhere else', async () => {
    let withLine = 0;
    let without = 0;
    for (const cell of matrix()) {
      const html = await service('none', cell.flow, cell.order).moreInfo('tx-1');
      const o = cell.order as any;
      if (cell.flow === 'TOP_UP' && o && o.status === 'FUNDED' && !o.userClaimedPaidAt) {
        if (html.includes('Status:')) throw new Error(`Status line at ${cell.label}`);
        without++;
      } else {
        const want = `Status: <strong>${sep24Status(o, cell.flow)}</strong>`;
        if (!html.includes(want)) throw new Error(`no ${want} at ${cell.label}`);
        withLine++;
      }
    }
    expect(without).toBe(4 * 2);
    expect(withLine).toBeGreaterThan(200);
  });

  it('shows no payment account, label or reference on any deposit page, and the popup instructions screen does, so the absence is not vacuous', async () => {
    for (const cell of matrix().filter((c) => c.flow === 'TOP_UP')) {
      for (const arm of Object.keys(ARMS) as Arm[]) {
        const html = await service(arm, 'TOP_UP', cell.order).moreInfo('tx-1');
        for (const secret of ['ACCT-SECRET-999', 'BCA', 'REF77', 'How to pay']) {
          if (html.includes(secret)) throw new Error(`${secret} at ${cell.label} for ${arm}`);
        }
      }
    }
    const popup = await instructionsScreen();
    expect(popup).toContain('ACCT-SECRET-999');
    expect(popup).toContain('BCA');
    expect(popup).toContain('REF77');
  });

  it('while the deposit awaits the transfer it shows the page-owned text and the link, and once the window is not strictly ahead it shows the late wire message and not that text', async () => {
    for (const arm of Object.keys(ARMS) as Arm[]) {
      const future = await service(arm, 'TOP_UP', orderRow('FUNDED', 'TOP_UP', DEADLINES.future)).moreInfo('tx-1');
      expect(future).toContain(AWAIT_TEXT);
      expect(future).toContain('href="/sep24/interactive/tx-1"');
      for (const name of ['exact', 'within_confirm_window', 'past'] as const) {
        const late = await service(arm, 'TOP_UP', orderRow('FUNDED', 'TOP_UP', DEADLINES[name])).moreInfo('tx-1');
        expect(late).toContain('The time to send the rupiah has passed');
        expect(late).not.toContain('This page shows no payment details');
        expect(late).not.toContain('app.lolipay.app');
      }
    }
  });

  it('says the same dispute text for its flow whether or not the order had settled, and gives the withdrawal the dispute footer', async () => {
    for (const arm of Object.keys(ARMS) as Arm[]) {
      for (const settled of [false, true]) {
        const over = { settledAt: settled ? new Date('2026-09-05T17:30:00.000Z') : null, settlementTxHash: settled ? 'ab'.repeat(32) : null };
        const topUp = await service(arm, 'TOP_UP', orderRow('DISPUTED', 'TOP_UP', over)).moreInfo('tx-1');
        expect(topUp).toContain(DISPUTED_TOP_UP);
        expect(topUp).toContain(FOOTER);
        expect(topUp).not.toContain('stays in escrow');
        expect(topUp).not.toContain('app.lolipay.app');
        const withdraw = await service(arm, 'WITHDRAW', orderRow('DISPUTED', 'WITHDRAW', over)).moreInfo('tx-1');
        expect(withdraw).toContain(DISPUTED_WITHDRAW);
        expect(withdraw).toContain(DISPUTE_APP_POINTER);
        expect(withdraw).not.toContain('whether a dispute can still be opened');
        expect(withdraw).not.toContain('stays in escrow');
      }
    }
  });

  it('keeps the withdrawal sentence on an ended withdrawal and never calls it a deposit', async () => {
    for (const status of ['EXPIRED', 'CANCELLED']) {
      const html = await service('accepted', 'WITHDRAW', orderRow(status, 'WITHDRAW')).moreInfo('tx-1');
      expect(html).toContain('This withdrawal was closed before lolipay saw your USDC locked');
      expect(html).not.toContain('This deposit');
    }
  });

  it('escapes the transaction id in the dispute text and in the link', async () => {
    const hostile = 'tx-<1>"';
    const dispute = await service('none', 'TOP_UP', orderRow('DISPUTED', 'TOP_UP')).moreInfo(hostile);
    expect(dispute).toContain('<strong>tx-&lt;1&gt;&quot;</strong>');
    expect(dispute).not.toContain(hostile);
    const awaiting = await service('none', 'TOP_UP', orderRow('FUNDED', 'TOP_UP')).moreInfo(hostile);
    expect(awaiting).toContain('href="/sep24/interactive/tx-%3C1%3E%22"');
    expect(awaiting).not.toContain(hostile);
  });

  it('keeps every page-owned constant free of characters that escaping would change', () => {
    const owned = [PAYMENT_HIDDEN_PARAGRAPHS[1], CLOSED, REFUNDED, DISPUTED_WITHDRAW, AWAIT_TEXT];
    for (const text of owned) expect(text.replace(/<[^>]*>/g, '')).not.toMatch(/[&<>"']/);
  });

  it('names the app on a deposit page only inside the early-claimer limb of a claimed deposit still inside its pay window, and never says refused, identity or verified', async () => {
    for (const cell of matrix().filter((c) => c.flow === 'TOP_UP')) {
      for (const arm of Object.keys(ARMS) as Arm[]) {
        const html = await service(arm, 'TOP_UP', cell.order).moreInfo('tx-1');
        const earlyClaimer = cell.label.startsWith('TOP_UP FUNDED claimed=true future');
        if (earlyClaimer !== html.includes(EARLY_CLAIMER_LIMB)) throw new Error(`early-claimer limb wrong at ${cell.label} for ${arm}`);
        if (html.replace(EARLY_CLAIMER_LIMB, '').includes('app.lolipay.app')) throw new Error(`names the app at ${cell.label} for ${arm}`);
        if (/refus|identity|verif/i.test(html) || html.includes('This anchor')) throw new Error(`names the identity at ${cell.label} for ${arm}`);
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
    const accepted = await service('accepted', 'TOP_UP', funded).one('GABC', { id: 'tx-1' } as any);
    expect(accepted.transaction.status).toBe('pending_user_transfer_start');
    expect(viaWire.transaction.status).toBe('pending_anchor');
  });

  it('shows the page-owned text in each slot, whoever reads it', async () => {
    for (const arm of Object.keys(ARMS) as Arm[]) {
      const funded = await service(arm, 'TOP_UP', orderRow('FUNDED', 'TOP_UP')).moreInfo('tx-1');
      expect(funded).toContain(AWAIT_TEXT);
      expect(funded).not.toContain(HIDDEN_0);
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
    expect(pages[0]).not.toMatch(/refus|identity|verif/i);
    expect(pages[0]).not.toContain('This anchor');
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
