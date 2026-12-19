import { BadRequestException } from '@nestjs/common';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { AccountSignersService } from './account-signers.service';
import { Sep10Service } from './sep10.service';
import { fakeHorizon } from './horizon.fake';

const SERVER = Keypair.random();
const HOME_DOMAIN = 'lolipay.app';
const WEB_AUTH_DOMAIN = 'api.lolipay.app';

type Signer = { key: string; weight: number; type: string };

const horizon = (signers: Signer[], med: number) => fakeHorizon({ signers, med });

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

async function login(account: Keypair, ...signedWith: Keypair[]) {
  const svc = build();
  const xdr = svc.buildChallenge(account.publicKey(), {}).transaction;
  const tx = new Transaction(xdr, Networks.TESTNET);
  signedWith.forEach((k) => tx.sign(k));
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

  it('refuses a weight-0 key on an account where every signer has weight 0, as a bad challenge, not a server error', async () => {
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

  it('refuses a challenge that also carries a weight-0 key, even when the live signers clear a threshold above 0', async () => {
    const account = Keypair.random();
    const old = Keypair.random();
    const b = Keypair.random();
    const c = Keypair.random();
    horizon([ed(old, 0), ed(b, 1), ed(c, 1)], 2);

    await expect(login(account, old, b, c)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('admits the same account when only its live signers sign', async () => {
    const account = Keypair.random();
    const old = Keypair.random();
    const b = Keypair.random();
    const c = Keypair.random();
    horizon([ed(old, 0), ed(b, 1), ed(c, 1)], 2);

    await expect(login(account, b, c)).resolves.toBe('a-token');
  });
});
