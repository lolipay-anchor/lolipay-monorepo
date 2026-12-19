import vm from 'node:vm';
import { renderSignScript } from './sign-script';

const KINDS: Array<'fund' | 'release'> = ['fund', 'release'];
const RPC = 'https://rpc.example.test';

type Reply = { status?: string; error?: any; reject?: boolean };

const ACCOUNT = 'GACCOUNT1234567890WITHDRAWALOWNER';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const short = (a: string) => `${a.slice(0, 5)}…${a.slice(-5)}`;

type Wallet = {
  publicKey?: string;
  network?: string | null;
  netSilent?: boolean;
  netError?: boolean;
  signerAddress?: string | null;
  sendStatus?: string;
  built?: string;
  noAccountAttr?: boolean;
  buildStatus?: number;
  hold?: boolean;
  late?: boolean;
  signReply?: 'rejected' | 'silent' | 'noaddr';
  forgeFirst?: boolean;
  sendThrows?: boolean;
  connected?: boolean;
};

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
  const attrs: Record<string, string> = {};
  const focused: string[] = [];
  const out = {
    set textContent(v: string) { said.push(v); },
    get textContent() { return said[said.length - 1] ?? ''; },
    setAttribute: (n: string, v: string) => { attrs[n] = v; },
    focus: () => { focused.push('out'); },
  };
  const go = {
    disabled: false,
    focus: () => { if (go.disabled) return; focused.push('go'); },
    getAttribute: (n: string) => (n === 'data-account' && !wallet.noAccountAttr ? ACCOUNT : null),
    addEventListener: (_: string, fn: any) => { clicked = fn; },
  };
  let polls = 0;
  let fetches = 0;

  const listeners: any[] = [];
  let pending: any = null;
  let pendingSubmit: any = null;
  let clock = 0;
  const sandbox: any = {
    document: { getElementById: (id: string) => (id === 'out' ? out : go) },
    setTimeout: (fn: any, ms: number) => {
      if (ms === 2000 || ms === 5000 || ms === 10000 || (!walletAnswers && ms === 4000) || (wallet.late && ms === 4000) || (wallet.signReply === 'silent' && ms === 180000)) {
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
        if (wallet.buildStatus) {
          return Promise.resolve({
            ok: false,
            status: wallet.buildStatus,
            json: () => Promise.resolve({ message: 'this page needs the session this anchor set on it' }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({ xdr: 'XDR', networkPassphrase: wallet.built ?? PASSPHRASE }),
        });
      }
      void url;
      const body = JSON.parse(init.body);
      if (body.method === 'sendTransaction') {
        if (wallet.sendThrows) return Promise.reject(new Error('Failed to fetch'));
        return Promise.resolve({ json: () => Promise.resolve({ result: { status: wallet.sendStatus ?? 'PENDING', hash: 'HASH' } }) });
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
      if (msg.type === 'REQUEST_CONNECTION_STATUS' && (wallet.hold || wallet.late)) { pending = msg; return; }
      if (msg.type === 'REQUEST_NETWORK_DETAILS' && wallet.netSilent) return;
      if (msg.type === 'SUBMIT_TRANSACTION' && wallet.signReply === 'silent') { pendingSubmit = msg; return; }
      if (msg.type === 'REQUEST_ACCESS' && wallet.forgeFirst) {
        for (const fn of [...listeners]) {
          fn({ source: sandbox.window, data: { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: 12345, publicKey: 'GFORGED000000000000000000000000' } });
        }
      }
      const answer =
        msg.type === 'REQUEST_ACCESS'
          ? wallet.signReply === 'noaddr' ? {} : { publicKey: wallet.publicKey ?? ACCOUNT }
          : msg.type === 'REQUEST_NETWORK_DETAILS'
            ? wallet.netError
              ? { error: 'internal' }
              : { networkDetails: { networkPassphrase: wallet.network === undefined ? PASSPHRASE : wallet.network } }
            : msg.type === 'SUBMIT_TRANSACTION' && wallet.signReply === 'rejected'
              ? { apiError: 'User declined access' }
            : msg.type === 'SUBMIT_TRANSACTION'
              ? {
                  signedTransaction: 'SIGNED',
                  ...(wallet.signerAddress === null ? {} : { signerAddress: wallet.signerAddress ?? ACCOUNT }),
                }
              : { isConnected: wallet.connected ?? true };
      for (const fn of [...listeners]) {
        fn({ source: sandbox.window, data: { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: msg.messageId, ...answer } });
      }
    },
    location: { origin: 'https://anchor.test', reload: () => { reloads += 1; } },
  };

  vm.createContext(sandbox);
  vm.runInContext(renderSignScript('tx-1', kind, RPC), sandbox);
  const deliverConnection = () => {
    for (const fn of [...listeners]) {
      fn({ source: sandbox.window, data: { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: pending.messageId, isConnected: true } });
    }
  };
  const deliverSignature = () => {
    for (const fn of [...listeners]) {
      fn({ source: sandbox.window, data: { source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE', messagedId: pendingSubmit.messageId, signedTransaction: 'LATE', signerAddress: ACCOUNT } });
    }
  };
  return { said, sent, attrs, deliverSignature, focused, deliverConnection, fetched: () => fetches, click: () => clicked(), reloads: () => reloads, go, polls: () => polls };
}

const settle = async (h: ReturnType<typeof run>) => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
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
    expect(all).toContain('The Stellar network ran this transaction and it failed, so it moved no USDC. Reload this page to see where this withdrawal stands.');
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
    expect(h.go.disabled).toBe(true);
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

  it('gives the lock screen the could-not-reach sentence, with the account in the short form', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund', false);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.said[h.said.length - 1]).toBe(
      `This page could not reach Varial, formerly called Freighter. If it is installed in this browser, turn it on and reload this page. If it is not, install the Varial browser extension, add the account ${short(ACCOUNT)} to it, then reload this page.`,
    );
  });

  it('gives the release screen the sentence that does not claim nothing was signed', async () => {
    const h = run([{ status: 'SUCCESS' }], 'release', false);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    const last = h.said[h.said.length - 1];
    expect(last).toBe(
      'Varial, formerly called Freighter, did not answer this page. If you already signed the release, wait five minutes, then reload this page to see whether it went through. If you did not, and Varial is installed in this browser, turn it on and reload this page. Your USDC stays in escrow until you release it or a dispute is decided.',
    );
    expect(last).not.toContain(short(ACCOUNT));
    expect(last).not.toMatch(/Nothing was signed/);
    expect(h.go.disabled).toBe(true);
  });

  it.each(KINDS)('keeps the %s button off, and says it is checking, until the wallet answers', async (kind) => {
    const h = run([{ status: 'SUCCESS' }], kind, true, { hold: true });
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(true);
    expect(h.said[h.said.length - 1]).toBe('Checking for Varial in this browser. The button turns on when it answers.');
    h.deliverConnection();
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(false);
    expect(h.said[h.said.length - 1]).toBe(
      kind === 'fund'
        ? 'A wallet is ready. Press the button when you are.'
        : 'Varial is ready. Press the button only after the rupiah is in your bank account.',
    );
  });

  it('does not turn the button on when the wallet answers after the page gave up waiting', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund', true, { late: true });
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(true);
    h.deliverConnection();
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(true);
    expect(h.said[h.said.length - 1]).toMatch(/could not reach Varial/);
  });

  it('keeps the button off when the wallet says it is not connected', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund', true, { connected: false });
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(true);
  });

  it('marks a refusal that leaves the button off as an alert and moves focus to it', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund', false);
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.attrs.role).toBe('alert');
    expect(h.attrs.tabindex).toBe('-1');
    expect(h.focused).toContain('out');
  });

  it('announces a refusal that leaves the button usable as an alert and returns focus to the button', async () => {
    const h = run([{ status: 'SUCCESS' }], 'fund', true, { publicKey: 'GOTHERWALLET0000000000000000000000' });
    await settle(h);
    expect(h.attrs.role).toBe('alert');
    expect(h.focused[h.focused.length - 1]).toBe('go');
  });
});

