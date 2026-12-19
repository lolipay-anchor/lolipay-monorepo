import { unfundedSignerRead } from '../sep10/horizon.fake';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { AuthService } from '../auth/auth.service';
import { PersonService, WALLET_CAP } from './person.service';

function signSep53(kp: Keypair, challenge: string): string {
  const payload = Buffer.concat([
    Buffer.from('Stellar Signed Message:\n', 'utf8'),
    Buffer.from(challenge, 'utf8'),
  ]);
  const hash = createHash('sha256').update(payload).digest();
  return Buffer.from(kp.sign(hash)).toString('base64');
}

function makePrisma() {
  const links = new Map<string, any>();
  const challenges = new Map<string, any>();
  const lps = new Map<string, any>();
  const lpUpdateMany = async ({ where, data }: any) => {
    const hit = [...lps.values()].filter(
      (l) => l.stellarAddress === where.stellarAddress && l.personId === where.personId,
    );
    hit.forEach((l) => lps.set(l.stellarAddress, { ...l, ...data }));
    return { count: hit.length };
  };
  const txLpUpdateMany = jest.fn(lpUpdateMany);

  const client: any = {
    person: {
      create: jest.fn(async () => ({ id: 'person-new' })),
    },
    lp: { updateMany: jest.fn(lpUpdateMany) },
    walletLink: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const l = links.get(where.stellarAddress);
        if (!l) return null;
        return include?.person ? { ...l, person: { id: l.personId } } : l;
      }),
      count: jest.fn(async ({ where }: any) =>
        [...links.values()].filter(
          (l) => l.personId === where.personId && l.status === where.status,
        ).length,
      ),
      create: jest.fn(async ({ data }: any) => {
        if (links.has(data.stellarAddress)) {
          const e: any = new Error('Unique constraint failed');
          e.code = 'P2002';
          throw e;
        }
        const row = { status: 'ACTIVE', ...data };
        links.set(row.stellarAddress, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = { ...links.get(where.stellarAddress), ...data };
        links.set(where.stellarAddress, row);
        return row;
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = [...links.values()].filter(
          (l) =>
            l.stellarAddress === where.stellarAddress &&
            l.personId === where.personId &&
            (where.status ? l.status === where.status : true),
        );
        hit.forEach((l) => links.set(l.stellarAddress, { ...l, ...data }));
        return { count: hit.length };
      }),
    },
    walletLinkChallenge: {
      create: jest.fn(async ({ data }: any) => {
        challenges.set(data.nonce, { ...data });
        return data;
      }),
      findUnique: jest.fn(async ({ where }: any) => challenges.get(where.nonce) ?? null),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = challenges.get(where.nonce);
        if (!row || row.consumedAt !== null) return { count: 0 };
        challenges.set(where.nonce, { ...row, ...data });
        return { count: 1 };
      }),
    },
  };
  client.$executeRaw = jest.fn(async () => 0);
  client.$transaction = jest.fn(async (cb: any) => cb({ ...client, lp: { updateMany: txLpUpdateMany } }));
  return { client, links, challenges, lps, txLpUpdateMany };
}

function seedLink(links: Map<string, any>, address: string, personId: string, status = 'ACTIVE') {
  links.set(address, { stellarAddress: address, personId, authMethod: 'SEP53', status });
}

const PERSON_A = 'person-a';
const CALLER_A = 'GCALLERA';
const PERSON_B = 'person-b';
const CALLER_B = 'GCALLERB';

async function proofFor(caller: string, kp: Keypair, svcRef?: PersonService) {
  const challenge = await (svcRef as PersonService).issueLinkChallenge(caller, kp.publicKey());
  return { challenge, signature: signSep53(kp, challenge) };
}

