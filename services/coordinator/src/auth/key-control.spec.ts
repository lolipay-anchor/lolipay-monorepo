import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { AuthService } from './auth.service';
import { ACCOUNT_NOT_READABLE, AccountSignersService, KEY_CANNOT_SIGN_ALONE } from '../sep10/account-signers.service';
import { ed25519, fakeHorizon } from '../sep10/horizon.fake';

function signSep53(kp: Keypair, challenge: string): string {
  const payload = Buffer.concat([
    Buffer.from('Stellar Signed Message:\n', 'utf8'),
    Buffer.from(challenge, 'utf8'),
  ]);
  return Buffer.from(kp.sign(createHash('sha256').update(payload).digest())).toString('base64');
}

function stage(admin: Keypair) {
  const cfg = {
    challengeTtl: 300,
    jwtTtl: 900,
    jwtSecret: 'a'.repeat(32),
    jwtIssuer: 'https://lolipay.app',
    jwtAudience: 'lolipay-app',
    adminAddresses: [admin.publicKey()],
    horizonUrl: 'https://horizon.example',
    networkPassphrase: Networks.TESTNET,
  } as any;
  const jwt = { signAsync: jest.fn().mockResolvedValue('jwt-token') } as any;
  const prisma = {
    walletLink: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE' }) },
    lp: { findUnique: jest.fn().mockResolvedValue(null) },
  } as any;
  const people = { proveWallet: jest.fn().mockResolvedValue({ id: 'p' }) };
  const consumed = { consume: jest.fn().mockResolvedValue(true) };
  const svc = new AuthService(jwt, cfg, prisma, people as any, consumed as any, new AccountSignersService(cfg));
  return { svc, jwt, people, consumed };
}

async function login(s: ReturnType<typeof stage>, kp: Keypair) {
  const challenge = s.svc.issueChallenge(kp.publicKey());
  return s.svc.verify(kp.publicKey(), challenge, signSep53(kp, challenge));
}

describe('POST /auth/verify asks the chain whether the key still controls the account', () => {
  it('refuses a revoked admin key with no token, and leaves the challenge unspent', async () => {
    const admin = Keypair.random();
    const s = stage(admin);
    fakeHorizon({ signers: [ed25519(admin.publicKey(), 0), ed25519(Keypair.random().publicKey(), 1)], med: 0 });

    const refused = login(s, admin);

    await expect(refused).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(refused).rejects.toThrow(KEY_CANNOT_SIGN_ALONE);
    expect(s.consumed.consume).not.toHaveBeenCalled();
    expect(s.people.proveWallet).not.toHaveBeenCalled();
    expect(s.jwt.signAsync).not.toHaveBeenCalled();
  });

  it('admits an account that is not on chain yet', async () => {
    const kp = Keypair.random();
    const s = stage(Keypair.random());
    fakeHorizon('absent');

    await expect(login(s, kp)).resolves.toBe('jwt-token');
  });

  it('admits an ordinary wallet whose own key is a live signer', async () => {
    const kp = Keypair.random();
    const s = stage(Keypair.random());
    fakeHorizon({ signers: [ed25519(kp.publicKey(), 1)], med: 0 });

    await expect(login(s, kp)).resolves.toBe('jwt-token');
  });

  it('answers 503 and spends nothing when the chain cannot be read', async () => {
    const kp = Keypair.random();
    const s = stage(Keypair.random());
    fakeHorizon('down');

    await expect(login(s, kp)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(s.consumed.consume).not.toHaveBeenCalled();
    expect(s.jwt.signAsync).not.toHaveBeenCalled();
  });

  it('refuses a live signer whose weight is below the medium threshold, as SEP-10 does', async () => {
    const kp = Keypair.random();
    const s = stage(Keypair.random());
    fakeHorizon({ signers: [ed25519(kp.publicKey(), 1)], med: 2 });

    const refused = login(s, kp);

    await expect(refused).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(refused).rejects.toThrow(KEY_CANNOT_SIGN_ALONE);
    expect(s.consumed.consume).not.toHaveBeenCalled();
  });

  it('admits a signer of weight 1 when the medium threshold is 0, and one that meets a threshold of 2', async () => {
    for (const [weight, med] of [[1, 0], [2, 2]]) {
      const kp = Keypair.random();
      const s = stage(Keypair.random());
      fakeHorizon({ signers: [ed25519(kp.publicKey(), weight)], med });

      await expect(login(s, kp)).resolves.toBe('jwt-token');
    }
  });

  it('never reads the network when the signature is bad', async () => {
    const kp = Keypair.random();
    const s = stage(Keypair.random());
    fakeHorizon({ signers: [ed25519(kp.publicKey(), 1)], med: 0 });
    const challenge = s.svc.issueChallenge(kp.publicKey());

    await expect(s.svc.verify(kp.publicKey(), challenge, signSep53(Keypair.random(), challenge))).rejects.toThrow(
      'bad signature',
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('gives the unreadable-account sentence when the chain cannot be read', async () => {
    const s = stage(Keypair.random());
    fakeHorizon('down');

    await expect(login(s, Keypair.random())).rejects.toThrow(ACCOUNT_NOT_READABLE);
  });
});
