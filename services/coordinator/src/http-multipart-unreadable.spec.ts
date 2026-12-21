import 'reflect-metadata';
import { CanActivate, Global, Module } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppConfigService } from './config/app-config.service';
import { configureHttp } from './http-setup';
import { OrderController } from './order/order.controller';
import { STATEMENT_TOO_LONG } from './order/dispute-statement.sentences';
import { RolesGuard } from './auth/roles.guard';
import { Sep24Controller } from './sep24/sep24.controller';
import { Sep24AuthGuard } from './sep24/sep24-auth.guard';

const allow: CanActivate = {
  canActivate: (ctx) => {
    ctx.switchToHttp().getRequest().user = { address: 'GTEST', role: 'lp' };
    return true;
  },
};

describe('a multipart header the parser cannot read', () => {
  let app: any;

  beforeAll(async () => {
    @Global()
    @Module({ providers: [{ provide: AppConfigService, useValue: { corsOrigins: [] } }], exports: [AppConfigService] })
    class ConfigStub {}
    const mod = await Test.createTestingModule({ imports: [ConfigStub], controllers: [OrderController, Sep24Controller] })
      .useMocker(() => ({}))
      .overrideGuard(AuthGuard('jwt')).useValue(allow)
      .overrideGuard(RolesGuard).useValue(allow)
      .overrideGuard(Sep24AuthGuard).useValue(allow)
      .compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const body = '--x\r\nContent-Disposition: form-data; name="a"\r\n\r\n1\r\n--x--\r\n';
  const twoFiles =
    '--x\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\nContent-Type: image/png\r\n\r\nA\r\n' +
    '--x\r\nContent-Disposition: form-data; name="file"; filename="b.png"\r\nContent-Type: image/png\r\n\r\nB\r\n--x--\r\n';

  it.each([
    '/orders/o1/proof',
    '/orders/o1/dispute-evidence',
    '/orders/o1/dispute-statement',
    '/sep24/transactions/deposit/interactive',
    '/sep24/transactions/withdraw/interactive',
  ])('%s answers 400 for a boundary with spaces around the equals sign, not 500', async (path) => {
    const res = await request(app.getHttpServer()).post(path).set('content-type', 'multipart/form-data; boundary = x').send(body);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('this multipart header cannot be read');
  });

  it.each(['/orders/o1/proof', '/orders/o1/dispute-evidence', '/orders/o1/dispute-statement'])('%s keeps its own message for a second file', async (path) => {
    const res = await request(app.getHttpServer()).post(path).set('content-type', 'multipart/form-data; boundary=x').send(twoFiles);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Too many files');
  });

  it('a statement note too long for the form parser is answered with the 500-character sentence', async () => {
    const note = `--x\r\nContent-Disposition: form-data; name="note"\r\n\r\n${'a'.repeat(5000)}\r\n--x--\r\n`;
    const res = await request(app.getHttpServer()).post('/orders/o1/dispute-statement').set('content-type', 'multipart/form-data; boundary=x').send(note);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(STATEMENT_TOO_LONG);
  });
});
