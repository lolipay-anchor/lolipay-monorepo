import { PersonService } from './person.service';

const ADDR_A = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const ADDR_B = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';

function makePrisma() {
  const people = new Map<string, any>();
  const links = new Map<string, any>();
  const lps = new Map<string, any>();
  let seq = 0;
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
      create: jest.fn(async () => {
        const p = { id: `person-${++seq}`, createdAt: new Date() };
        people.set(p.id, p);
        return p;
      }),
      findUnique: jest.fn(async ({ where }: any) => people.get(where.id) ?? null),
    },
    lp: { updateMany: jest.fn(lpUpdateMany) },
    walletLink: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const l = links.get(where.stellarAddress);
        if (!l) return null;
        return include?.person ? { ...l, person: people.get(l.personId) } : l;
      }),
      create: jest.fn(async ({ data }: any) => {
        if (links.has(data.stellarAddress)) {
          const e: any = new Error('Unique constraint failed');
          e.code = 'P2002';
          throw e;
        }
        links.set(data.stellarAddress, { status: 'ACTIVE', ...data });
        return data;
      }),
    },
  };
  client.$transaction = jest.fn(async (cb: any) => {
    const wrotePeople: string[] = [];
    const wroteLinks: string[] = [];
    const scoped = {
      ...client,
      lp: { updateMany: txLpUpdateMany },
      person: {
        ...client.person,
        create: jest.fn(async (args: any) => {
          const p = await client.person.create(args);
          wrotePeople.push(p.id);
          return p;
        }),
      },
      walletLink: {
        ...client.walletLink,
        create: jest.fn(async (args: any) => {
          const l = await client.walletLink.create(args);
          wroteLinks.push(args.data.stellarAddress);
          return l;
        }),
      },
    };
    try {
      return await cb(scoped);
    } catch (err) {
      wrotePeople.forEach((id) => people.delete(id));
      wroteLinks.forEach((a) => links.delete(a));
      throw err;
    }
  });
  client.people = people;
  client.links = links;
  client.lps = lps;
  client.txLpUpdateMany = txLpUpdateMany;
  return client;
}

describe('PersonService.proveWallet', () => {
  it('creates a person and a wallet link the first time an address is seen', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);

    const person = await svc.proveWallet(ADDR_A, 'SEP10');

    expect(person.id).toBe('person-1');
    expect(prisma.walletLink.create).toHaveBeenCalledWith({
      data: { stellarAddress: ADDR_A, personId: 'person-1', authMethod: 'SEP10' },
    });
  });

  it('returns the same person the second time, and creates no second link', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);

    const first = await svc.proveWallet(ADDR_A, 'SEP10');
    const second = await svc.proveWallet(ADDR_A, 'SEP10');

    expect(second.id).toBe(first.id);
    expect(prisma.walletLink.create).toHaveBeenCalledTimes(1);
    expect(prisma.person.create).toHaveBeenCalledTimes(1);
  });

  it('gives two different addresses two different people', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);

    const a = await svc.proveWallet(ADDR_A, 'SEP10');
    const b = await svc.proveWallet(ADDR_B, 'SEP10');

    expect(b.id).not.toBe(a.id);
  });

  it('records how the address was proven', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);

    await svc.proveWallet(ADDR_A, 'SEP53');

    expect(prisma.walletLink.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authMethod: 'SEP53' }) }),
    );
  });

  it('yields one person when two first sightings of one address race', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);

    const [a, b] = await Promise.all([
      svc.proveWallet(ADDR_A, 'SEP10'),
      svc.proveWallet(ADDR_A, 'SEP10'),
    ]);

    expect(b.id).toBe(a.id);
    expect(prisma.walletLink.create).toHaveBeenCalledTimes(2);
    expect(prisma.people.size).toBe(1);
  });

  it('links an existing provider row with no person to the person it proves, in the same transaction', async () => {
    const prisma = makePrisma();
    prisma.lps.set(ADDR_A, { stellarAddress: ADDR_A, personId: null });
    prisma.lps.set(ADDR_B, { stellarAddress: ADDR_B, personId: 'someone-else' });
    const svc = new PersonService(prisma);

    const person = await svc.proveWallet(ADDR_A, 'SEP10');
    await svc.proveWallet(ADDR_B, 'SEP10');

    expect(prisma.lps.get(ADDR_A).personId).toBe(person.id);
    expect(prisma.lps.get(ADDR_B).personId).toBe('someone-else');
    expect(prisma.txLpUpdateMany).toHaveBeenCalledWith({
      where: { stellarAddress: ADDR_A, personId: null },
      data: { personId: person.id },
    });
    expect(prisma.lp.updateMany).not.toHaveBeenCalled();
  });

  it('links a provider row left unlinked when the wallet is already ACTIVE-linked', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);
    const person = await svc.proveWallet(ADDR_A, 'SEP10');
    prisma.lps.set(ADDR_A, { stellarAddress: ADDR_A, personId: null });

    const again = await svc.proveWallet(ADDR_A, 'SEP10');

    expect(again.id).toBe(person.id);
    expect(prisma.lps.get(ADDR_A).personId).toBe(person.id);
  });

  it('does not link a provider row through a REVOKED wallet link', async () => {
    const prisma = makePrisma();
    const svc = new PersonService(prisma);
    const person = await svc.proveWallet(ADDR_A, 'SEP10');
    prisma.links.set(ADDR_A, { ...prisma.links.get(ADDR_A), status: 'REVOKED' });
    prisma.lps.set(ADDR_A, { stellarAddress: ADDR_A, personId: null });

    await svc.proveWallet(ADDR_A, 'SEP10');

    expect(prisma.lps.get(ADDR_A).personId).toBeNull();
    expect(person.id).toBeDefined();
  });
});
