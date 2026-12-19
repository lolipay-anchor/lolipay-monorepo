import 'reflect-metadata';
import { Controller, Global, Module, Post, UseInterceptors } from '@nestjs/common';
import { AnyFilesInterceptor, FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppConfigService } from './config/app-config.service';
import { configureHttp } from './http-setup';
import { SEP12_PUT_MULTIPART } from './kyc/sep12.controller';
import { UPLOAD_OPTS } from './order/order.controller';
import { SEP24_INTERACTIVE_LIMITS } from './sep24/sep24.controller';

@Controller()
class Stub {
  @Post('sep12') @UseInterceptors(AnyFilesInterceptor(SEP12_PUT_MULTIPART)) a() { return 'ok'; }
  @Post('sep24') @UseInterceptors(AnyFilesInterceptor(SEP24_INTERACTIVE_LIMITS)) b() { return 'ok'; }
  @Post('order') @UseInterceptors(FileInterceptor('file', UPLOAD_OPTS)) c() { return 'ok'; }
  @Post('json') d() { return 'ok'; }
}

describe('a multipart body that is not form-data', () => {
  let app: any;

  beforeAll(async () => {
    @Global()
    @Module({ providers: [{ provide: AppConfigService, useValue: { corsOrigins: [] } }], exports: [AppConfigService] })
    class ConfigStub {}
    const mod = await Test.createTestingModule({ imports: [ConfigStub], controllers: [Stub] }).compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const post = (path: string, type: string) =>
    request(app.getHttpServer()).post(path).set('content-type', type).send('--x--\r\n');

  it.each(['/sep12', '/sep24', '/order'])('multipart/mixed on %s answers 415, not 500', async (path) => {
    const res = await post(path, 'multipart/mixed; boundary=x');
    expect(res.status).toBe(415);
  });

  it.each(['/sep12', '/sep24', '/order'])('multipart/form-data on %s still reaches the route', async (path) => {
    const res = await post(path, 'multipart/form-data; boundary=x');
    expect(res.status).toBe(201);
  });

  it('a JSON request is not touched', async () => {
    const res = await request(app.getHttpServer()).post('/json').send({ a: 1 });
    expect(res.status).toBe(201);
  });
});
