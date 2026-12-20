import { Logger } from '@nestjs/common';
import { IndexerService } from './indexer.service';
import { withDefaultPosition } from './indexer-test-kit';

const TOPIC_TRADE_CREATED = 'AAAADwAAAA10cmFkZV9jcmVhdGVkAAAA';
const TOPIC_TRADE_ID = 'AAAADQAAACC/wTx2FfH6j+s3LiPFn43hIOgX8EfX3HT57X89mqxugw==';
const VALUE_EMPTY = 'AAAAEQAAAAEAAAAA';
const TRADE_ID = 'bfc13c7615f1fa8feb372e23c59f9fe120e817f047d7dc79f9ed7f3d9aac6e83';

describe('an event that fails and will be retried', () => {
  afterEach(() => jest.restoreAllMocks());

  it('names the order in the warning and still throws', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const order: any = { id: 'ord-77', tradeId: TRADE_ID, userAddress: 'GUSER', lpWallet: 'GLP', flow: 'TOP_UP', status: 'MATCHED', contractId: 'CXXX' };
    const prisma: any = { order: { findUnique: jest.fn().mockResolvedValue(order) } };
    const stellar: any = { getTradeStatusStrict: jest.fn().mockRejectedValue(new Error('rpc down')) };
    const cfg: any = { rpcUrl: 'x', escrowContractId: 'CXXX', escrowContractIdsExtra: [] };
    const svc: any = withDefaultPosition(new IndexerService(prisma, cfg, {} as any, stellar, {} as any) as any);

    await expect(
      svc.applyEvent({ id: 'e1', topic: [TOPIC_TRADE_CREATED, TOPIC_TRADE_ID], value: VALUE_EMPTY, contractId: 'CXXX' }),
    ).rejects.toThrow('rpc down');

    expect(warn.mock.calls.some((c) => String(c[0]).includes('order ord-77'))).toBe(true);
  });
});
