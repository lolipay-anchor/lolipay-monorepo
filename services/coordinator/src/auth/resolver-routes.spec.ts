import { Test } from '@nestjs/testing';
import { ExecutionContext, INestApplication } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Reflector } from '@nestjs/core';
import request from 'supertest';
import { OrderController } from '../order/order.controller';
import { OrderService } from '../order/order.service';
import { OrderTxService } from '../order/order-tx.service';
import { OrderProofService } from '../order/order-proof.service';
import { ObjectStorageService } from '../storage/object-storage.service';
import { AdminController } from '../admin/admin.controller';
import { AdminService } from '../admin/admin.service';
import { AppConfigService } from '../config/app-config.service';
import { RolesGuard } from './roles.guard';

const ID = '00000000-0000-4000-8000-000000000000';

async function boot(resolverAddress: string | undefined) {
  const tx = {
    buildResolveTx: jest.fn().mockResolvedValue({ xdr: 'x' }),
    buildSlashTx: jest.fn().mockResolvedValue({ xdr: 'x' }),
    buildRaiseDisputeTx: jest.fn().mockResolvedValue({ xdr: 'x' }),
    orderForSlashState: jest.fn().mockResolvedValue({ tradeId: 't', usdcAmount: 1n, contractId: null }),
    slashState: jest.fn().mockResolvedValue({ tradeAmount: 1n, recovered: 0n, remaining: 1n, deadline: null, liabilityEstablished: true }),
    stakingContractId: jest.fn().mockReturnValue('CSTAKING'),
  };
  const orders = { getOrder: jest.fn().mockResolvedValue({}), postDispute: jest.fn() };
  const proofs = {
    getProofFile: jest.fn().mockRejectedValue(new Error('stop')),
    getDisputeEvidenceFile: jest.fn().mockRejectedValue(new Error('stop')),
  };
  const admin = {
    attestFiatPaid: jest.fn(),
    config: jest.fn().mockResolvedValue({ id: 1 }),
    setStatus: jest.fn(),
    listOrders: jest.fn().mockResolvedValue([]),
    currentEscrowId: jest.fn().mockReturnValue('CCURRENT'),
    getOrderRisk: jest.fn(),
  };
  const mod = await Test.createTestingModule({
    controllers: [OrderController, AdminController],
    providers: [
      { provide: OrderService, useValue: orders },
      { provide: OrderTxService, useValue: tx },
      { provide: OrderProofService, useValue: proofs },
      { provide: ObjectStorageService, useValue: {} },
      { provide: AdminService, useValue: admin },
      { provide: AppConfigService, useValue: { resolverAddress } },
      Reflector,
      RolesGuard,
    ],
  })
    .overrideGuard(AuthGuard('jwt'))
    .useValue({
      canActivate: (ctx: ExecutionContext) => {
        const req = ctx.switchToHttp().getRequest();
        req.user = { address: 'GCALLER', role: req.headers['x-role'] };
        return true;
      },
    })
    .compile();
  const app: INestApplication = mod.createNestApplication();
  await app.init();
  return { app, tx, orders, admin, proofs };
}

const as = (app: INestApplication, role: string) => ({
  get: (url: string) => request(app.getHttpServer()).get(url).set('x-role', role),
  post: (url: string) => request(app.getHttpServer()).post(url).set('x-role', role).send({}),
  patch: (url: string) => request(app.getHttpServer()).patch(url).set('x-role', role).send({}),
});

