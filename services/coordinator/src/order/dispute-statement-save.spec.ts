import { ConflictException } from '@nestjs/common';
import { FakeObjectStorage } from '../storage/object-storage.fake';
import { orderProofFor } from './test-helpers';
import { STATEMENT_ALREADY_SAVED, STATEMENT_ANOTHER_ROUND, STATEMENT_UNCONFIRMED } from './dispute-statement.sentences';

const USER = 'GUSER';
const LP = 'GLP';
const RAISED = Math.floor(Date.now() / 1000) - 600;
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16, 0)]);

function make(rowOver: Record<string, any>, writeCount: number, after?: Record<string, any>) {
  const row: any = {
    id: 'order-1', tradeId: 'c'.repeat(64), contractId: 'CESCROW', userAddress: USER, status: 'DISPUTED',
    disputeAt: new Date(RAISED * 1000), disputeUserStatement: null, disputeLpStatement: null,
    lp: { id: 'lp-1', stellarAddress: LP }, ...rowOver,
  };
  const prisma = {
    order: {
      findUnique: jest.fn().mockResolvedValueOnce(row).mockResolvedValue({ ...row, ...after }),
      updateMany: jest.fn().mockResolvedValue({ count: writeCount }),
    },
  } as any;
  const stellar = {
    getTradeStatusStrict: jest.fn().mockResolvedValue({ status: 'DISPUTED', settledAt: 0, resolverDeadline: BigInt(RAISED + 86_400) }),
  } as any;
  const storage = new FakeObjectStorage();
  const proof = orderProofFor(prisma, stellar, { escrowContractId: 'CESCROW' }, storage);
  return { proof, prisma, storage };
}

describe('saving a statement', () => {
  it('a row with no dispute time takes the chain time in the same write, so it is not left unreadable by the resolver', async () => {
    const h = make({ disputeAt: null }, 1);
    await h.proof.saveDisputeStatement('order-1', LP, ' my side ', undefined);
    const call = h.prisma.order.updateMany.mock.calls[0][0];
    expect(call.where.OR).toEqual([{ disputeAt: null }, { disputeAt: new Date(RAISED * 1000) }]);
    expect(call.data.disputeAt).toEqual(new Date(RAISED * 1000));
    expect(call.data.disputeLpStatement).toBe('my side');
  });

  it('a row with its dispute time keeps it and does not rewrite it', async () => {
    const h = make({}, 1);
    await h.proof.saveDisputeStatement('order-1', USER, 'my side', undefined);
    expect(h.prisma.order.updateMany.mock.calls[0][0].data).not.toHaveProperty('disputeAt');
  });

  it('a file that cannot be removed after a lost write still answers 409 with the saved sentence', async () => {
    const h = make({}, 0, { disputeLpStatement: 'already' });
    jest.spyOn(h.storage, 'removeObject').mockRejectedValue(new Error('storage down'));
    const err: any = await h.proof
      .saveDisputeStatement('order-1', LP, 'second', { buffer: JPG, mimetype: 'image/jpeg', size: JPG.length } as any)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toBe(STATEMENT_ALREADY_SAVED('order-1'));
  });

  it('the unconfirmed sentence is still the one for a chain without its dispute time', async () => {
    const h = make({}, 1);
    (h.proof as any).chain.getTradeStatusStrict.mockResolvedValue({ status: 'DISPUTED', settledAt: 0 });
    const err: any = await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined).catch((e: unknown) => e);
    expect(err.message).toBe(STATEMENT_UNCONFIRMED('order-1'));
  });
});

describe('the round clock on a saved statement', () => {
  const chainWith = (resolverAt: number) => ({ status: 'DISPUTED', settledAt: 0, resolverDeadline: BigInt(resolverAt) });

  it('a chain dispute time more than a minute after the row time is refused as unconfirmed and nothing is written', async () => {
    const h = make({}, 1);
    (h.proof as any).chain.getTradeStatusStrict.mockResolvedValue(chainWith(RAISED + 61 + 86_400));
    const err: any = await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined).catch((e: unknown) => e);
    expect(err.message).toBe(STATEMENT_UNCONFIRMED('order-1'));
    expect(h.prisma.order.updateMany).not.toHaveBeenCalled();
  });

  it('exactly a minute apart is the same round and is written', async () => {
    const h = make({}, 1);
    (h.proof as any).chain.getTradeStatusStrict.mockResolvedValue(chainWith(RAISED + 60 + 86_400));
    await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined);
    expect(h.prisma.order.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('two sides saving at once on a row with no dispute time', () => {
  it('the write accepts a row already stamped with this round time, so both sides save', async () => {
    const h = make({ disputeAt: null }, 1);
    await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined);
    const where = h.prisma.order.updateMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ disputeAt: null }, { disputeAt: new Date(RAISED * 1000) }]);
    expect(where).not.toHaveProperty('disputeAt');
  });

  it('a second send from the same side after the round time was stamped is already saved, not another round', async () => {
    const h = make({ disputeAt: null }, 0, { disputeAt: new Date(RAISED * 1000), disputeLpStatement: 'theirs' });
    const err: any = await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toBe(STATEMENT_ALREADY_SAVED('order-1'));
  });

  it('losing the write because the round moved to a different time, with the caller slot already filled in it, is another round', async () => {
    const h = make({ disputeAt: null }, 0, { disputeAt: new Date((RAISED + 7200) * 1000), disputeLpStatement: 'new round words' });
    const err: any = await h.proof.saveDisputeStatement('order-1', LP, 'x', undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.message).toBe(STATEMENT_ANOTHER_ROUND);
  });
});
