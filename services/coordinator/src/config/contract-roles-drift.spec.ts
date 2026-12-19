import { ContractRolesDriftService, CONTRACT_ROLES_FAMILY } from './contract-roles-drift';

const RESOLVER = 'GRESOLVER';
const ADMIN = 'GCONTRACTADMIN';
const CONSOLE_ADMIN = 'GCONSOLEADMIN';

function build(opts: {
  settings?: { resolver?: string; admin?: string };
  chain?: Record<string, { resolver: string; admin: string } | Error>;
  consoleAdmins?: string[];
} = {}) {
  const settings = opts.settings ?? { resolver: RESOLVER, admin: ADMIN };
  const chain = opts.chain ?? {
    CESCROW: { resolver: RESOLVER, admin: ADMIN },
    CSTAKING: { resolver: RESOLVER, admin: ADMIN },
  };
  const stellar = {
    readDisputeSigners: jest.fn(async (id: string) => {
      const answer = chain[id];
      if (!answer) throw new Error(`unexpected contract ${id}`);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  } as any;
  const cfg = {
    resolverAddress: settings.resolver,
    contractAdminAddress: settings.admin,
    adminAddresses: opts.consoleAdmins ?? [CONSOLE_ADMIN],
    escrowContractId: 'CESCROW',
    stakingContractId: 'CSTAKING',
    escrowContractIdsExtra: ['COLDESCROW'],
  } as any;
  return { svc: new ContractRolesDriftService(stellar, cfg), stellar };
}

describe('the contract roles drift alert', () => {
  it('is silent, and reads nothing, with both settings unset', async () => {
    const { svc, stellar } = build({ settings: {} });
    const incomplete = new Set<string>();
    await expect(svc.alerts(incomplete)).resolves.toEqual([]);
    expect(stellar.readDisputeSigners).not.toHaveBeenCalled();
    expect(incomplete.size).toBe(0);
  });

  it('is silent when both current contracts name the settings', async () => {
    const { svc } = build();
    await expect(svc.alerts(new Set())).resolves.toEqual([]);
  });

  it('reads only the current escrow and the staking contract, never an old escrow', async () => {
    const { svc, stellar } = build();
    await svc.alerts(new Set());
    expect(stellar.readDisputeSigners.mock.calls.map((c: any[]) => c[0]).sort()).toEqual(['CESCROW', 'CSTAKING']);
  });

  it.each([
    ['resolver only', { resolver: RESOLVER }],
    ['admin only', { admin: ADMIN }],
  ])('is urgent when only one of the two settings is set (%s)', async (_n, settings) => {
    const { svc } = build({ settings });
    const out = await svc.alerts(new Set());
    expect(out.filter((a) => a.key === `${CONTRACT_ROLES_FAMILY}:settings`)).toEqual([
      expect.objectContaining({ urgency: 'urgent' }),
    ]);
  });

  it.each([
    ['escrow admin', { CESCROW: { resolver: RESOLVER, admin: 'GOTHER' } }, 'escrow:admin'],
    ['escrow resolver', { CESCROW: { resolver: 'GOTHER', admin: ADMIN } }, 'escrow:resolver'],
    ['staking admin', { CSTAKING: { resolver: RESOLVER, admin: 'GOTHER' } }, 'staking:admin'],
    ['staking resolver', { CSTAKING: { resolver: 'GOTHER', admin: ADMIN } }, 'staking:resolver'],
  ])('is urgent when the %s differs from its setting', async (_n, override, suffix) => {
    const chain = { CESCROW: { resolver: RESOLVER, admin: ADMIN }, CSTAKING: { resolver: RESOLVER, admin: ADMIN }, ...override } as any;
    const { svc } = build({ chain });
    const out = await svc.alerts(new Set());
    expect(out.map((a) => a.key)).toEqual([`${CONTRACT_ROLES_FAMILY}:${suffix}`]);
    expect(out[0].urgency).toBe('urgent');
  });

  it.each([
    ['admin', { CESCROW: { resolver: RESOLVER, admin: CONSOLE_ADMIN } }],
    ['resolver', { CSTAKING: { resolver: CONSOLE_ADMIN, admin: ADMIN } }],
  ])('is urgent when an on-chain %s is in ADMIN_ADDRESSES', async (_n, override) => {
    const chain = { CESCROW: { resolver: RESOLVER, admin: ADMIN }, CSTAKING: { resolver: RESOLVER, admin: ADMIN }, ...override } as any;
    const { svc } = build({ chain });
    const out = await svc.alerts(new Set());
    expect(out.some((a) => a.key.startsWith(`${CONTRACT_ROLES_FAMILY}:console`) && a.urgency === 'urgent')).toBe(true);
  });

  it('reports a chain it cannot read as unread, never as clear', async () => {
    const { svc } = build({ chain: { CESCROW: new Error('rpc down'), CSTAKING: { resolver: RESOLVER, admin: ADMIN } } });
    const incomplete = new Set<string>();
    await expect(svc.alerts(incomplete)).resolves.toEqual([]);
    expect([...incomplete]).toEqual([CONTRACT_ROLES_FAMILY]);
  });

  it('still raises what it did read when the other contract is unreadable', async () => {
    const { svc } = build({ chain: { CESCROW: new Error('rpc down'), CSTAKING: { resolver: 'GOTHER', admin: ADMIN } } });
    const incomplete = new Set<string>();
    const out = await svc.alerts(incomplete);
    expect(out.map((a) => a.key)).toEqual([`${CONTRACT_ROLES_FAMILY}:staking:resolver`]);
    expect(incomplete.has(CONTRACT_ROLES_FAMILY)).toBe(true);
  });
});
