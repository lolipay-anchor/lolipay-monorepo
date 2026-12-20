import { providerPageOrNull } from './provider-page';
import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { DiditRefusalsService } from '../monitoring/didit-refusals.service';
import { withInteractiveSentence } from '../sep24/interactive-sentence';
import { accountOf } from '../sep10/account-signers.service';
import { customerTag, customerTagKey } from './didit-signature';
import { KycDecision, KycProvider } from './kyc-provider';

export const DIDIT_SESSION_URL = 'https://verification.didit.me/v3/session/';
export const DIDIT_WORKFLOWS_URL = 'https://verification.didit.me/v3/workflows/';
export const DIDIT_TIMEOUT_MS = 10_000;
export const DIDIT_BOOT_PROBE_MS = 5_000;
export const DIDIT_WORKFLOW_RETRY_MS = 60_000;

export const SESSIONS_PER_ACCOUNT_PER_DAY = 5;
export const TOO_MANY_SESSIONS_SENTENCE = 'Five identity checks were started for this wallet account in the last 24 hours, which is the limit. Wait 24 hours, then try again.';

function accountKey(customerRef: string): string {
  try {
    return accountOf(customerRef);
  } catch {
    return customerRef;
  }
}

type Fetcher = (url: string, init: any) => Promise<any>;

const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH']);

class SlotHeld extends ServiceUnavailableException {}

const PARTNER_REFUSAL = 'lolipay could not start the check with Didit, our verification partner. Try again later.';
const BUDGET_REFUSAL =
  'lolipay can start only a limited number of identity checks in any 24 hours, and that limit has been reached, so yours was not started. Try again later. It can take up to a day.';

@Injectable()
export class DiditKycProvider implements KycProvider, OnModuleInit, OnModuleDestroy {
  constructor(
    private cfg: AppConfigService,
    private refusals: DiditRefusalsService,
    private fetcher: Fetcher = fetch,
  ) {}

  private started: { at: number; account: string }[] = [];
  private accountStarts: { at: number; account: string }[] = [];
  private workflowRetry: ReturnType<typeof setInterval> | null = null;

  private overBudget(): boolean {
    const cutoff = Date.now() - 86_400_000;
    this.started = this.started.filter((s) => s.at > cutoff);
    return this.started.length >= this.cfg.diditDailySessionBudget;
  }

  private refuse(reason: string, held = false): never {
    this.refusals.providerFailed(reason);
    throw held ? new SlotHeld(PARTNER_REFUSAL) : new ServiceUnavailableException(PARTNER_REFUSAL);
  }

  private logCause(what: string, e: any): void {
    new Logger('Kyc').warn(`${what}: ${String(e?.name)} ${String(e?.cause?.code ?? '')}`.trim());
  }

  async onModuleInit(): Promise<void> {
    if (await this.probeWorkflow()) return;
    this.workflowRetry = setInterval(() => {
      void this.probeWorkflow().then(
        (known) => {
          if (known) this.onModuleDestroy();
        },
        () => undefined,
      );
    }, DIDIT_WORKFLOW_RETRY_MS);
    this.workflowRetry.unref?.();
  }

  onModuleDestroy(): void {
    if (this.workflowRetry) clearInterval(this.workflowRetry);
    this.workflowRetry = null;
  }

