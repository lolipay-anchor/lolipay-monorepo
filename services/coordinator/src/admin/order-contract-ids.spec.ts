import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { OrderController } from '../order/order.controller';
import { OrderService } from '../order/order.service';
import { OrderTxService } from '../order/order-tx.service';
import { OrderProofService } from '../order/order-proof.service';
import { ObjectStorageService } from '../storage/object-storage.service';

const row = (contractId: string | null) => ({
  id: 'o',
  tradeId: 't'.repeat(64),
  userAddress: 'GUSER',
  lpWallet: 'GLP',
  flow: 'DEPOSIT',
  rail: 'QRIS',
  usdcAmount: 1n,
  fiatAmount: 1n,
  fiatCurrency: 'IDR',
  rateSnapshot: '16000',
  platformFeeBps: 30,
  lpFeeBps: 120,
  status: 'DISPUTED',
  payDeadline: 1n,
  confirmDeadline: 2n,
  disputeDeadline: 3n,
  expiresAt: new Date(0),
  createdAt: new Date(0),
  contractId,
});

describe('the contract ids the console is given', () => {
  let app: INestApplication;
  const admin = {
    listOrders: jest.fn(),
    config: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 0 }),
    currentEscrowId: jest.fn().mockReturnValue('CCURRENT'),
  };
  const tx = {
    orderForSlashState: jest.fn().mockResolvedValue({}),
    slashState: jest.fn().mockResolvedValue({ tradeAmount: 1n, recovered: 0n, remaining: 1n, deadline: null, liabilityEstablished: true }),
    stakingContractId: jest.fn().mockReturnValue('CSTAKING'),
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [AdminController, OrderController],
      providers: [
        { provide: AdminService, useValue: admin },
        { provide: OrderService, useValue: {} },
        { provide: OrderTxService, useValue: tx },
        { provide: OrderProofService, useValue: {} },
        { provide: ObjectStorageService, useValue: {} },
      ],
    })
      .overrideGuard(require('@nestjs/passport').AuthGuard('jwt'))
      .useValue({
        canActivate: (ctx: any) => {
          ctx.switchToHttp().getRequest().user = { address: 'GADMIN', role: 'admin' };
          return true;
        },
      })
      .overrideGuard(require('../auth/roles.guard').RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  it.each([
    ['the current escrow', 'CCURRENT'],
    ['an older escrow', 'COLD'],
    ['no contract yet (null stays null)', null],
  ])('the admin order list carries contract_id for an order of %s, beside the current escrow id', async (_n, id) => {
    admin.listOrders.mockResolvedValue([row(id)]);
    const res = await request(app.getHttpServer()).get('/admin/orders').expect(200);
    expect(res.body[0].contract_id).toBe(id);
    expect(res.body[0].current_escrow_contract_id).toBe('CCURRENT');
  });

  it('slash-state carries the staking contract id', async () => {
    const res = await request(app.getHttpServer()).get('/orders/o/slash-state').expect(200);
    expect(res.body.staking_contract_id).toBe('CSTAKING');
  });

  it('the order payload a user, provider or wallet receives gains neither field', () => {
    const { serializeOrderBase } = require('../order/order.serialize');
    const out = serializeOrderBase(row('COLD'), null);
    expect(out).not.toHaveProperty('contract_id');
    expect(out).not.toHaveProperty('current_escrow_contract_id');
  });
});
