import vm from 'node:vm';
import { renderSignScript } from './sign-script';

const RPC = 'https://rpc.example.test';

type Reply = { status?: string; error?: any; reject?: boolean };

const ACCOUNT = 'GACCOUNT1234567890WITHDRAWALOWNER';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const short = (a: string) => `${a.slice(0, 5)}…${a.slice(-5)}`;

type Wallet = { publicKey?: string; network?: string | null; signerAddress?: string | null };

function run(
  getTransactionReplies: Reply[],
  kind: 'fund' | 'release' = 'release',
  walletAnswers = true,
  wallet: Wallet = {},
) {
  const sent: any[] = [];
  const said: string[] = [];
  let reloads = 0;
  let clicked: any = null;
  const out = { set textContent(v: string) { said.push(v); }, get textContent() { return said[said.length - 1] ?? ''; } };
  const go = {
    disabled: false,
    getAttribute: (n: string) => (n === 'data-account' ? ACCOUNT : null),
    addEventListener: (_: string, fn: any) => { clicked = fn; },
  };
  let polls = 0;
  let fetches = 0;

  const listeners: any[] = [];
  let clock = 0;
  const sandbox: any = {
    document: { getElementById: (id: string) => (id === 'out' ? out : go) },
    setTimeout: (fn: any, ms: number) => {
      if (ms === 2000 || ms === 5000 || (!walletAnswers && ms === 4000)) {
        clock += ms;
        Promise.resolve().then(fn);
      }
      return 0;
    },
    clearTimeout: () => undefined,
    Promise,
    JSON,
    Date: { now: () => clock },
    Math,
    Object,
    Error,
    fetch: (url: string, init: any) => {
      fetches += 1;
      if (!init || !init.body) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({ xdr: 'XDR', networkPassphrase: 'Test SDF Network ; September 2015' }),
        });
      }
      void url;
      const body = JSON.parse(init.body);
      if (body.method === 'sendTransaction') {
        return Promise.resolve({ json: () => Promise.resolve({ result: { status: 'PENDING', hash: 'HASH' } }) });
      }
      const reply = getTransactionReplies[Math.min(polls, getTransactionReplies.length - 1)];
      polls += 1;
      if (reply.reject) return Promise.resolve({ json: () => Promise.reject(new Error('not json')) });
      return Promise.resolve({ json: () => Promise.resolve(reply.error ? { error: reply.error } : { result: { status: reply.status } }) });
    },
  };
  sandbox.window = {
    addEventListener: (_: string, fn: any) => listeners.push(fn),
    removeEventListener: () => undefined,
    postMessage: (msg: any) => {
      sent.push(msg);
      if (!walletAnswers) return;
      const answer =
        msg.type === 'REQUEST_ACCESS'
          ? { publicKey: wallet.publicKey ?? ACCOUNT }
          : msg.type === 'REQUEST_NETWORK_DETAILS'
            ? { networkDetails: { networkPassphrase: wallet.network === undefined ? PASSPHRASE : wallet.network } }
            : msg.type === 'SUBMIT_TRANSACTION'
              ? {
                  signedTransaction: 'SIGNED',
                  signerAddress: wallet.signerAddress === undefined ? msg.accountToSign : wallet.signerAddress,
                }
              : { isConnected: true };
      for (const fn of [...listeners]) {
        fn({ source: sandbox.window, data: { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: msg.messageId, ...answer } });
      }
    },
    location: { origin: 'https://anchor.test', reload: () => { reloads += 1; } },
  };

  vm.createContext(sandbox);
  vm.runInContext(renderSignScript('tx-1', kind, RPC), sandbox);
  return { said, sent, fetched: () => fetches, click: () => clicked(), reloads: () => reloads, go, polls: () => polls };
}

const settle = async (h: ReturnType<typeof run>) => {
  await h.click();
  for (let i = 0; i < 3000; i += 1) await Promise.resolve();
};