const TEST_NET = 'Test Net';
const MAIN = 'Public Global Stellar Network ; September 2015';

describe.each(KINDS)('the %s signing script checks the wallet before it signs anything', (kind) => {
  const types = (h: ReturnType<typeof run>) => h.sent.map((m) => m.type);
  const ok = [{ status: 'SUCCESS' }];

  it('refuses a wallet on a different account, fetches nothing, sends nothing to sign, and re-enables the button', async () => {
    const other = 'GOTHERWALLET0000000000000000000000';
    const h = run(ok, kind, true, { publicKey: other });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      `Varial is connected to ${short(other)}, but this withdrawal belongs to ${short(ACCOUNT)}. Nothing was signed. Switch Varial to ${short(ACCOUNT)}, then press the button again.`,
    );
    expect(h.said.join(' | ')).not.toMatch(/did not go through/i);
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.go.disabled).toBe(false);
    expect(h.fetched()).toBe(0);
  });

  it('accepts the withdrawal account and tells the wallet which account must sign', async () => {
    const h = run(ok, kind);
    await settle(h);
    expect(h.sent.find((m) => m.type === 'SUBMIT_TRANSACTION').accountToSign).toBe(ACCOUNT);
    expect(h.polls()).toBeGreaterThan(0);
  });

  it('names the network the withdrawal is on when the wallet is on another one', async () => {
    const h = run(ok, kind, true, { network: MAIN });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      `This withdrawal is on ${TEST_NET}, but Varial is set to a different network. Nothing was signed. Switch Varial to ${TEST_NET}, then press the button again.`,
    );
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.said.join(' | ')).not.toMatch(/did not go through/i);
    expect(h.go.disabled).toBe(false);
  });

  it('names the main network from the built passphrase rather than a fixed word', async () => {
    const h = run(ok, kind, true, { built: MAIN, network: PASSPHRASE });
    await settle(h);
    expect(h.said.join(' | ')).toContain('This withdrawal is on Main Net, but Varial is set to a different network.');
  });

  it.each([
    ['a null passphrase', { network: null }],
    ['a silent wallet', { netSilent: true }],
    ['an error reply', { netError: true }],
  ] as Array<[string, Wallet]>)('does not call %s a wrong network, and signs nothing', async (_n, wallet) => {
    const h = run(ok, kind, true, wallet);
    await settle(h);
    const all = h.said.join(' | ');
    expect(all).toContain(
      `Varial did not tell this page which network it is on. Nothing was signed. Check that Varial is set to ${TEST_NET}, then press the button again.`,
    );
    expect(all).not.toContain('set to a different network');
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.go.disabled).toBe(false);
  });

  it('does not submit a signature the wallet says came from a different account', async () => {
    const h = run(ok, kind, true, { signerAddress: 'GSOMEONEELSE00000000000000000000' });
    await settle(h);
    expect(h.polls()).toBe(0);
    expect(h.said.join(' | ')).toContain(
      `Varial signed with ${short('GSOMEONEELSE00000000000000000000')}, but this withdrawal belongs to ${short(ACCOUNT)}. This page did not send that signature, so it moved no USDC. Switch Varial to ${short(ACCOUNT)}, then press the button again.`,
    );
    expect(h.said.join(' | ')).not.toMatch(/did not go through/i);
    expect(h.said.join(' | ')).not.toMatch(/Sending it to the network/i);
    expect(h.go.disabled).toBe(false);
  });

  it('submits when a hardware wallet names no signer at all', async () => {
    const h = run(ok, kind, true, { signerAddress: null });
    await settle(h);
    expect(h.polls()).toBeGreaterThan(0);
    expect(h.said.join(' | ')).not.toMatch(/did not go through|did not send/i);
  });

  it('keeps the button disabled while the wallet has not answered, so a second press cannot start a second signature', async () => {
    const h = run(ok, kind, false);
    h.click();
    expect(h.go.disabled).toBe(true);
    expect(types(h).filter((t) => t === 'REQUEST_ACCESS')).toHaveLength(1);
  });

  it('locks the button on the first press, so a second press cannot start a second signature', async () => {
    const h = run(ok, kind, true, { signReply: 'silent' });
    for (let i = 0; i < 50; i += 1) await Promise.resolve();
    expect(h.go.disabled).toBe(false);
    h.click();
    expect(h.go.disabled).toBe(true);
  });

  it('refuses without a sentence of the wallet-switch kind when the page does not know the account', async () => {
    const h = run(ok, kind, true, { noAccountAttr: true });
    await settle(h);
    expect(h.said.join(' | ')).toContain('This page does not know which account this withdrawal belongs to. Nothing was signed. Reload this page, then press the button again.');
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
    expect(h.go.disabled).toBe(false);
  });

  it('says the network refused it, and that no USDC moved, when sendTransaction answers ERROR', async () => {
    const h = run(ok, kind, true, { sendStatus: 'ERROR' });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      `The Stellar network refused this transaction, so it moved no USDC. Check that Varial is using ${short(ACCOUNT)} and that the account has XLM for the network fee, then press the button again.`,
    );
    expect(h.go.disabled).toBe(false);
  });

  it('asks the user to wait when the network says try again later', async () => {
    const h = run(ok, kind, true, { sendStatus: 'TRY_AGAIN_LATER' });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      'The Stellar network did not accept this transaction yet, so this attempt moved no USDC. Wait a few seconds, then press the button again.',
    );
    expect(h.go.disabled).toBe(false);
  });

  it('uses the fallback sentence when the withdrawal is on a network this page has no name for', async () => {
    const h = run(ok, kind, true, { built: 'Standalone Network', network: PASSPHRASE });
    await settle(h);
    expect(h.said.join(' | ')).toContain(
      'Varial is on a different Stellar network from this withdrawal. Nothing was signed. Switch Varial to the network this withdrawal uses, then press the button again.',
    );
    expect(types(h)).not.toContain('SUBMIT_TRANSACTION');
  });

  it('uses the fallback setting when the network is unknown and the wallet reports none', async () => {
    const h = run(ok, kind, true, { built: 'Standalone Network', network: null });
    await settle(h);
    expect(h.said.join(' | ')).toContain("Check Varial's network setting, then press the button again.");
  });

  it('says plainly that nothing moved when the user rejects in the wallet, and lets them try again', async () => {
    const h = run(ok, kind, true, { signReply: 'rejected' });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe('Varial returned no signature, so this attempt moved no USDC. If you meant to approve it, press the button again.');
    expect(h.polls()).toBe(0);
    expect(h.go.disabled).toBe(false);
  });

  it('says the wallet did not answer in time, and sends nothing, when the signing request is never answered', async () => {
    const h = run(ok, kind, true, { signReply: 'silent' });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe('Varial did not answer in time, so this attempt moved no USDC. If Varial is still asking you to approve, close that request, then press the button again.');
    expect(h.go.disabled).toBe(false);
  });

  it('sends nothing to the network when the wallet signs after the page gave up waiting', async () => {
    const h = run(ok, kind, true, { signReply: 'silent' });
    await settle(h);
    const before = h.fetched();
    h.deliverSignature();
    for (let i = 0; i < 200; i += 1) await Promise.resolve();
    expect(h.fetched()).toBe(before);
    expect(h.polls()).toBe(0);
    expect(h.said[h.said.length - 1]).toMatch(/did not answer in time/);
  });

  it('does not say USDC may have moved on a press that sent nothing, after an earlier press that was turned away', async () => {
    const wallet: Wallet = { sendStatus: 'TRY_AGAIN_LATER' };
    const h = run(ok, kind, true, wallet);
    await settle(h);
    expect(h.go.disabled).toBe(false);
    wallet.buildStatus = 500;
    await settle(h);
    expect(h.said[h.said.length - 1]).toMatch(/^This page could not finish this step and sent nothing/);
    expect(h.said[h.said.length - 1]).not.toMatch(/may have moved/);
    expect(h.go.disabled).toBe(false);
  });

  it('announces every refusal as an alert, and goes back to a status when the button is pressed again', async () => {
    const wallet: Wallet = { publicKey: 'GOTHERWALLET0000000000000000000000' };
    const h = run(ok, kind, true, wallet);
    await settle(h);
    expect(h.attrs.role).toBe('alert');
    wallet.publicKey = undefined;
    h.go.disabled = false;
    const pressed = h.click();
    expect(h.attrs.role).toBe('status');
    await pressed;
  });

  it('ignores a reply that carries another message id, so a forged address cannot decide the outcome', async () => {
    const h = run(ok, kind, true, { forgeFirst: true });
    await settle(h);
    expect(h.sent.find((m) => m.type === 'SUBMIT_TRANSACTION').accountToSign).toBe(ACCOUNT);
    expect(h.said.join(' | ')).not.toContain('GFORG');
  });

  it('says the wallet gave no address, and fetches nothing, when it replies without one', async () => {
    const h = run(ok, kind, true, { signReply: 'noaddr' });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe('Varial did not give this page an address. Nothing was signed. Open Varial, allow this page to connect, then press the button again.');
    expect(h.fetched()).toBe(0);
    expect(h.go.disabled).toBe(false);
  });

  it('does not claim nothing moved when the connection drops after the signature was sent', async () => {
    const h = run(ok, kind, true, { sendThrows: true });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe(
      'This page could not tell whether the Stellar network received this transaction, so your USDC may have moved. Wait five minutes, then reload this page to see where this withdrawal stands. If it still asks you to sign, you can press the button again. The same USDC cannot be moved twice.',
    );
    expect(h.go.disabled).toBe(true);
    expect(h.reloads()).toBe(0);
  });

  it('follows the transaction to confirmation when the network says it already has it', async () => {
    const h = run(ok, kind, true, { sendStatus: 'DUPLICATE' });
    await settle(h);
    expect(h.polls()).toBeGreaterThan(0);
    expect(h.said.join(' | ')).not.toMatch(/did not go through|did not accept/i);
    expect(h.reloads()).toBe(1);
  });
});

