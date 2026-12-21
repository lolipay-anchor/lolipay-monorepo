import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { interactiveSentenceOf } from '../sep24/interactive-sentence';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { customerTag } from './didit-signature';
import { DIDIT_SESSION_URL, DIDIT_WORKFLOWS_URL, DiditKycProvider, TOO_MANY_SESSIONS_SENTENCE } from './didit-kyc-provider';

const REF = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const fields = {
  first_name: 'Budi',
  last_name: 'Santoso',
  email_address: 'budi@example.com',
  id_type: 'id_card',
  id_country_code: 'IDN',
};

function provider(reply: { status: number; body: unknown }, cfg: Record<string, unknown> = {}) {
  const fetcher = jest.fn(async () => ({
    ok: reply.status >= 200 && reply.status < 300,
    status: reply.status,
    json: async () => reply.body,
    text: async () => JSON.stringify(reply.body),
  })) as any;
  const config = {
    diditApiKey: 'example-api-key-not-a-real-one',
    diditWorkflowId: 'wf-1',
    diditWebhookSecret: 'example-webhook-secret-not-a-real-one',
    diditDailySessionBudget: 200,
    kycRequireAml: true,
    ...cfg,
  } as any;
  const refusals = new DiditRefusalsService();
  return { p: new DiditKycProvider(config, refusals, fetcher), fetcher, refusals };
}

function leaves(value: unknown): unknown[] {
  if (value === null || typeof value !== 'object') return [value];
  return Object.values(value as Record<string, unknown>).flatMap(leaves);
}

const created = { session_id: 'sess-1', url: 'https://verify.didit.me/session/abc', status: 'Not Started' };

const PARTNER_SENTENCE = 'lolipay could not start the check with Didit, our verification partner. Try again later.';
const BUDGET_SENTENCE =
  'lolipay can start only a limited number of identity checks in any 24 hours, and that limit has been reached, so yours was not started. Try again later. It can take up to a day.';

