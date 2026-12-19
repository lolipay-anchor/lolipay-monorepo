import { Test } from '@nestjs/testing';
import { INestApplication, NotFoundException } from '@nestjs/common';
import request from 'supertest';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { OrderProofService } from '../order/order-proof.service';
import { orderProofFor } from '../order/test-helpers';

const RESOLVER = 'GRESOLVER';
const ADMIN = 'GADMIN';

const draft = {
  id: 'order-1',
  tradeId: 't'.repeat(64),
  userAddress: 'GUSER',
  lpWallet: 'GLP',
  flow: 'WITHDRAW',
  rail: 'QRIS',
  usdcAmount: 1n,
  fiatAmount: 1n,
  fiatCurrency: 'IDR',
  rateSnapshot: '16000',
  platformFeeBps: 30,
  lpFeeBps: 120,
  status: 'RELEASED',
  payDeadline: 1n,
  confirmDeadline: 2n,
  disputeDeadline: 3n,
  expiresAt: new Date(0),
  createdAt: new Date(0),
  contractId: 'COLD',
  disputeAt: new Date(),
  disputeBy: 'user',
  disputeReason: 'WRONG_AMOUNT',
  disputeNote: 'second round draft',
  disputeEvidenceUrl: 'evidence/order-1-user-0b9f3c1e-6a47-4c0e-9d52-1f2a3b4c5d6e.jpg',
};

describe('a draft filed after a judged round', () => {
  let app: INestApplication;
  let role = 'admin';
  const admin = {
    listOrders: jest.fn().mockResolvedValue([draft]),
    config: jest.fn().mockResolvedValue({ postSettleDisputeWindowSecs: 0 }),
    currentEscrowId: jest.fn().mockReturnValue('CCURRENT'),
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        { provide: AdminService, useValue: admin },
        { provide: OrderProofService, useValue: {} },
      ],
    })
      .overrideGuard(require('@nestjs/passport').AuthGuard('jwt'))
      .useValue({
        canActivate: (ctx: any) => {
          ctx.switchToHttp().getRequest().user = { address: role === 'admin' ? ADMIN : RESOLVER, role };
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

  it('the admin list carries the draft to the admin', async () => {
    role = 'admin';
    const res = await request(app.getHttpServer()).get('/admin/orders').expect(200);
    expect(res.body[0].dispute_note).toBe('second round draft');
    expect(res.body[0].dispute_evidence_url).toBe(draft.disputeEvidenceUrl);
  });

  it('the admin list gives the resolver no draft', async () => {
    role = 'resolver';
    const res = await request(app.getHttpServer()).get('/admin/orders').expect(200);
    expect(res.body[0].dispute_note).toBeNull();
    expect(res.body[0].dispute_evidence_url).toBeNull();
    expect(res.body[0].dispute_by).toBeNull();
  });

  function fileRoute() {
    const prisma = {
      order: { findUnique: jest.fn().mockResolvedValue({ ...draft, lp: { stellarAddress: 'GLP', status: 'APPROVED' } }) },
    } as any;
    const stellar = { readEscrowResolver: jest.fn().mockResolvedValue(RESOLVER) } as any;
    const cfg = { adminAddresses: [ADMIN], escrowContractId: 'CCURRENT', platformWallet: 'GP', resolverAddress: RESOLVER } as any;
    return orderProofFor(prisma, stellar, cfg, {} as any);
  }

  it('the file route gives the admin the draft file', async () => {
    const out = await fileRoute().getDisputeEvidenceFile('order-1', ADMIN, 'admin');
    expect(out.key).toBe(draft.disputeEvidenceUrl);
  });

  it('the file route gives the resolver a 404 for the draft file', async () => {
    await expect(fileRoute().getDisputeEvidenceFile('order-1', RESOLVER, 'resolver')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
