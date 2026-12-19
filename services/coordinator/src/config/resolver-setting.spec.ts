import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { Logger } from '@nestjs/common';
import { resolverSettingProblem } from './resolver-setting';
import { ConfigBootService } from './config-boot.service';

const RESOLVER = Keypair.random().publicKey();
const ADMIN = Keypair.random().publicKey();
const CONTRACT_ADMIN = Keypair.random().publicKey();
const PLATFORM = Keypair.random().publicKey();
const ATTESTOR = Keypair.random();
const REFUND = Keypair.random();
const SEP10 = Keypair.random();

function cfg(over: Record<string, unknown> = {}) {
  return {
    resolverAddress: RESOLVER,
    contractAdminAddress: CONTRACT_ADMIN,
    adminAddresses: [ADMIN],
    platformWallet: PLATFORM,
    attestorSecret: ATTESTOR.secret(),
    refundSignerSecret: REFUND.secret(),
    sep10SigningKey: SEP10.secret(),
    ...over,
  } as any;
}

describe('RESOLVER_ADDRESS is refused at boot when it could open more than the verdict routes', () => {
  it('admits a distinct resolver', () => {
    expect(resolverSettingProblem(cfg())).toBeNull();
  });

  it('treats unset as granting the role to nobody', () => {
    expect(resolverSettingProblem(cfg({ resolverAddress: undefined }))).toBeNull();
  });

  it.each([
    ['not an address', 'GNOTANADDRESS'],
    ['a secret seed', Keypair.random().secret()],
    ['a muxed address', StrKey.encodeMed25519PublicKey(Buffer.concat([Buffer.alloc(8), Keypair.random().rawPublicKey()]))],
  ])('refuses a value that is %s', (_n, value) => {
    expect(resolverSettingProblem(cfg({ resolverAddress: value }))).toMatch(/RESOLVER_ADDRESS/);
  });

  it('refuses the console admin, which would let one login attest and judge', () => {
    expect(resolverSettingProblem(cfg({ adminAddresses: [ADMIN, RESOLVER] }))).toMatch(/ADMIN_ADDRESSES/);
  });

  it.each([
    ['CONTRACT_ADMIN_ADDRESS', { contractAdminAddress: RESOLVER }],
    ['PLATFORM_WALLET', { platformWallet: RESOLVER }],
  ])('refuses an overlap with %s', (name, over) => {
    expect(resolverSettingProblem(cfg(over))).toMatch(new RegExp(name));
  });

  it.each([
    ['ATTESTOR_SECRET', 'attestorSecret'],
    ['REFUND_SIGNER_SECRET', 'refundSignerSecret'],
    ['SEP10_SIGNING_KEY', 'sep10SigningKey'],
  ])('refuses the public key of %s', (name, field) => {
    const kp = Keypair.random();
    expect(resolverSettingProblem(cfg({ resolverAddress: kp.publicKey(), [field]: kp.secret() }))).toMatch(
      new RegExp(name),
    );
  });

  it.each([
    ['lowercase', RESOLVER.toLowerCase()],
    ['not an address', 'GNOTANADDRESS'],
    ['a secret seed', Keypair.random().secret()],
  ])('refuses a CONTRACT_ADMIN_ADDRESS that is %s, even with no resolver set', (_n, value) => {
    expect(resolverSettingProblem(cfg({ resolverAddress: undefined, contractAdminAddress: value }))).toMatch(
      /CONTRACT_ADMIN_ADDRESS/,
    );
  });

  it('ignores a server secret that is not a readable seed rather than failing on it', () => {
    expect(resolverSettingProblem(cfg({ attestorSecret: 'garbage' }))).toBeNull();
  });
});

describe('the boot service applies it', () => {
  const WALLET = 'GBSYTTNQVWKH2DOIWXSE6UVJXRCUIXKSC5TBPYWNLCXLS35FKH7DNOHT';
  function boot(over: Record<string, unknown>) {
    const row = { id: 1, spreadBps: 150, platformFeeBps: 30, platformWallet: WALLET, payWindowSecs: 1800, confirmWindowSecs: 1800, disputeWindowSecs: 7200 };
    const prisma = { config: { upsert: jest.fn(async () => row) } } as any;
    const stellar = { readEscrowPlatformDefaults: jest.fn(async () => ({ platformFeeBps: 30, platformWallet: WALLET })) } as any;
    const c = {
      priceDeviationMaxBps: 100,
      platformWallet: WALLET,
      escrowContractId: 'CESCROW',
      anchorBaseUrl: 'https://api.lolipay.app',
      networkPassphrase: 'Test SDF Network ; September 2015',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      usdcAssetCode: 'USDC',
      usdcAssetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      adminAddresses: [ADMIN],
      ...over,
    } as any;
    const svc = new ConfigBootService(prisma, c, stellar);
    jest.spyOn(svc as any, 'readRpcPassphrase').mockResolvedValue(c.networkPassphrase);
    return svc.onModuleInit();
  }

  afterEach(() => jest.restoreAllMocks());

  it('refuses to start on an overlap', async () => {
    await expect(boot({ resolverAddress: ADMIN, adminAddresses: [ADMIN] })).rejects.toThrow(/refusing to start: RESOLVER_ADDRESS/);
  });

  it('warns once, and starts, when both role settings are unset', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(boot({})).resolves.toBeUndefined();
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => /RESOLVER_ADDRESS/.test(m));
    expect(said).toHaveLength(1);
  });

  it.each([
    ['RESOLVER_ADDRESS', { resolverAddress: RESOLVER }],
    ['CONTRACT_ADMIN_ADDRESS', { contractAdminAddress: CONTRACT_ADMIN }],
  ])('warns once, and starts, when only %s is set', async (_n, over) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(boot(over)).resolves.toBeUndefined();
    const said = warn.mock.calls.map((c) => String(c[0])).filter((m) => /only one of RESOLVER_ADDRESS/.test(m));
    expect(said).toHaveLength(1);
  });

  it('refuses to start on a malformed CONTRACT_ADMIN_ADDRESS', async () => {
    await expect(boot({ contractAdminAddress: 'gnotanaddress' })).rejects.toThrow(/refusing to start: CONTRACT_ADMIN_ADDRESS/);
  });

  it('does not warn once the settings are in place', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await boot({ resolverAddress: RESOLVER, contractAdminAddress: CONTRACT_ADMIN });
    expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => /RESOLVER_ADDRESS/.test(m))).toHaveLength(0);
  });
});
