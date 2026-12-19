import { NotificationService } from './notification.service';

describe('the dispute opened notice', () => {
  async function notice(order: Record<string, any>, disputedAt = new Date('2026-12-19T09:00:00Z')) {
    const rows: any[] = [];
    const tx = {
      notification: { createMany: jest.fn(async ({ data }: any) => { rows.push(...data); return { count: data.length }; }) },
      lp: { findUnique: jest.fn().mockResolvedValue(null) },
    } as any;
    const svc = new NotificationService({} as any, { enqueue: jest.fn() } as any, { lookupPerson: jest.fn().mockResolvedValue(null) } as any);
    await svc.writeOrderStatus(tx, { id: 'order-abc123', userAddress: 'GU', lpWallet: 'GL', flow: 'TOP_UP', ...order }, 'DISPUTED', { disputedAt });
    return { user: rows.find((r) => r.address === 'GU'), lp: rows.find((r) => r.address === 'GL'), rows };
  }

  it('not settled: names the case, says the USDC stays, and tells a top-up user not to pay', async () => {
    const { user, lp } = await notice({});
    expect(user.title).toBe('Dispute opened');
    expect(user.body).toContain('Case #ABC123: a dispute was opened on this order. The USDC stays in the escrow until the dispute is decided.');
    expect(user.body).toContain('If you have not sent the rupiah yet, do not send it now.');
    expect(lp.body).not.toContain('do not send it now');
    expect(user.body).toContain('open the order at app.lolipay.app with the same wallet and add it there, with your transfer receipt.');
    expect(lp.body).toContain('in the provider app and add it there, with the statement of the account the rupiah was sent to.');
    expect(user.body).toContain('write to support@lolipay.app and name this case.');
  });

  it('a withdrawal user is not told about rupiah and names the account statement', async () => {
    const { user, lp } = await notice({ flow: 'WITHDRAW' });
    expect(user.body).not.toContain('do not send it now');
    expect(user.body).toContain('the statement of the account you gave for this order');
    expect(lp.body).toContain('your transfer receipt');
  });

  it('settled, first dispute: moved no USDC', async () => {
    const { user } = await notice({ settledAt: new Date('2026-12-19T08:00:00Z'), settledStatus: 'RELEASED' });
    expect(user.title).toBe('Dispute opened');
    expect(user.body).toContain('a dispute was opened on this order after it was settled. Opening it moved no USDC.');
  });

  it('settled with an earlier round closed: Another dispute opened', async () => {
    const { user } = await notice({ settledAt: new Date(), disputeClosedAt: new Date() });
    expect(user.title).toBe('Another dispute opened');
    expect(user.body).toContain('another dispute was opened on this order, after an earlier one was decided.');
  });

  it('the stake sentence goes only to a provider who holds the USDC', async () => {
    const stake = 'up to the trade amount in total may be taken from your stake';
    const holds = await notice({ settledAt: new Date(), settledStatus: 'REFUNDED' });
    expect(holds.lp.body).toContain(stake);
    expect(holds.user.body).not.toContain(stake);
    expect((await notice({ settledAt: new Date(), settledStatus: 'RELEASED' })).lp.body).not.toContain(stake);
    expect((await notice({ flow: 'WITHDRAW', settledAt: new Date(), settledStatus: 'RELEASED' })).lp.body).toContain(stake);
    expect((await notice({ settledStatus: 'REFUNDED' })).lp.body).not.toContain(stake);
  });

  it('the key carries the second the dispute ran on chain', async () => {
    const { rows } = await notice({});
    expect(rows.every((r) => r.event === `DISPUTED:${Date.parse('2026-12-19T09:00:00Z') / 1000}`)).toBe(true);
  });
});