describe.each([
  ['fund', 'This page has expired, so it cannot finish this step. If you already signed the lock for this withdrawal, your USDC may be in escrow. Wait five minutes, then check the USDC balance in your wallet before you start a new withdrawal. If you did not sign it, nothing left your wallet and this withdrawal expires.'],
  ['release', 'This page has expired, so it cannot finish this step. If you already signed the release, your USDC may be with the provider. Wait five minutes, then check the status of this withdrawal in your wallet. If you did not sign it, release it only if the rupiah is in your bank account. Your USDC stays in escrow until you release it or a dispute is decided.'],
] as Array<['fund' | 'release', string]>)('the %s script when the session behind the page has ended', (kind, sentence) => {
  it('says the page expired, in the decided words, rather than offering a press that cannot work', async () => {
    const h = run([{ status: 'SUCCESS' }], kind, true, { buildStatus: 401 });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe(sentence);
    expect(h.said.join(' | ')).not.toMatch(/press the button again|did not go through/i);
  });

  it('keeps the button off and sends nothing to sign', async () => {
    const h = run([{ status: 'SUCCESS' }], kind, true, { buildStatus: 401 });
    await settle(h);
    expect(h.go.disabled).toBe(true);
    expect(h.sent.map((m) => m.type)).not.toContain('SUBMIT_TRANSACTION');
  });

  it('treats any other build failure as before, with the button back on', async () => {
    const h = run([{ status: 'SUCCESS' }], kind, true, { buildStatus: 500 });
    await settle(h);
    expect(h.said[h.said.length - 1]).toBe('This page could not finish this step and sent nothing to the network this time. Reload this page to see where this withdrawal stands. If it still asks you to sign, press the button again. If that fails too, try again later.');
    expect(h.said.join(' | ')).not.toMatch(/did not go through|session this anchor/);
    expect(h.go.disabled).toBe(false);
  });
});
