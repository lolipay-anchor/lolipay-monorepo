import { Global, INestApplication, Module } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { Keypair } from '@stellar/stellar-sdk';
import request from 'supertest';
import { AppConfigService } from '../config/app-config.service';
import { configureHttp } from '../http-setup';
import { Sep12Controller } from './sep12.controller';
import { Sep12Service } from './sep12.service';

const account = Keypair.random().publicKey();
const stranger = Keypair.random().publicKey();

describe('put with multipart', () => {
  let app: INestApplication;
  const service = { put: jest.fn(), get: jest.fn() };

  beforeAll(async () => {
    @Global()
    @Module({ providers: [{ provide: AppConfigService, useValue: { corsOrigins: [] } }], exports: [AppConfigService] })
    class ConfigStub {}
    const mod = await Test.createTestingModule({
      imports: [ConfigStub],
      controllers: [Sep12Controller],
      providers: [{ provide: Sep12Service, useValue: service }],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate: (ctx: any) => {
          ctx.switchToHttp().getRequest().user = { address: account };
          return true;
        },
      })
      .compile();
    app = mod.createNestApplication({ bodyParser: false });
    configureHttp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    service.put.mockReset();
    service.put.mockResolvedValue({ id: account });
  });

  const put = () => request(app.getHttpServer()).put('/customer');

  it('put with multipart stores the text fields it carries', async () => {
    const res = await put().field('first_name', 'Ana').field('last_name', 'Budi').field('id', account);
    expect(res.status).toBe(202);
    expect(service.put).toHaveBeenCalledWith(account, { first_name: 'Ana', last_name: 'Budi' });
  });

  it('put with multipart and the id of somebody else answers 404 and writes nothing', async () => {
    const res = await put().field('id', stranger).field('first_name', 'Ana');
    expect(res.status).toBe(404);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and a field nobody named answers 400', async () => {
    const res = await put().field('callback', 'https://evil.example');
    expect(res.status).toBe(400);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and a file part answers 400', async () => {
    const res = await put().field('first_name', 'Ana').attach('photo_id_front', Buffer.from('x'), 'a.png');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('This endpoint takes no files');
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and a field over the size limit answers 400', async () => {
    const res = await put().field('first_name', 'x'.repeat(1025));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Field value too long - first_name');
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and more than 20 fields answers 400', async () => {
    let r = put();
    for (let i = 0; i < 21; i++) r = r.field(`f${i}`, '1');
    const res = await r;
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Too many fields');
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and a bracketed field name answers 400', async () => {
    const res = await put().field('first_name[0]', 'Ana');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Field name nesting too deep - first_name[0]');
    expect(service.put).not.toHaveBeenCalled();
  });

  it.each(['__proto__', 'constructor', 'prototype'])('put with multipart and a field named %s is dropped by the validation and pollutes nothing', async (name) => {
    const res = await put().field(name, stranger).field('first_name', 'Ana');
    expect(res.status).toBe(202);
    expect(service.put).toHaveBeenCalledWith(account, { first_name: 'Ana' });
    expect(({} as any).first_name).toBeUndefined();
    expect(({} as any).id).toBeUndefined();
  });

  const raw = (type: string, body: string) => put().set('content-type', type).send(body);
  const field = (name: string, value: string, type = '') =>
    `--x\r\nContent-Disposition: form-data; name="${name}"\r\n${type}\r\n${value}\r\n`;

  it('put with multipart whose header ends in a semicolon answers 415 and writes nothing', async () => {
    const res = await raw('multipart/form-data; boundary=x;', field('id', stranger) + field('first_name', 'Ana') + '--x--\r\n');
    expect(res.status).toBe(415);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and a field in a charset that cannot be read answers 415 and writes nothing', async () => {
    const res = await raw(
      'multipart/form-data; boundary=x',
      field('id', stranger, 'Content-Type: text/plain; charset=utf-16\r\n') + field('first_name', 'Ana') + '--x--\r\n',
    );
    expect(res.status).toBe(415);
    expect(service.put).not.toHaveBeenCalled();
  });

  it.each([
    'multipart/form-data; boundary=x;',
    'multipart/form-data; boundary=x; foo',
    'multipart/form-data; boundary=',
    'multipart/form-data; boundary=""',
    'multipart/form-data; boundary="x',
    'multipart/form-data; boundary=a/b',
    'multipart/form-data; boundary=----=_Part_1_2.3',
    'multipart/form-data;',
  ])('put with multipart header %s answers a refusal and writes nothing', async (type) => {
    const res = await raw(type, field('id', stranger) + field('first_name', 'Ana') + '--x--\r\n');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(service.put).not.toHaveBeenCalled();
  });

  const filePart = (disposition: string, type: string, content = 'bytes') =>
    `--x\r\nContent-Disposition: form-data; ${disposition}\r\nContent-Type: ${type}\r\n\r\n${content}\r\n`;

  it.each([
    ['an octet-stream part without a filename', filePart('name="first_name"', 'application/octet-stream'), 'This endpoint takes no files'],
    ['a file part with an empty filename', filePart('name="photo_id_front"; filename=""', 'image/png'), ['property photo_id_front should not exist']],
    ['an octet-stream part holding a stranger id', filePart('name="id"', 'application/octet-stream', stranger), 'This endpoint takes no files'],
    ['an octet-stream part with an unknown name', filePart('name="callback"', 'application/octet-stream'), 'This endpoint takes no files'],
    ['a file part whose filename is a slash', filePart('name="photo_id_front"; filename="/"', 'image/png'), 'This endpoint takes no files'],
  ])('put with multipart and %s answers 400 and writes nothing', async (_label, part, message) => {
    const res = await raw('multipart/form-data; boundary=x', field('first_name', 'Ana') + part + '--x--\r\n');
    expect(res.status).toBe(400);
    expect(res.body.message).toEqual(message);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart whose boundary has spaces around the equals sign answers 400, not 500', async () => {
    const res = await raw('multipart/form-data; boundary = x', field('first_name', 'Ana') + '--x--\r\n');
    expect(res.status).toBe(400);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with multipart and no fields at all is read as an empty form', async () => {
    const res = await raw('multipart/form-data; boundary=x', '--x--\r\n');
    expect(res.status).toBe(202);
  });

  it('put with a body of a type this endpoint does not read answers 415 and writes nothing', async () => {
    const res = await put().set('content-type', 'text/plain').send('first_name=Ana');
    expect(res.status).toBe(415);
    expect(service.put).not.toHaveBeenCalled();
  });

  it('put with JSON and put with a URL-encoded form still answer 202', async () => {
    const json = await put().send({ first_name: 'Ana' });
    const form = await put().type('form').send({ first_name: 'Ana' });
    expect([json.status, form.status]).toEqual([202, 202]);
  });
});