describe('PersonService wallet linking demands a fresh, single-use proof', () => {
  let prisma: any;
  let links: Map<string, any>;
  let lps: Map<string, any>;
  let txLp: jest.Mock;
  let svc: PersonService;
  let kp: Keypair;

  beforeEach(() => {
    const made = makePrisma();
    prisma = made.client;
    links = made.links;
    lps = made.lps;
    txLp = made.txLpUpdateMany;
    svc = new PersonService(prisma);
    kp = Keypair.random();
    seedLink(links, CALLER_A, PERSON_A);
    seedLink(links, CALLER_B, PERSON_B);
  });

  it('refuses a link with no valid signature from the address', async () => {
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), { challenge, signature: 'not-a-signature' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.walletLink.create).not.toHaveBeenCalled();
  });

  it('refuses a login challenge presented as a link proof', async () => {
    const auth = new AuthService(
      { signAsync: jest.fn() } as any,
      { challengeTtl: 300, jwtTtl: 900, jwtSecret: 'a'.repeat(32), adminAddresses: [] } as any,
      { lp: { findUnique: jest.fn() } } as any,
      { proveWallet: jest.fn().mockResolvedValue({ id: 'person-test' }) } as any,
      { consume: jest.fn().mockResolvedValue(true) } as any,
      unfundedSignerRead(),
    );
    const login = auth.issueChallenge(kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), {
        challenge: login,
        signature: signSep53(kp, login),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.walletLink.create).not.toHaveBeenCalled();
  });

  it('links when the signature comes from the address and the challenge is ours', async () => {
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    const link = await svc.linkWallet(CALLER_A, kp.publicKey(), {
      challenge,
      signature: signSep53(kp, challenge),
    });

    expect(link.stellarAddress).toBe(kp.publicKey());
    expect(link.personId).toBe(PERSON_A);
    expect(link.status).toBe('ACTIVE');
  });

  it('links a provider row that has no person to the person the new wallet is linked to', async () => {
    lps.set(kp.publicKey(), { stellarAddress: kp.publicKey(), personId: null });
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    await svc.linkWallet(CALLER_A, kp.publicKey(), { challenge, signature: signSep53(kp, challenge) });

    expect(lps.get(kp.publicKey()).personId).toBe(PERSON_A);
    expect(txLp).toHaveBeenCalledTimes(1);
    expect(prisma.lp.updateMany).not.toHaveBeenCalled();
  });

  it('links a provider row when a REVOKED link to the same person is reactivated', async () => {
    seedLink(links, kp.publicKey(), PERSON_A, 'REVOKED');
    lps.set(kp.publicKey(), { stellarAddress: kp.publicKey(), personId: null });
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    const link = await svc.linkWallet(CALLER_A, kp.publicKey(), { challenge, signature: signSep53(kp, challenge) });

    expect(link.status).toBe('ACTIVE');
    expect(lps.get(kp.publicKey()).personId).toBe(PERSON_A);
    expect(txLp).toHaveBeenCalledTimes(1);
  });

  it('refuses a challenge minted for a different address', async () => {
    const other = Keypair.random();
    const challenge = await svc.issueLinkChallenge(CALLER_A, other.publicKey());

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a challenge minted for a different person', async () => {
    const challenge = await svc.issueLinkChallenge(CALLER_B, kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses an expired challenge', async () => {
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());
    const nonce = challenge.split(':')[2];
    const row = (await prisma.walletLinkChallenge.findUnique({ where: { nonce } }))!;
    row.expiresAt = new Date(Date.now() - 1000);

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('consumes the challenge, so the same proof cannot be replayed', async () => {
    seedLink(links, 'GKEEP', PERSON_A);
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());
    const proof = { challenge, signature: signSep53(kp, challenge) };

    await svc.linkWallet(CALLER_A, kp.publicKey(), proof);
    await svc.revokeWallet(CALLER_A, kp.publicKey());

    await expect(svc.linkWallet(CALLER_A, kp.publicKey(), proof)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('links only once when one proof is used twice at the same moment', async () => {
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());
    const proof = { challenge, signature: signSep53(kp, challenge) };

    const results = await Promise.allSettled([
      svc.linkWallet(CALLER_A, kp.publicKey(), proof),
      svc.linkWallet(CALLER_A, kp.publicKey(), proof),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(UnauthorizedException);
  });

  it('refuses the loser of a race for one address with a conflict, not a crash', async () => {
    const other = Keypair.random();
    const proofA = await proofFor(CALLER_A, kp, svc);
    const proofB = await proofFor(CALLER_B, kp, svc);
    const seenByBoth = { ...prisma.walletLink };
    prisma.walletLink.findUnique = jest.fn(async ({ where, include }: any) => {
      const l = links.get(where.stellarAddress);
      if (where.stellarAddress === kp.publicKey()) return null;
      if (!l) return null;
      return include?.person ? { ...l, person: { id: l.personId } } : l;
    });
    void other;
    void seenByBoth;

    const results = await Promise.allSettled([
      svc.linkWallet(CALLER_A, kp.publicKey(), proofA),
      svc.linkWallet(CALLER_B, kp.publicKey(), proofB),
    ]);

    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(refused.reason).toBeInstanceOf(ConflictException);
  });

  it('refuses an address that already belongs to a different person', async () => {
    seedLink(links, kp.publicKey(), PERSON_A);
    const challenge = await svc.issueLinkChallenge(CALLER_B, kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_B, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('revoking a wallet clears the provider row of that person only, and linking it again restores it', async () => {
    seedLink(links, kp.publicKey(), PERSON_A);
    seedLink(links, 'GKEEP', PERSON_A);
    lps.set(kp.publicKey(), { stellarAddress: kp.publicKey(), personId: PERSON_A });
    lps.set('GOTHER', { stellarAddress: 'GOTHER', personId: PERSON_B });
    lps.set('GKEEP', { stellarAddress: 'GKEEP', personId: PERSON_A });

    await svc.revokeWallet(CALLER_A, kp.publicKey());

    expect(lps.get(kp.publicKey()).personId).toBeNull();
    expect(lps.get('GOTHER').personId).toBe(PERSON_B);
    expect(lps.get('GKEEP').personId).toBe(PERSON_A);

    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());
    await svc.linkWallet(CALLER_A, kp.publicKey(), { challenge, signature: signSep53(kp, challenge) });

    expect(lps.get(kp.publicKey()).personId).toBe(PERSON_A);
  });

  it('revoking a wallet leaves a provider row that another person holds at the same address', async () => {
    seedLink(links, kp.publicKey(), PERSON_A);
    seedLink(links, 'GKEEP', PERSON_A);
    lps.set(kp.publicKey(), { stellarAddress: kp.publicKey(), personId: PERSON_B });

    await svc.revokeWallet(CALLER_A, kp.publicKey());

    expect(lps.get(kp.publicKey()).personId).toBe(PERSON_B);
  });

  it('does not free the address when a link is revoked', async () => {
    seedLink(links, kp.publicKey(), PERSON_A);
    seedLink(links, 'GKEEP', PERSON_A);
    await svc.revokeWallet(CALLER_A, kp.publicKey());

    const challenge = await svc.issueLinkChallenge(CALLER_B, kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_B, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to revoke the only wallet a person can still sign with', async () => {
    await expect(svc.revokeWallet(CALLER_A, CALLER_A)).rejects.toBeInstanceOf(ConflictException);
    expect(links.get(CALLER_A).status).toBe('ACTIVE');
  });

  it('serialises revocation on the person so two of them cannot empty the account', async () => {
    seedLink(links, kp.publicKey(), PERSON_A);

    await svc.revokeWallet(CALLER_A, kp.publicKey());

    const [strings, ...values] = (prisma.$executeRaw as jest.Mock).mock.calls[0];
    expect(strings.join('?')).toContain('pg_advisory_xact_lock');
    expect(values).toContain(PERSON_A);
  });

  it('refuses to link beyond the cap of active wallets, naming the cap', async () => {
    for (let i = 0; i < WALLET_CAP - 1; i++) {
      seedLink(links, `GCAP${i}`, PERSON_A);
    }
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    await expect(
      svc.linkWallet(CALLER_A, kp.publicKey(), {
        challenge,
        signature: signSep53(kp, challenge),
      }),
    ).rejects.toThrow(new RegExp(String(WALLET_CAP)));
  });

  it('lets a person re-link a wallet they revoked while at the cap', async () => {
    for (let i = 0; i < WALLET_CAP - 2; i++) seedLink(links, `GCAP${i}`, PERSON_A);
    seedLink(links, kp.publicKey(), PERSON_A, 'REVOKED');
    const challenge = await svc.issueLinkChallenge(CALLER_A, kp.publicKey());

    const link = await svc.linkWallet(CALLER_A, kp.publicKey(), {
      challenge,
      signature: signSep53(kp, challenge),
    });

    expect(link.status).toBe('ACTIVE');
  });
});