  private async probeWorkflow(): Promise<boolean> {
    const log = new Logger('Kyc');
    let features: string | undefined;
    let listRead = false;
    try {
      const res = await this.fetcher(DIDIT_WORKFLOWS_URL, {
        headers: { 'x-api-key': this.cfg.diditApiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(DIDIT_BOOT_PROBE_MS),
      });
      if (res.ok) {
        const body: any = await res.json();
        const rows = Array.isArray(body) ? body : Array.isArray(body?.results) ? body.results : null;
        listRead = rows !== null;
        features = rows?.find((w: any) => w?.workflow_id === this.cfg.diditWorkflowId)?.features;
      }
    } catch {
      features = undefined;
    }

    if (typeof features !== 'string' && listRead) {
      log.error(
        'the vendor answered, but the workflow this deployment is bound to is not in the account\'s list, so whether it can screen cannot be known; check DIDIT_WORKFLOW_ID against the Didit console and restart — asking again would not change the answer',
      );
      return true;
    }
    if (typeof features !== 'string') {
      log.warn(
        `could not read which checks the configured verification workflow performs, so whether this deployment can screen is unknown; starting anyway and asking again every ${DIDIT_WORKFLOW_RETRY_MS / 1000} s`,
      );
      return false;
    }
    this.refusals.workflowPerformsAml(/\bAML\b/i.test(features));
    if (!/\bAML\b/i.test(features)) {
      if (this.cfg.kycRequireAml) {
        log.warn(
          `this deployment CANNOT SCREEN: the configured workflow performs ${features}, with no AML step, so no customer will ever be screened and every deposit will refuse; set KYC_REQUIRE_AML=false to accept identity checks alone`,
        );
      } else {
        log.log(`the configured verification workflow performs ${features}; AML is not required (KYC_REQUIRE_AML=false), so an accepted identity alone may move funds`);
      }
      return true;
    }
    if (!this.cfg.kycRequireAml) {
      log.warn(
        `the configured verification workflow performs ${features}, but AML is not required (KYC_REQUIRE_AML=false), so a delivery that carries no screening still opens the gate — a vendor payload that dropped aml_screenings would not be noticed here`,
      );
      return true;
    }
    log.log(`the configured verification workflow performs ${features}`);
    return true;
  }

  async start(customerRef: string, fields: Record<string, string>): Promise<KycDecision> {
    const apiKey = this.cfg.diditApiKey;
    const workflowId = this.cfg.diditWorkflowId;
    if (!apiKey || !workflowId) {
      this.refuse('identity verification is not configured');
    }

    const account = accountKey(customerRef);
    const cutoff = Date.now() - 86_400_000;
    this.accountStarts = this.accountStarts.filter((s) => s.at > cutoff);
    if (this.accountStarts.filter((s) => s.account === account).length >= SESSIONS_PER_ACCOUNT_PER_DAY) {
      throw withInteractiveSentence(
        new HttpException(TOO_MANY_SESSIONS_SENTENCE, HttpStatus.TOO_MANY_REQUESTS),
        TOO_MANY_SESSIONS_SENTENCE,
      );
    }

    if (!this.overBudget()) this.refusals.spendResumed();
    if (this.overBudget()) {
      const reason = `this anchor has used ${this.started.length} of its ${this.cfg.diditDailySessionBudget} starts in the last day, counting attempts whose result is unknown`;
      this.refusals.budgetExhausted(reason);
      throw new ServiceUnavailableException(this.cfg.diditDailySessionBudget > 0 ? BUDGET_REFUSAL : PARTNER_REFUSAL);
    }

    const reserved = { at: Date.now(), account };
    this.started.push(reserved);
    this.accountStarts.push(reserved);
    try {
      return await this.open(customerRef, fields);
    } catch (e) {
      const own = this.accountStarts.indexOf(reserved);
      if (own >= 0) this.accountStarts.splice(own, 1);
      const held = this.started.indexOf(reserved);
      if (held >= 0 && !(e instanceof SlotHeld)) this.started.splice(held, 1);
      throw e;
    }
  }

  private async open(customerRef: string, fields: Record<string, string>): Promise<KycDecision> {
    const apiKey = this.cfg.diditApiKey;
    const workflowId = this.cfg.diditWorkflowId;
    const init = {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({
        workflow_id: workflowId,
        vendor_data: `${customerRef}.${customerTag(customerTagKey(this.cfg), customerRef)}`,
        expected_details: {
          first_name: fields.first_name.trim(),
          last_name: fields.last_name.trim(),
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(DIDIT_TIMEOUT_MS),
    };
    let res: any;
    try {
      res = await this.fetcher(DIDIT_SESSION_URL, init);
    } catch (e: any) {
      this.logCause('the provider could not be reached', e);
      this.refuse('identity verification could not reach the provider', !NEVER_CONNECTED.has(e?.cause?.code));
    }

    if (!res.ok) {
      await res.text?.().catch(() => undefined);
      this.refuse('identity verification could not be started');
    }

    let session: any;
    try {
      session = await res.json();
    } catch (e: any) {
      this.logCause('the provider answer could not be read', e);
      this.refuse('identity verification could not read the provider answer', true);
    }
    if (!session?.session_id || !session?.url) {
      this.refuse('identity verification returned no session', true);
    }

    this.refusals.providerAnswered();
    if (!providerPageOrNull(String(session.url))) this.refusals.foreignProviderLink();
    return {
      status: 'PROCESSING',
      providerRef: String(session.session_id),
      verificationUrl: String(session.url),
    };
  }
}
