import { BadRequestException } from '@nestjs/common';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { AccountSignersService } from './account-signers.service';
import { Sep10Service } from './sep10.service';

const SERVER = Keypair.random();
const HOME_DOMAIN = 'lolipay.app';
const WEB_AUTH_DOMAIN = 'api.lolipay.app';

type Signer = { key: string; weight: number; type: string };

function horizon(signers: Signer[], med: number) {
  global.fetch = jest.fn(async (url: any) => {
    const path = new URL(String(url)).pathname;
    if (path === '/') {
      return { status: 200, ok: true, json: async () => ({ network_passphrase: Networks.TESTNET }) } as any;
    }
    return {
      status: 200,
      ok: true,
      json: async () => ({ signers, thresholds: { low_threshold: 0, med_threshold: med, high_threshold: 0 } }),
    } as any;
  }) as any;
}

function build() {
  const cfg = {
    sep10SigningKey: SERVER.secret(),
    anchorHomeDomain: HOME_DOMAIN,
    sep10WebAuthDomain: WEB_AUTH_DOMAIN,
    networkPassphrase: Networks.TESTNET,
    horizonUrl: 'https://horizon.example',
    jwtTtl: 900,
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
  } as any;
  const people = {
    proveWallet: jest.fn().mockResolvedValue({ id: 'p' }),
    lookupPerson: jest.fn().mockResolvedValue({ id: 'p' }),
  };
  const jwt = { signAsync: jest.fn().mockResolvedValue('a-token') };
  const consumed = { consume: jest.fn().mockResolvedValue(true) };
  return new Sep10Service(cfg, new AccountSignersService(cfg), people as any, jwt as any, consumed as any);
}

async function login(account: Keypair, signedWith: Keypair) {
  const svc = build();
  const xdr = svc.buildChallenge(account.publicKey(), {}).transaction;
  const tx = new Transaction(xdr, Networks.TESTNET);
  tx.sign(signedWith);
  return svc.issueToken(tx.toXdr());
}

const ed = (kp: Keypair, weight: number): Signer => ({ key: kp.publicKey(), weight, type: 'ed25519_public_key' });

describe('a revoked key never logs in, whatever the thresholds', () => {
  it('refuses the old master key at weight 0 when the medium threshold is 0', async () => {
    const old = Keypair.random();
    const replacement = Keypair.random();
    horizon([ed(old, 0), ed(replacement, 1)], 0);

    await expect(login(old, old)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a weight-0 key on an account where every signer has weight 0, with the normal refusal', async () => {
    const old = Keypair.random();
    horizon([ed(old, 0)], 0);

    await expect(login(old, old)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a key that is not a signer at all when the medium threshold is 0', async () => {
    const owner = Keypair.random();
    const stranger = Keypair.random();
    horizon([ed(owner, 1)], 0);

    await expect(login(owner, stranger)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('still admits a live signer when the medium threshold is 0', async () => {
    const live = Keypair.random();
    const old = Keypair.random();
    horizon([ed(old, 0), ed(live, 1)], 0);

    await expect(login(live, live)).resolves.toBe('a-token');
  });
});