describe('opening a verification a customer can actually complete', () => {
  it('reports the session as in flight, never as screened or accepted', async () => {
    const { p } = provider({ status: 201, body: created });
    expect(await p.start(REF, fields)).toEqual({
      status: 'PROCESSING',
      providerRef: 'sess-1',
      verificationUrl: 'https://verify.didit.me/session/abc',
    });
  });

  it('names the customer and sends the two identity fields inside expected_details, so the delivery can be matched back', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const [, init] = fetcher.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      workflow_id: 'wf-1',
      vendor_data: `${REF}.${customerTag('example-webhook-secret-not-a-real-one', REF)}`,
      expected_details: { first_name: 'Budi', last_name: 'Santoso' },
    });
  });

  it('signs the customer reference it sends, so a delivery can prove this anchor opened the session', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const sent = JSON.parse(fetcher.mock.calls[0][1].body).vendor_data;
    expect(sent).toMatch(new RegExp(`^${REF}\\.[0-9a-f]{64}$`));
  });

  it('sends the key in the header the provider expects, and never in the body', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const [, init] = fetcher.mock.calls[0];
    expect(init.headers['x-api-key']).toBe('example-api-key-not-a-real-one');
    expect(init.body).not.toContain('example-api-key');
  });

  it('sends the two names the customer typed inside expected_details', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const [, init] = fetcher.mock.calls[0];
    const parsed = JSON.parse(init.body);
    expect(parsed.expected_details.first_name).toBe(fields.first_name);
    expect(parsed.expected_details.last_name).toBe(fields.last_name);
  });

  it('never puts the email address, id type or id country code into the request body', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const [, init] = fetcher.mock.calls[0];
    const found = leaves(JSON.parse(init.body));
    expect(found).toContain(fields.first_name);
    expect(found).not.toContain(fields.email_address);
    expect(found).not.toContain(fields.id_type);
    expect(found).not.toContain(fields.id_country_code);
  });

  it('makes exactly one request, to the session endpoint, with exactly the two headers it needs and no other channel', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const wire = fetcher.mock.calls.map(([url, init]: [string, any]) => [
      url,
      { ...init, headers: Object.fromEntries(new Headers(init.headers)) },
    ]);
    expect(wire).toStrictEqual([[
      DIDIT_SESSION_URL,
      {
        method: 'POST',
        headers: { 'x-api-key': 'example-api-key-not-a-real-one', 'content-type': 'application/json' },
        body: expect.any(String),
        signal: expect.anything(),
        redirect: 'error',
      },
    ]]);
  });

  it('sends the two names with surrounding whitespace removed', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, { ...fields, first_name: ' Budi ', last_name: ' Santoso ' });
    const [, init] = fetcher.mock.calls[0];
    expect(JSON.parse(init.body).expected_details).toEqual({ first_name: 'Budi', last_name: 'Santoso' });
  });

  it.each([
    ['the key is refused', 403],
    ['the workflow is not published', 400],
    ['the provider is unwell', 502],
  ])('refuses to invent a session when %s', async (_n, status) => {
    const { p } = provider({ status, body: { detail: 'nope' } });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
  });

  it('refuses when the provider answers without a session to point the customer at', async () => {
    const { p, refusals } = provider({ status: 201, body: { session_id: 'sess-1' } });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    expect(refusals.state().providerReason).toBe('identity verification returned no session');
  });

  it.each([
    ['no key is configured', { diditApiKey: '' }],
    ['no workflow is configured', { diditWorkflowId: '' }],
  ])('refuses before calling anybody when %s', async (_n, cfg) => {
    const { p, fetcher } = provider({ status: 201, body: created }, cfg);
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stops buying once the day s whole budget is spent, rather than emptying the account', async () => {
    const { p, fetcher, refusals } = provider({ status: 201, body: created }, { diditDailySessionBudget: 2 });
    await p.start(REF, fields);
    await p.start(REF, fields);
    await expect(p.start(REF, fields)).rejects.toThrow(BUDGET_SENTENCE);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(refusals.state().overBudget).toBe(1);
    expect(refusals.state().budgetReason).toBe(
      'this anchor has used 2 of its 2 starts in the last day, counting attempts whose result is unknown',
    );
    expect(refusals.state().providerFailures).toBe(0);
  });

  it('refuses the sixth session of one wallet account in a day, also with another memo, while another account still gets one', async () => {
    const { p, fetcher, refusals } = provider({ status: 201, body: created });
    for (let i = 0; i < 5; i++) await p.start(`${REF}:${i}`, fields);
    await expect(p.start(`${REF}:99`, fields)).rejects.toMatchObject({ status: 429, message: TOO_MANY_SESSIONS_SENTENCE });
    await expect(p.start(REF, fields)).rejects.toMatchObject({ status: 429 });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(refusals.state().overBudget).toBe(0);
    expect(refusals.state().providerFailures).toBe(0);
    await p.start('GOTHERACCOUNT', fields);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('says the limit sentence word for word', () => {
    expect(TOO_MANY_SESSIONS_SENTENCE).toBe(
      'Five identity checks were started for this wallet account in the last 24 hours, which is the limit. Wait 24 hours, then try again.',
    );
  });

  it('carries the sentence for the popup, so the page does not blame the internet connection', async () => {
    const { p } = provider({ status: 201, body: created });
    for (let i = 0; i < 5; i++) await p.start(REF, fields);
    const refused = await p.start(REF, fields).catch((e) => e);
    expect(interactiveSentenceOf(refused)).toBe(TOO_MANY_SESSIONS_SENTENCE);
  });

  it('lets only five of fourteen simultaneous starts for one account reach the vendor, and still serves another account', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    const results = await Promise.allSettled(Array.from({ length: 14 }, (_, i) => p.start(`${REF}:${i}`, fields)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    expect(results.filter((r) => r.status === 'rejected' && (r.reason as any).status === 429)).toHaveLength(9);
    expect(fetcher).toHaveBeenCalledTimes(5);
    await p.start('GOTHERACCOUNT', fields);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('does not count a session the provider failed to open toward the five', async () => {
    const { p, fetcher } = provider({ status: 502, body: {} });
    for (let i = 0; i < 6; i++) await expect(p.start(REF, fields)).rejects.toThrow(ServiceUnavailableException);
    expect(fetcher).toHaveBeenCalledTimes(6);
  });

  it('counts a muxed address as the account under it', async () => {
    const muxed = 'MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJUAAAAAAAAABQHF6OU';
    const { p } = provider({ status: 201, body: created });
    for (let i = 0; i < 5; i++) await p.start(REF, fields);
    await expect(p.start(muxed, fields)).rejects.toMatchObject({ status: 429 });
  });

  it('lets the account start again once a day has passed', async () => {
    const { p } = provider({ status: 201, body: created });
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
    for (let i = 0; i < 5; i++) await p.start(REF, fields);
    await expect(p.start(REF, fields)).rejects.toMatchObject({ status: 429 });
    clock.mockReturnValue(now + 86_400_001);
    await expect(p.start(REF, fields)).resolves.toMatchObject({ status: 'PROCESSING' });
    clock.mockRestore();
  });

  it('says the plain partner sentence, not a wait of a day, when the budget is zero', async () => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 0 });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses a session the provider answered with an error status, however well formed the body', async () => {
    const { p } = provider({
      status: 403,
      body: { session_id: 'sess-1', url: 'https://verify.didit.me/u/sess-1' },
    });
    await expect(p.start(REF, fields)).rejects.toThrow(ServiceUnavailableException);
  });

  it('records a provider that would not answer, so an outage is not only the customer s problem', async () => {
    const { p, refusals } = provider({ status: 502, body: { detail: 'nope' } });
    await expect(p.start(REF, fields)).rejects.toThrow();
    expect(refusals.state().providerFailures).toBe(1);
    expect(String(refusals.state().providerReason)).toContain('verification');
  });

  it('records a session it could not open even before calling anybody', async () => {
    const { p, refusals } = provider({ status: 201, body: created }, { diditApiKey: '' });
    await expect(p.start(REF, fields)).rejects.toThrow();
    expect(refusals.state().providerFailures).toBe(1);
  });

  it('never puts the key in the message a caller might see', async () => {
    const { p } = provider({ status: 403, body: { detail: 'nope' } }, {});
    await expect(p.start(REF, fields)).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('example-api-key') }),
    );
  });
});

