import { Account, Keypair, Networks, Operation, StellarToml, TransactionBuilder } from '@stellar/stellar-sdk';
import { MonitoringService } from './monitoring.service';

const PASSPHRASE = Networks.TESTNET;
const SERVED_BY = Keypair.random();
const ADVERTISED = Keypair.random().publicKey();

function challenge(source: string) {
  const tx = new TransactionBuilder(new Account(source, '-1'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.manageData({ name: 'lolipay.app auth', value: Buffer.alloc(48, 1), source: Keypair.random().publicKey() }))
    .addOperation(Operation.manageData({ name: 'web_auth_domain', value: 'api.lolipay.app', source }))
    .setTimeout(300)
    .build();
  return { transaction: tx.toXDR(), network_passphrase: PASSPHRASE };
}

describe('the monitoring sweep asks the live anchor, and passes on what it finds', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  function serve(servedFrom: string) {
    jest.spyOn(StellarToml.Resolver, 'resolve').mockResolvedValue({
      NETWORK_PASSPHRASE: PASSPHRASE,
      SIGNING_KEY: ADVERTISED,
      WEB_AUTH_ENDPOINT: 'https://api.lolipay.app/auth',
    } as unknown as StellarToml.Api.StellarToml);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify(challenge(servedFrom)),
    }) as unknown as typeof fetch;
  }

  const check = () => (MonitoringService.prototype as any).checkAnchor.call({}, 'lolipay.app') as Promise<string[]>;

  it('reports a problem when the live challenge is signed by another key than the toml advertises', async () => {
    serve(SERVED_BY.publicKey());
    const problems = await check();
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join(' ')).toContain(ADVERTISED);
  });

  it('control: reports nothing when the live challenge comes from the advertised key', async () => {
    serve(ADVERTISED);
    expect(await check()).toEqual([]);
  });
});
