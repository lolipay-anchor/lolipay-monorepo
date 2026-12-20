import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { DiditKycProvider } from './didit-kyc-provider';

const REF = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const fields = { first_name: 'Budi', last_name: 'Santoso', email_address: 'b@example.com', id_type: 'id_card', id_country_code: 'IDN' };

function provider(url: string) {
  const fetcher = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({ session_id: 'sess-1', url }), text: async () => '' })) as any;
  const config = { diditApiKey: 'k', diditWorkflowId: 'wf', diditWebhookSecret: 's', diditDailySessionBudget: 200, kycRequireAml: true } as any;
  const refusals = new DiditRefusalsService();
  return { p: new DiditKycProvider(config, refusals, fetcher), refusals };
}

describe('a link on a host that is not the provider is reported, and costs nothing else', () => {
  it('counts the foreign link, apart from failures to open a session, and still opens the session', async () => {
    const { p, refusals } = provider('https://kyc.brand.example/u/1');
    const decision = await p.start(REF, fields);
    expect(decision.status).toBe('PROCESSING');
    expect(refusals.state().foreignLinks).toBe(1);
    expect(refusals.state().providerFailures).toBe(0);
  });

  it('leaves the budget and the limit of five exactly as a good link leaves them', async () => {
    const good = provider('https://verify.didit.me/u/1');
    const foreign = provider('https://kyc.brand.example/u/1');
    await good.p.start(REF, fields);
    await foreign.p.start(REF, fields);
    expect((foreign.p as any).started).toHaveLength((good.p as any).started.length);
    expect(foreign.refusals.state().overBudget).toBe(0);
    expect(good.refusals.state().foreignLinks).toBe(0);
  });
});