describe('a provider that cannot be reached is a refusal the operator hears about', () => {
  const failed = (code: string, name = 'TypeError', message = 'fetch failed') =>
    Object.assign(new Error(message), { name, cause: { code } });
  const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const refused = () => failed('ECONNREFUSED');
  const unresolved = () => failed('ENOTFOUND');

  it.each([
    ['a refused connection', refused],
    ['a name that does not resolve', unresolved],
    ['a timeout', timeout],
  ])('ends in the plain 503 and counts a provider failure for %s', async (_n, make) => {
    const { p, fetcher, refusals } = provider({ status: 201, body: created });
    fetcher.mockRejectedValueOnce(make());
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    expect(refusals.state().providerFailures).toBe(1);
    expect(refusals.state().providerReason).toBe('identity verification could not reach the provider');
  });

  it('does the same when the answer arrives but its body cannot be read', async () => {
    const { p, fetcher, refusals } = provider({ status: 201, body: created });
    fetcher.mockResolvedValueOnce({ ok: true, status: 201, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    expect(refusals.state().providerFailures).toBe(1);
    expect(refusals.state().providerReason).toBe('identity verification could not read the provider answer');
  });

  it.each([
    ['a refused connection', refused],
    ['a name that does not resolve', unresolved],
    ['a name lookup that failed for now', () => failed('EAI_AGAIN')],
    ['a network that cannot be reached', () => failed('ENETUNREACH')],
  ])('gives the budget slot back when the connection was never made: %s', async (_n, make) => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 1 });
    fetcher.mockRejectedValueOnce(make());
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    await expect(p.start(REF, fields)).resolves.toBeDefined();
  });

  it.each([
    ['a timeout', timeout],
    ['a connection reset after the request left', () => failed('ECONNRESET')],
  ])('keeps the budget slot after %s, because the session may exist at the provider', async (_n, make) => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 1 });
    fetcher.mockRejectedValueOnce(make());
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    await expect(p.start(REF, fields)).rejects.toThrow(BUDGET_SENTENCE);
  });

  it('keeps the budget slot after a 2xx answer that cannot be read', async () => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 1 });
    fetcher.mockResolvedValueOnce({ ok: true, status: 201, json: async () => { throw new SyntaxError('x'); } });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    await expect(p.start(REF, fields)).rejects.toThrow(BUDGET_SENTENCE);
  });

  it('keeps the budget slot after a 2xx answer that names no session, because one may have been opened', async () => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 1 });
    fetcher.mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({}) });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    await expect(p.start(REF, fields)).rejects.toThrow(BUDGET_SENTENCE);
  });

  const unreadable2xx = () => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('x'); } });
  const noSession2xx = () => ({ ok: true, status: 201, json: async () => ({}) });

  it.each([
    ['a refused connection', () => refused(), true],
    ['a timeout', () => timeout(), true],
    ['a connection reset after the request left', () => failed('ECONNRESET'), true],
    ['a 2xx answer that cannot be read', unreadable2xx, false],
    ['a 2xx answer that names no session', noSession2xx, false],
  ])('does not count a start that failed toward the five for the account: %s', async (_n, make, rejects) => {
    const { p, fetcher } = provider({ status: 201, body: created });
    for (let i = 0; i < 5; i++) {
      if (rejects) fetcher.mockRejectedValueOnce(make());
      else fetcher.mockResolvedValueOnce(make());
      await expect(p.start(`${REF}:${i}`, fields)).rejects.toThrow(PARTNER_SENTENCE);
    }
    await expect(p.start(REF, fields)).resolves.toMatchObject({ status: 'PROCESSING' });
  });

  it('removes exactly the entry of the failed start, not the newest, when starts run together', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    const HOUR = 3_600_000;
    const t0 = Date.now();
    const clock = jest.spyOn(Date, 'now');
    const settle: Array<(v: any) => void> = [];
    for (let i = 0; i < 5; i++) fetcher.mockImplementationOnce(() => new Promise((res, rej) => { settle[i] = i === 0 ? rej : res; }));
    const offsets = [0, HOUR, HOUR, HOUR, 2 * HOUR];
    const running = offsets.map((o, i) => {
      clock.mockReturnValue(t0 + o);
      return p.start(`${REF}:${i}`, fields).catch((e) => e);
    });
    settle[0](timeout());
    for (let i = 1; i < 5; i++) settle[i]({ ok: true, status: 201, json: async () => created });
    await Promise.all(running);
    clock.mockReturnValue(t0 + 24 * HOUR + 1);
    await expect(p.start(REF, fields)).resolves.toMatchObject({ status: 'PROCESSING' });
    await expect(p.start(REF, fields)).rejects.toMatchObject({ status: 429 });
    clock.mockRestore();
  });

  it('still counts the failed start against the whole anchor budget when the session may exist, so timeouts cannot buy unlimited vendor calls', async () => {
    const { p, fetcher } = provider({ status: 201, body: created }, { diditDailySessionBudget: 3 });
    for (let i = 0; i < 3; i++) {
      fetcher.mockRejectedValueOnce(timeout());
      await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    }
    await expect(p.start(REF, fields)).rejects.toThrow(BUDGET_SENTENCE);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('logs the error name and code for the operator and never the message, which can carry the key', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const err = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    fetcher.mockRejectedValueOnce(failed('ECONNREFUSED', 'TypeError', 'Invalid value for header x-api-key: dummy-key-12345'));
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    const logged = [...warn.mock.calls, ...err.mock.calls].map((c) => String(c[0])).join('\n');
    expect(logged).toContain('TypeError');
    expect(logged).toContain('ECONNREFUSED');
    expect(logged).not.toContain('dummy-key-12345');
    warn.mockRestore();
    err.mockRestore();
  });

  it('logs the name of an unreadable answer the same way', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetcher.mockResolvedValueOnce({ ok: true, status: 201, json: async () => { throw new SyntaxError('secret-body-text'); } });
    await expect(p.start(REF, fields)).rejects.toThrow(PARTNER_SENTENCE);
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('SyntaxError');
    expect(logged).not.toContain('secret-body-text');
    warn.mockRestore();
  });

  it('does not swallow a programming error made before the request leaves', async () => {
    const { p, refusals } = provider({ status: 201, body: created });
    await expect(p.start(REF, {} as any)).rejects.toThrow(TypeError);
    expect(refusals.state().providerFailures).toBe(0);
  });
});