describe('through the real guard, with RESOLVER_ADDRESS set', () => {
  let h: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { h = await boot('GRESOLVER'); });
  afterAll(() => h.app.close());
  beforeEach(() => jest.clearAllMocks());

  it('refuses a slash with no, negative or non-numeric expected_recovered, before any service runs', async () => {
    for (const q of ['', '&expected_recovered=', '&expected_recovered=-1', '&expected_recovered=abc', '&expected_recovered=1.5', '&expected_recovered=1e3']) {
      const res = await as(h.app, 'resolver').get(`/orders/${ID}/tx/slash?amount=1${q}`).expect(400);
      expect(res.body.message).toBe('This page is out of date, so nothing was sent. Reload it, then check how much has already been recovered before you press Recover. If you see this again after reloading, the console is still being updated. Try again in a few minutes.');
    }
    expect(h.tx.buildSlashTx).not.toHaveBeenCalled();
  });

  it('hands the figure the page saw to the service as a bigint', async () => {
    await as(h.app, 'resolver').get(`/orders/${ID}/tx/slash?amount=1&expected_recovered=40`).expect(200);
    expect(h.tx.buildSlashTx).toHaveBeenCalledWith(ID, 'GCALLER', 1n, 'resolver', 40n);
  });

  it('gives the resolver the verdict routes and admin/me', async () => {
    await as(h.app, 'resolver').get(`/orders/${ID}/tx/resolve?outcome=refund`).expect(200);
    await as(h.app, 'resolver').get(`/orders/${ID}/tx/slash?amount=1&expected_recovered=0`).expect(200);
    expect(h.tx.buildSlashTx).toHaveBeenCalledWith(ID, 'GCALLER', 1n, 'resolver', 0n);
    await as(h.app, 'resolver').get(`/orders/${ID}/slash-state`).expect(200);
    const me = await as(h.app, 'resolver').get('/admin/me').expect(200);
    expect(me.body).toEqual({ role: 'resolver' });
    await as(h.app, 'resolver').get('/admin/orders').expect(200);
    expect(h.admin.listOrders.mock.calls[0][2]).toEqual({ address: 'GCALLER', role: 'resolver' });
  });

  it('hands the controller-level caller, role included, to every service that checks the chain', async () => {
    const who = { address: 'GCALLER', role: 'resolver' };
    await as(h.app, 'resolver').get(`/orders/${ID}/slash-state`);
    expect(h.tx.orderForSlashState).toHaveBeenCalledWith(ID, who);
    await as(h.app, 'resolver').get(`/orders/${ID}/proof`);
    expect(h.proofs.getProofFile).toHaveBeenCalledWith(ID, 'GCALLER', 'resolver');
    await as(h.app, 'resolver').get(`/orders/${ID}/dispute-evidence`);
    expect(h.proofs.getDisputeEvidenceFile).toHaveBeenCalledWith(ID, 'GCALLER', 'resolver', undefined);
    await as(h.app, 'resolver').get(`/admin/orders/${ID}/risk`);
    expect(h.admin.getOrderRisk).toHaveBeenCalledWith(ID, who);
  });

  it('still lets the resolver raise a dispute', async () => {
    await as(h.app, 'resolver').get(`/orders/${ID}/tx/raise-dispute`).expect(200);
    expect(h.tx.buildRaiseDisputeTx).toHaveBeenCalledWith(ID, 'GCALLER');
  });

  it('refuses the resolver on attest, config and provider approval, before any service runs', async () => {
    await as(h.app, 'resolver').post(`/admin/orders/${ID}/attest`).expect(403);
    await as(h.app, 'resolver').get('/admin/config').expect(403);
    await as(h.app, 'resolver').patch('/admin/config').expect(403);
    await as(h.app, 'resolver').post(`/admin/lps/${ID}/approve`).expect(403);
    expect(h.admin.attestFiatPaid).not.toHaveBeenCalled();
    expect(h.admin.setStatus).not.toHaveBeenCalled();
    expect(h.admin.config).not.toHaveBeenCalled();
  });

  it('refuses the resolver on the routes the table does not give it', async () => {
    await as(h.app, 'resolver').get(`/orders/${ID}`).expect(403);
    await as(h.app, 'resolver').post(`/orders/${ID}/dispute`).expect(403);
    expect(h.orders.getOrder).not.toHaveBeenCalled();
    expect(h.orders.postDispute).not.toHaveBeenCalled();
  });

  it('refuses the console admin on both verdict routes, and still lets it attest', async () => {
    await as(h.app, 'admin').get(`/orders/${ID}/tx/resolve?outcome=refund`).expect(403);
    await as(h.app, 'admin').get(`/orders/${ID}/tx/slash?amount=1&expected_recovered=0`).expect(403);
    expect(h.tx.buildResolveTx).not.toHaveBeenCalled();
    expect(h.tx.buildSlashTx).not.toHaveBeenCalled();
    await as(h.app, 'admin').post(`/admin/orders/${ID}/attest`).expect(200);
  });
});

describe('through the real guard, with RESOLVER_ADDRESS unset', () => {
  let h: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => { h = await boot(undefined); });
  afterAll(() => h.app.close());

  it('keeps the console admin on both verdict routes, as today', async () => {
    await as(h.app, 'admin').get(`/orders/${ID}/tx/resolve?outcome=refund`).expect(200);
    await as(h.app, 'admin').get(`/orders/${ID}/tx/slash?amount=1&expected_recovered=0`).expect(200);
  });

  it('still answers admin/me for the admin', async () => {
    const me = await as(h.app, 'admin').get('/admin/me').expect(200);
    expect(me.body).toEqual({ role: 'admin' });
  });
});
