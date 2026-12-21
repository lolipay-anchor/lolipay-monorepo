import { OrderService } from './order.service';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { makeUserReputationStub, orderStatusFor, orderTxFor } from './test-helpers';

function make(strict: () => Promise<any>) {
  const prisma = {} as any;
  const stellar = { getTradeStatusStrict: jest.fn().mockImplementation(strict) } as any;
  const cfg = { escrowContractId: 'CESCROW' } as any;
  const svc = new OrderService(
    prisma, stellar, { pickLp: jest.fn() } as any, cfg, { getEnabled: jest.fn() } as any,
    { notifyOrderStatus: jest.fn() } as any, new FakeObjectStorage() as any, makeUserReputationStub(),
    orderStatusFor(prisma, stellar, cfg), orderTxFor(prisma, stellar, cfg),
  );
  return { stellar, read: (order: any) => (svc as any).slashDeadlineFor(order) as Promise<number | null> };
}

const order = (over: Record<string, any> = {}) => ({ id: 'o1', tradeId: 'a'.repeat(64), contractId: 'CESCROW', resolution: 'released', ...over });

describe('slash_deadline served on the order page', () => {
  it('an order with no verdict makes no chain call', async () => {
    const h = make(async () => ({ status: 'RELEASED', slashDeadline: 5000n }));
    expect(await h.read(order({ resolution: null }))).toBeNull();
    expect(h.stellar.getTradeStatusStrict).not.toHaveBeenCalled();
  });

  it('a settled trade serves the chain deadline in seconds', async () => {
    const h = make(async () => ({ status: 'RELEASED', slashDeadline: 5000n }));
    expect(await h.read(order())).toBe(5000);
  });

  it.each([0n, undefined])('a deadline of %s is null', async (value) => {
    const h = make(async () => ({ status: 'RELEASED', slashDeadline: value }));
    expect(await h.read(order())).toBeNull();
  });

  it('a second dispute open on the order hides the deadline, because the next verdict can move it forward', async () => {
    const h = make(async () => ({ status: 'DISPUTED', slashDeadline: 5000n, resolverDeadline: 99n }));
    expect(await h.read(order())).toBeNull();
  });

  it('an unreadable chain is null', async () => {
    const h = make(async () => { throw new Error('rpc down'); });
    expect(await h.read(order())).toBeNull();
  });

  describe('a chain read that never answers', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('is given up after two seconds and the page gets null', async () => {
      const h = make(() => new Promise(() => undefined));
      const result = h.read(order());
      await jest.advanceTimersByTimeAsync(2000);
      expect(await result).toBeNull();
    });

    it('is still waited for at one second', async () => {
      let settle: (v: any) => void = () => undefined;
      const h = make(() => new Promise((resolve) => { settle = resolve; }));
      const result = h.read(order());
      await jest.advanceTimersByTimeAsync(1000);
      settle({ status: 'RELEASED', slashDeadline: 7n });
      expect(await result).toBe(7);
    });
  });
});