describe('a budget slot is held while the money is being spent', () => {
  it('gives the slot back when the provider refuses, so an outage does not eat the day', async () => {
    const { p, fetcher } = provider({ status: 502, body: { detail: 'nope' } }, {
      diditDailySessionBudget: 2,
    });
    await expect(p.start(REF, fields)).rejects.toThrow();
    await expect(p.start(REF, fields)).rejects.toThrow();
    await expect(p.start(REF, fields)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('counts a slot the moment it is taken, so requests in flight together cannot overspend', async () => {
    let release: (v: unknown) => void = () => {};
    const gate = new Promise((r) => (release = r));
    const fetcher = jest.fn(async () => {
      await gate;
      return {
        ok: true,
        status: 201,
        json: async () => created,
        text: async () => '',
      };
    }) as any;
    const refusals = new DiditRefusalsService();
    const p = new DiditKycProvider(
      { diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 's', diditDailySessionBudget: 1 } as any,
      refusals,
      fetcher,
    );
    const first = p.start(REF, fields);
    await expect(p.start('GOTHER', fields)).rejects.toThrow(BUDGET_SENTENCE);
    release(null);
    await first;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('what boot says about a workflow with no AML step depends on whether AML is required', () => {
  const workflows = { status: 200, body: [{ workflow_id: 'wf-1', features: 'OCR + LIVENESS + FACE_MATCH + IP_ANALYSIS' }] };

  it('warns that the deployment cannot screen when AML is required', async () => {
    const { p } = provider(workflows, { kycRequireAml: true });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await p.onModuleInit();
      expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(/CANNOT SCREEN/);
      expect(log.mock.calls.map((c) => String(c[0])).join(' ')).not.toMatch(/AML is not required/);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('says identity alone may move funds when AML is not required, and does not call that a failure', async () => {
    const { p } = provider(workflows, { kycRequireAml: false });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await p.onModuleInit();
      expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).not.toMatch(/CANNOT SCREEN/);
      expect(log.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(/AML is not required \(KYC_REQUIRE_AML=false\)/);
    } finally {
      warn.mockRestore();
      log.mockRestore();
    }
  });

  it('warns when the workflow does perform AML but AML is not required, because a delivery with no screening would then open the gate unnoticed', async () => {
    const withAml = { status: 200, body: [{ workflow_id: 'wf-1', features: 'OCR + LIVENESS + FACE_MATCH + AML + IP_ANALYSIS' }] };
    const { p } = provider(withAml, { kycRequireAml: false });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await p.onModuleInit();
      expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toMatch(/no screening still opens the gate/);
    } finally {
      warn.mockRestore();
    }
  });

  it('tells the refusal counter whether the bound workflow performs AML, so the monitor knows whether an unscreened acceptance is drift or the expected shape', async () => {
    const withAml = { status: 200, body: [{ workflow_id: 'wf-1', features: 'OCR + LIVENESS + FACE_MATCH + AML + IP_ANALYSIS' }] };
    const noAml = { status: 200, body: [{ workflow_id: 'wf-1', features: 'OCR + LIVENESS + FACE_MATCH + IP_ANALYSIS' }] };
    const unreadable = { status: 502, body: { detail: 'nope' } };
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      for (const [reply, expected] of [[withAml, true], [noAml, false], [unreadable, undefined]] as const) {
        const { p, refusals } = provider(reply as any, { kycRequireAml: true });
        await p.onModuleInit();
        expect(refusals.state().performsAml).toBe(expected);
      }
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('the vendor key cannot be carried to another host by a followed redirect', () => {
  const withAml = {
    status: 200,
    body: [{ workflow_id: 'wf-1', features: 'OCR + LIVENESS + FACE_MATCH + AML + IP_ANALYSIS' }],
  };

  it('refuses a redirect on the session request, which carries the key in a header no runtime strips', async () => {
    const { p, fetcher } = provider({ status: 201, body: created });
    await p.start(REF, fields);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(DIDIT_SESSION_URL);
    expect(init.redirect).toBe('error');
  });

  it('refuses a redirect on the boot probe, which carries the same key', async () => {
    const { p, fetcher } = provider(withAml);
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await p.onModuleInit();
    } finally {
      log.mockRestore();
    }
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(DIDIT_WORKFLOWS_URL);
    expect(init.redirect).toBe('error');
  });
});