describe('running the signing script, rather than reading it', () => {
  it('parses', () => {
    expect(() => new Function(renderSignScript('tx-1', 'fund', RPC))).not.toThrow();
  });

  it('says the escrow is released only when the network says SUCCESS', async () => {
    const h = run([{ status: 'SUCCESS' }]);
    await settle(h);
    expect(h.said.join(' | ')).toMatch(/the escrow has been released/i);
    expect(h.said.join(' | ')).not.toMatch(/did not go through/i);
  });

  it('reports a FAILED transaction as failed, and never as finished', async () => {
    const h = run([{ status: 'FAILED' }]);
    await settle(h);
    const all = h.said.join(' | ');
    expect(all).toMatch(/it failed — nothing moved/i);
    expect(all).not.toMatch(/the escrow has been released/i);
  });

  it('does not claim failure when the poll itself keeps erroring, because the money may well have moved', async () => {
    const h = run([{ reject: true }]);
    await settle(h);
    const all = h.said.join(' | ');
    expect(all).toMatch(/has not said yet whether it applied/i);
    expect(all).not.toMatch(/did not go through/i);
    expect(all).not.toMatch(/the escrow has been released/i);
  });

  it('does not claim failure when the network answers a JSON-RPC error object', async () => {
    const h = run([{ error: { message: 'rate limited' } }]);
    await settle(h);
    expect(h.said.join(' | ')).toMatch(/has not said yet whether it applied/i);
  });

  it('hands the page back to the server once, on both a confirmed and an unconfirmed outcome', async () => {
    for (const replies of [[{ status: 'SUCCESS' }], [{ reject: true }]] as Reply[][]) {
      const h = run(replies);
      await settle(h);
      expect(h.reloads()).toBe(1);
    }
  });

  it('does not hand the page back when the network says the transaction failed', async () => {
    const h = run([{ status: 'FAILED' }]);
    await settle(h);
    expect(h.reloads()).toBe(0);
    expect(h.go.disabled).toBe(false);
  });

  it('says the USDC is in escrow on the funding half, and never the release wording', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund');
    await settle(h);
    const all = h.said.join(' | ');
    expect(all).toMatch(/your usdc is in escrow/i);
    expect(all).not.toMatch(/the escrow has been released/i);
  });

  it('disables the button and says so when no wallet answers at all', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', false);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.said.join(' | ')).toMatch(/did not answer this page/i);
    expect(h.go.disabled).toBe(true);
  });

  it('says which account to add when no wallet answers, in the short form', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', false);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.said.join(' | ')).toContain(
      `Varial, formerly called Freighter, did not answer this page. Install the Varial browser extension in this browser, add the account ${short(ACCOUNT)} to it, then reload this page.`,
    );
  });
});

describe('the signing script checks the wallet before it signs anything', () => {
  const types = (h: ReturnType<typeof run>) => h.sent.map((m) => m.type);

  it('refuses a wallet on a different account, fetches nothing, sends nothing to sign, and re-enables the button', async () => {
    const other = 'GOTHERWALLET0000000000000000000000';
    const h = run([{ status: 'SUCCESS' }], 'release', true, { publicKey: other });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      `Varial is connected to ${short(other)}, but this withdrawal belongs to ${short(ACCOUNT)}. Nothing was signed. Switch Varial to ${short(ACCOUNT)}, then press the button again.`,
    );
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.go.disabled).toBe(false);
    expect(h.fetched()).toBe(0);
  });

  it('accepts the withdrawal account and tells the wallet which account must sign', async () => {
    const h = run([{ status: 'SUCCESS' }]);
    await settle(h);
    const submit = h.sent.find((m) => m.type === 'SUBMIT_TRANSACTION');
    expect(submit.accountToSign).toBe(ACCOUNT);
    expect(h.said.join(' | ')).toMatch(/the escrow has been released/i);
  });

  it('refuses a wallet on another network and sends nothing to sign', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', true, { network: 'Public Global Stellar Network ; September 2015' });
    await settle(h);
    expect(h.said.join(' | ')).toContain('Varial is on a different Stellar network from this withdrawal. Nothing was signed.');
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.go.disabled).toBe(false);
  });

  it('refuses a wallet that does not report its network', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', true, { network: null });
    await settle(h);
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.said.join(' | ')).toContain('Nothing was signed.');
  });

  it('does not submit when the signature came from a different account than the one asked', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', true, { signerAddress: 'GSOMEONEELSE00000000000000000000' });
    await settle(h);
    expect(h.polls()).toBe(0);
    expect(h.sent.length).toBeGreaterThan(0);
    expect(h.said.join(' | ')).toMatch(/did not go through/i);
    expect(h.said.join(' | ')).not.toMatch(/Sending it to the network/i);
    expect(h.go.disabled).toBe(false);
  });

  it('does not submit when the wallet reports no signer at all', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', true, { signerAddress: null });
    await settle(h);
    expect(h.said.join(' | ')).not.toMatch(/Sending it to the network/i);
  });
});
