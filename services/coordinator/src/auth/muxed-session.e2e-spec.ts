import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Account, Keypair, MuxedAccount } from '@stellar/stellar-sdk';
import { createHash } from 'crypto';
import { bootAuthApp } from './auth-test-helpers';

describe('a muxed address cannot obtain an app session', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await bootAuthApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const muxedOf = (kp: Keypair) => new MuxedAccount(new Account(kp.publicKey(), '0'), '9').accountId();

  it('refuses a challenge for an M address and issues no nonce', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/challenge')
      .send({ address: muxedOf(Keypair.random()) });
    expect(res.status).toBe(400);
    expect(res.body.nonce).toBeUndefined();
  });

  it('refuses a verify for an M address at validation, with the nonce live and the signature valid for its base account, and issues no jwt', async () => {
    const kp = Keypair.random();
    const ch = await request(app.getHttpServer())
      .post('/auth/challenge')
      .send({ address: kp.publicKey() })
      .expect(201);
    const payload = Buffer.concat([
      Buffer.from('Stellar Signed Message:\n', 'utf8'),
      Buffer.from(ch.body.nonce, 'utf8'),
    ]);
    const signature = Buffer.from(kp.sign(createHash('sha256').update(payload).digest())).toString('base64');

    const res = await request(app.getHttpServer())
      .post('/auth/verify')
      .send({ address: muxedOf(kp), nonce: ch.body.nonce, signature });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.message)).toContain('address');
    expect(res.body.jwt).toBeUndefined();

    const accepted = await request(app.getHttpServer())
      .post('/auth/verify')
      .send({ address: kp.publicKey(), nonce: ch.body.nonce, signature });
    expect(accepted.status).toBe(201);
    expect(typeof accepted.body.jwt).toBe('string');
  });

  it('refuses a challenge for a G:memo address and issues no nonce', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/challenge')
      .send({ address: `${Keypair.random().publicKey()}:42` });
    expect(res.status).toBe(400);
    expect(res.body.nonce).toBeUndefined();
  });
});
