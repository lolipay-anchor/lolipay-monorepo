import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { Alert, AlertsService, Urgency, familyOf } from './alerts.service';
import { DiditRefusalsService, OUT_OF_SESSION_CAP } from './didit-refusals.service';
import { HIT_REFUSAL, acceptedUnscreenedSince, deliveredButUnreadable, refusedAfterDelivery, screeningDidNotRun } from '../kyc/screening-requirement';
import { OutboxService } from '../outbox/outbox.service';
import { StellarReadService } from '../stellar/stellar-read.service';
import { AttestorService } from '../stellar/attestor.service';
import { AppConfigService } from '../config/app-config.service';
import { baseUnitsToUsdcString } from '../money/money';
import { cooldownFloorSecs, LONGEST_TAIL_PAST_SETTLEMENT_SECS, SLASH_CEILING_PAST_POST_SETTLE_SECS } from '../config/contract-limits';
import { refundOpensAt } from '../order/dispute.util';
import { checkAnchorIdentity } from '../anchor/consistency';
import { HEARTBEAT_STALE_MS, matchableLpWhere, withoutPresence } from '../matching/matching.service';
import {
  ALERT_SAMPLE_LIMIT,
  ATTESTATION_AUDIT_ACTION,
  ATTESTATION_FAILURE_WINDOW_MS,
  ATTESTOR_LOW_BALANCE_STROOPS,
  ATTESTOR_LOW_BALANCE_XLM,
  AlertHistory,
  DISPUTE_STALE_DAYS,
  DISPUTE_URGENT_HOURS,
  SLASH_SCAN_LIMIT,
  alertAgeSentence,
  attestationDidNotSucceed,
  describeAttestationAttempt,
  formatXlm,
  windowWords,
  slashCandidatesWhere,
  fiatPaymentOverdueWhere,
  nowSeconds,
  openDisputesWhere,
  releaseOverdueWhere,
} from './monitoring.conditions';

const INDEXER_LAG_ALERT_SECONDS = 120;

const DISPUTE_URGENT_ADVICE =
  'Ask the resolver first: can they decide? Ask any side that was not asked. ' +
  'Sign nothing against a side before it answers or its answer time ends. ' +
  'Then the contract admin signs only if the resolver cannot decide, or the signing time in the e-mail thread has passed. ' +
  'If the thread has none, add it now. ' +
  'If a stake payment is still possible, sign it right after the verdict. Steps: ADR 0061, decision 2.';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function utcToTheMinute(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

function stakePaymentSentence(o: { settledAt?: Date | null; postSettleDeadline?: bigint | null }): string {
  const ceiling = o.postSettleDeadline
    ? Number(o.postSettleDeadline) * 1000 + SLASH_CEILING_PAST_POST_SETTLE_SECS * 1000
    : o.settledAt
      ? o.settledAt.getTime() + LONGEST_TAIL_PAST_SETTLEMENT_SECS * 1000
      : null;
  if (ceiling === null) return '';
  if (Date.now() > ceiling) {
    return ` It is settled, and no stake payment is possible any more: that ended on ${utcToTheMinute(ceiling)} at the latest. A verdict is still needed, but it moves no USDC.`;
  }
  return ` It is settled: if the provider has the USDC, a stake payment is possible until ${utcToTheMinute(ceiling)} at the latest.`;
}

function depositOverdueText(o: { id: string; tradeId: string; payDeadline: bigint; confirmDeadline: bigint }): string {
  const markableUntilSecs = Number(refundOpensAt({ flow: 'TOP_UP', payDeadline: o.payDeadline, confirmDeadline: o.confirmDeadline }));
  const until = utcToTheMinute(markableUntilSecs * 1000);
  if (Math.floor(Date.now() / 1000) <= markableUntilSecs) {
    return (
      `order ${o.id} (trade ${o.tradeId}) is a deposit past its pay deadline, and the rupiah is not marked as paid. It can be marked until ${until}. ` +
      'Ask the customer for the transfer receipt. Press "Mark as paid on chain" on this order in the console only if the receipt shows the right amount and reference, never because nobody answered. ' +
      'The provider can also confirm receipt until then. If nobody does, the USDC can go back to the provider; after that the customer can open a dispute, for a limited time.'
    );
  }
  return (
    `order ${o.id} (trade ${o.tradeId}) is a deposit that was not marked as paid. The time for it ended on ${until}, so nobody can mark it now. ` +
    'The USDC can go back to the provider, but this has not happened yet: check auto-refund. ' +
    'If the customer says they paid, ask them to keep the receipt. They can open a dispute only after the refund, and only for a limited time.'
  );
}

const OUT_OF_SESSION_REFUSAL_ADVICE =
  'None of these was saved, so someone approved before may still trade. ' +
  'Was the Didit webhook secret replaced after these sessions opened? If not, do nothing. ' +
  'If so, find each in Didit. Act only if its vendor data is a wallet address, sometimes a colon and a number, then a dot and 64 characters: suspend the provider if that person is one. ' +
  'A user cannot be refused from the console. ' +
  '"none" names no session.';

export const MONITORING_ALERT_SCOPE = [
  'no_lp_matchable',
  'open_dispute',
  'release_overdue',
  'fiat_payment_overdue',
  'indexer_stalled',
  'delivery_failing',
  'slash_window_open',
  'cooldown_below_floor',
  'anchor_identity',
  'didit_deliveries_refused',
  'didit_approval_overruled',
  'didit_screening_unavailable',
  'didit_refused_last_day',
  'didit_out_of_session_deliveries',
  'didit_sanctions_match',
  'didit_unscreened_acceptances_last_day',
  'didit_provider_unreachable',
  'didit_foreign_link',
  'didit_deliveries_unauthenticated',
  'didit_budget_exhausted',
  'attestation_failed',
  'attestor_balance_low',
  'monitoring_blind',
];

@Injectable()
export class MonitoringService {
  private readonly log = new Logger('Monitoring');
  constructor(
    private prisma: PrismaService,
    private alerts: AlertsService,
    private diditRefusals: DiditRefusalsService,
    private outbox: OutboxService,
    private stellar: StellarReadService,
    private cfg: AppConfigService,
    private attestor?: AttestorService,
  ) {}

  async slashWindowAlerts(
    now: Date = new Date(),
    incomplete: Set<string> = new Set(),
  ): Promise<Alert[]> {
    const candidates = await this.prisma.order.findMany({
      where: slashCandidatesWhere(now),
      select: { id: true, tradeId: true, contractId: true, usdcAmount: true, flow: true, settledStatus: true },
      orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
      take: SLASH_SCAN_LIMIT,
    });

    const nowSecs = BigInt(Math.floor(now.getTime() / 1000));
    const out: Alert[] = [];

    if (candidates.length >= SLASH_SCAN_LIMIT) {
      incomplete.add('slash_window_open');
      out.push({
        key: 'slash_window_open:overflow',
        fingerprint: 'at-limit',
        urgency: 'urgent',
        text: `at least ${SLASH_SCAN_LIMIT} settled trades are in scope for recovery — the scan is truncated and nothing in this family will be reported as cleared until it is not`,
      });
    }
    for (const o of candidates) {
      if ((o.flow === 'TOP_UP' && o.settledStatus === 'RELEASED') || (o.flow === 'WITHDRAW' && o.settledStatus === 'REFUNDED')) continue;
      const contractId = o.contractId ?? this.cfg.escrowContractId;
      let chain;
      try {
        chain = await this.stellar.getTradeStatusStrict(contractId, o.tradeId);
      } catch {
        incomplete.add('slash_window_open');
        continue;
      }
      if (!chain?.liabilityEstablished) continue;
      const deadline = chain.slashDeadline ?? 0n;
      if (deadline === 0n || nowSecs > deadline) continue;

      let recovered = 0n;
      try {
        recovered = await this.stellar.getSlashedSoFar(o.tradeId);
      } catch {
        incomplete.add('slash_window_open');
        continue;
      }
      if (recovered >= o.usdcAmount) continue;

      const minutesLeft = Number(deadline - nowSecs) / 60;
      out.push({
        key: `slash_window_open:${o.id}`,
        fingerprint: bucketOf(minutesLeft),
        urgency: 'urgent',
        text: `order ${o.id} (trade ${o.tradeId}): a dispute was decided for the user, and the provider holds the USDC. Up to ${baseUnitsToUsdcString(o.usdcAmount - recovered)} USDC can still be paid to the user from the provider's stake. The resolver or the contract admin must sign it within ${Math.floor(minutesLeft)} minute(s). Nothing pays it automatically.`,
      });
    }
    return out;
  }

  async metrics() {
    const nowSec = nowSeconds();
    const [grouped, openDisputes, stuckFiatPaid, overdueFunded, indexer] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.order.count({ where: openDisputesWhere() }),
      this.prisma.order.count({ where: releaseOverdueWhere(nowSec) }),
      this.prisma.order.count({ where: fiatPaymentOverdueWhere(nowSec) }),
      this.prisma.indexerState.findUnique({ where: { id: 1 } }),
    ]);

    const byStatus: Record<string, number> = {};
    for (const g of grouped) byStatus[g.status] = g._count._all;
    const indexerLagSeconds = indexer?.updatedAt
      ? Math.round((Date.now() - indexer.updatedAt.getTime()) / 1000)
      : null;

    return {
      generated_at: new Date().toISOString(),
      orders_by_status: byStatus,
      open_disputes: openDisputes,
      release_overdue: stuckFiatPaid,
      fiat_payment_overdue: overdueFunded,
      indexer_lag_seconds: indexerLagSeconds,
    };
  }

  protected checkAnchor(domain: string): Promise<string[]> {
    return checkAnchorIdentity(domain);
  }

  private running = false;

  @Cron(CronExpression.EVERY_5_MINUTES)
  async checkAndAlert() {
    if (this.running) return;
    this.running = true;
    try {
      await this.runCheck();
    } finally {
      this.running = false;
    }
  }

  private async raiseBlind(text: string): Promise<void> {
    await this.alerts.raise(
      MONITORING_ALERT_SCOPE,
      [{ key: 'monitoring_blind', fingerprint: 'all', urgency: 'urgent', text }],
      new Set(MONITORING_ALERT_SCOPE),
    );
  }

  private async runCheck() {
    let m: Awaited<ReturnType<MonitoringService['metrics']>>;
    try {
      m = await this.metrics();
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.log.error(`metrics query failed: ${why}`);
      await this.raiseBlind(
        `this coordinator could not read the counts every one of its checks is built on (${why}), so not one of them ran this tick — nothing here is clear, it is unread, and nothing will be reported as cleared until it can be read again`,
      );
      return;
    }

    const incomplete = new Set<string>();
    let alerts: Alert[];
    try {
      alerts = await this.buildAlerts(m, incomplete);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      this.log.error(`alert conditions could not be read: ${why}`);
      await this.raiseBlind(
        `the alert conditions could not be read (${why}), so every check this coordinator performs is blind this tick — nothing here is clear, it is unread, and nothing will be reported as cleared until it can be read again`,
      );
      return;
    }
    if (alerts.length === 0) {
      this.log.log(
        `ok — disputes:${m.open_disputes} release_overdue:${m.release_overdue} indexer_lag:${m.indexer_lag_seconds}s`,
      );
    } else {
      this.log.warn(`⚠️ lolipay coordinator: ${alerts.map((a) => a.text).join(' · ')}`);
    }

    await this.alerts.raise(MONITORING_ALERT_SCOPE, alerts, incomplete);
    this.diditRefusals.seen();
  }

  async buildAlerts(
    m: Awaited<ReturnType<MonitoringService['metrics']>>,
    incomplete: Set<string> = new Set(),
  ): Promise<Alert[]> {
    const nowSec = nowSeconds();
    const [disputes, releaseOverdue, fiatOverdue] = await Promise.all([
      this.sample(openDisputesWhere()),
      this.sample(releaseOverdueWhere(nowSec)),
      this.sample(fiatPaymentOverdueWhere(nowSec)),
    ]);

    const overflow: Alert[] = [];
    const noteOverflow = (kind: string, sampled: unknown[], label: string) => {
      if (sampled.length < ALERT_SAMPLE_LIMIT) return;
      incomplete.add(kind);
      overflow.push({
        key: `${kind}:overflow`,
        fingerprint: 'at-limit',
        urgency: 'routine',
        text: `at least ${ALERT_SAMPLE_LIMIT} ${label} — the list is truncated and nothing in this family will be reported as cleared until it is not`,
      });
    };
    noteOverflow('open_dispute', disputes, 'open disputes');
    noteOverflow('release_overdue', releaseOverdue, 'orders past their confirm deadline');
    noteOverflow('fiat_payment_overdue', fiatOverdue, 'orders still FUNDED past their deadline');

    let adviceGiven = false;
    const alerts: Alert[] = [
      ...overflow,
      ...disputes.map((o) => {
        const since = o.disputeAt ?? o.createdAt;
        const days = Math.floor((Date.now() - since.getTime()) / (24 * 60 * 60 * 1000));
        const stale = days >= DISPUTE_STALE_DAYS;
        const hours = o.disputeAt ? Math.floor((Date.now() - o.disputeAt.getTime()) / (60 * 60 * 1000)) : 0;
        const overdue = !stale && hours >= DISPUTE_URGENT_HOURS;
        const text = stale
          ? `order ${o.id} (trade ${o.tradeId}) has been disputed for ${days} days and nobody has resolved it — the escrow entry expires 45 days after its last write, after which the funds need a ledger restore`
          : overdue
            ? `order ${o.id} (trade ${o.tradeId}) has been disputed for ${hours} hours and nobody has resolved it.${stakePaymentSentence(o)}${adviceGiven ? '' : ` ${DISPUTE_URGENT_ADVICE}`}`
            : `order ${o.id} (trade ${o.tradeId}) is disputed. Ask both sides now, unless the e-mail thread shows it was done. Write the answer time there.${stakePaymentSentence(o)}`;
        if (overdue) adviceGiven = true;
        return {
          key: `open_dispute:${o.id}`,
          fingerprint: stale ? 'stale' : overdue ? 'day' : 'open',
          urgency: (stale || overdue ? 'urgent' : 'routine') as Urgency,
          text,
        };
      }),
      ...releaseOverdue.map((o) => ({
        key: `release_overdue:${o.id}`,
        fingerprint: o.id,
        urgency: 'routine' as Urgency,
        text: `order ${o.id} (trade ${o.tradeId}) is past its confirm deadline, release overdue`,
      })),
      ...fiatOverdue.map((o) => ({
        key: `fiat_payment_overdue:${o.id}`,
        fingerprint: o.id,
        urgency: 'routine' as Urgency,
        text:
          o.flow === 'TOP_UP'
            ? depositOverdueText(o)
            : `order ${o.id} (trade ${o.tradeId}) is still FUNDED past its deadline — the fiat has not been marked as paid`,
      })),
    ];

    try {
      if (m.indexer_lag_seconds == null || m.indexer_lag_seconds > INDEXER_LAG_ALERT_SECONDS) {
        incomplete.add('slash_window_open');
      }
    try {
      const matchable = matchableLpWhere(this.cfg.kycRequireAml);
      if ((await this.prisma.lp.count({ where: matchable })) === 0) {
        const waiting = (await this.prisma.lp.count({ where: withoutPresence(matchable) })) > 0;
        const fingerprint = waiting ? 'none_online' : 'none';
        const history = await this.noLpMatchableHistory(fingerprint);
        alerts.push({
          key: 'no_lp_matchable',
          fingerprint,
          urgency: waiting ? 'routine' : 'urgent',
          text: waiting
            ? 'Nobody can open a new top-up or withdrawal right now. ' +
              `At least one approved provider has an accepted identity check and an active payment method, but none is both switched to Online and checking in. Either the toggle is off, or it is on but the app has not checked in for ${HEARTBEAT_STALE_MS / 1000} seconds, usually because it is closed. ` +
              'What to do: ask whoever runs that provider wallet (contact is on the LPs page of the admin console) to open the provider app, sign in, switch to Online and keep it open. ' +
              'If they say it already is, open the provider app yourself, because it may be down. ' +
              'This alert does not check stake or order size. If it clears and orders are still refused, ask them to check "Ready to receive orders" in their app. ' +
              `${alertAgeSentence(history)}.`
            : 'Nobody can open a new top-up or withdrawal right now, and opening a provider app will not be enough to fix it. ' +
              'No provider has all three: approval, an identity check accepted for their own wallet, and an active payment method. ' +
              'What to do: open the LPs page of the admin console. If no provider is APPROVED, approve one you have vetted. ' +
              'If one is, ask them to finish what is missing under "Ready to receive orders" in the provider app, because you cannot do it for them. If their identity was refused, it cannot be retried, so use another provider. ' +
              'This alert does not check stake or order size. If it clears and orders are still refused, ask them to check that same list. ' +
              `${alertAgeSentence(history)}.`,
        });
      }
    } catch (e) {
      incomplete.add('no_lp_matchable');
      alerts.push({
        key: 'no_lp_matchable',
        fingerprint: 'unreadable',
        urgency: 'urgent',
        text:
          `the count of matchable liquidity providers could not be read (${e instanceof Error ? e.message : String(e)}) — ` +
          `this check is blind, and while it is blind an outage of the whole order path would go unreported.`,
      });
    }

      alerts.push(...(await this.slashWindowAlerts(new Date(), incomplete)));
    } catch (e) {
      this.log.error(
        `could not check for open slash windows: ${e instanceof Error ? e.message : String(e)}`,
      );
      incomplete.add('slash_window_open');
    }

    try {
      const stuck = await this.outbox.stuckCounts();
      if (stuck.failed > 0 || stuck.stalled > 0) {
        alerts.push({
          key: 'delivery_failing',
          fingerprint: `${stuck.failed}/${stuck.stalled}`,
          urgency: 'routine',
          text: `${stuck.failed} message(s) gave up in the last 3.55 hours and ${stuck.stalled} have been waiting too long — something this service tried to tell you did not arrive`,
        });
      }
    } catch (e) {
      incomplete.add('delivery_failing');
      this.log.warn(
        `could not count the messages this service failed to deliver: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    try {
      const attempts = await this.prisma.adminAudit.findMany({
        where: {
          action: ATTESTATION_AUDIT_ACTION,
          createdAt: { gte: new Date(Date.now() - ATTESTATION_FAILURE_WINDOW_MS) },
        },
        select: { id: true, targetId: true, createdAt: true, before: true, after: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: ALERT_SAMPLE_LIMIT,
      });
      if (attempts.length >= ALERT_SAMPLE_LIMIT) {
        incomplete.add('attestation_failed');
        alerts.push({
          key: 'attestation_failed:overflow',
          fingerprint: 'at-limit',
          urgency: 'routine',
          text: `at least ${ALERT_SAMPLE_LIMIT} attestation attempts in the last ${windowWords(ATTESTATION_FAILURE_WINDOW_MS)} — the list is truncated and nothing in this family will be reported as cleared until it is not`,
        });
      }
      for (const attempt of attempts) {
        if (!attestationDidNotSucceed(attempt.after)) continue;
        const { orderId, tradeId, outcome } = describeAttestationAttempt(attempt);
        alerts.push({
          key: `attestation_failed:${attempt.id}`,
          fingerprint: outcome,
          urgency: 'urgent',
          text: `order ${orderId} (trade ${tradeId}) had an attestation attempt at ${attempt.createdAt.toISOString()} that was not recorded as a success (${outcome}) — check its on-chain status before trying again`,
        });
      }
    } catch (e) {
      incomplete.add('attestation_failed');
      this.log.warn(
        `could not read the attestation attempts of the last hour: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    try {
      if (this.attestor) {
        const stroops = await this.attestor.nativeBalanceStroops();
        if (stroops === null) {
          incomplete.add('attestor_balance_low');
          this.log.warn('no usable attestor key is configured on this coordinator, so the balance of its account cannot be read');
        } else if (stroops < ATTESTOR_LOW_BALANCE_STROOPS) {
          alerts.push({
            key: 'attestor_balance_low',
            fingerprint: 'low',
            urgency: 'routine',
            text: `the attestor account holds ${formatXlm(stroops)} XLM, below the ${ATTESTOR_LOW_BALANCE_XLM} XLM this anchor treats as low — every confirmation a provider or the operator makes is sent from this account and its fee is paid from this balance, so once it cannot pay, none can be submitted`,
          });
        }
      }
    } catch (e) {
      incomplete.add('attestor_balance_low');
      this.log.warn(
        `could not read the balance of the attestor account: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    try {
      const cfg = await this.prisma.config.findUnique({ where: { id: 1 } });
      if (cfg) {
        const floor = cooldownFloorSecs(cfg.payWindowSecs, cfg.confirmWindowSecs);
        const deployed = await this.stellar.stakingCooldownSecs();
        if (deployed < floor) {
          alerts.push({
            key: 'cooldown_below_floor',
            fingerprint: `${deployed}/${floor}`,
            urgency: 'urgent',
            text: `the staking contract runs a ${deployed}s cooldown but these windows need at least ${floor}s — a provider can withdraw its bond before a verdict against it can be acted on`,
          });
        }
      }
    } catch (e) {
      incomplete.add('cooldown_below_floor');
      this.log.warn(
        `could not check the deployed cooldown against the floor: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    if (this.cfg.anchorHomeDomain) {
      try {
        for (const problem of await this.checkAnchor(this.cfg.anchorHomeDomain)) {
          alerts.push({
            key: 'anchor_identity',
            fingerprint: problem,
            urgency: 'urgent',
            text: `the anchor no longer agrees with what it publishes about itself: ${problem}`,
          });
        }
      } catch (e) {
        incomplete.add('anchor_identity');
        this.log.warn(
          `could not ask the anchor whether it agrees with itself: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

    const refusals = this.diditRefusals.state();
    if (refusals.count > 0) {
      alerts.push({
        key: 'didit_deliveries_refused',
        fingerprint: refusals.lastReason ?? 'unknown',
        urgency: 'urgent',
        text:
          `${refusals.count} identity verification deliveries were refused since the last check ` +
          `— the most recent because ${refusals.lastReason}. While this continues no trade can be opened, in either direction.`,
      });
    }

    try {
      const unreadable = await this.prisma.kycVerification.count({ where: deliveredButUnreadable() });
      if (unreadable > 0) {
        alerts.push({
          key: 'didit_approval_overruled',
          fingerprint: `${10 ** Math.floor(Math.log10(unreadable))}+`,
          urgency: unreadable >= 10 ? 'urgent' : 'routine',
          text:
            `${unreadable} customers had a delivery whose screening this anchor could not read, whatever the vendor decided, so they were asked to verify again ` +
            `— one is a stray payload; ten or more marked at once, or a number that keeps growing, means the vendor's payload shape has changed and every new customer will loop until the reader is updated`,
        });
      }
    } catch (e) {
      incomplete.add('didit_approval_overruled');
      this.log.warn(`could not count the deliveries this anchor could not read: ${e instanceof Error ? e.message : String(e)}`);
    }

    try {
      const unscreened = await this.prisma.kycVerification.count({ where: screeningDidNotRun() });
      if (unscreened > 0) {
        alerts.push({
          key: 'didit_screening_unavailable',
          fingerprint: `${10 ** Math.floor(Math.log10(unscreened))}+`,
          urgency: unscreened >= 10 ? 'urgent' : 'routine',
          text:
            `${unscreened} customers are waiting on a screening the vendor could not run and have been asked to verify again ` +
            `— ten or more marked at once means the vendor's screening provider was down for them, a number that keeps growing means it still is, and nothing in this anchor fixes that`,
        });
      }
    } catch (e) {
      incomplete.add('didit_screening_unavailable');
      this.log.warn(`could not count the screenings the vendor could not run: ${e instanceof Error ? e.message : String(e)}`);
    }

    try {
      const refused = await this.prisma.kycVerification.count({
        where: refusedAfterDelivery(new Date(Date.now() - 24 * 60 * 60 * 1000)),
      });
      if (refused > 0) {
        alerts.push({
          key: 'didit_refused_last_day',
          fingerprint: `${10 ** Math.floor(Math.log10(refused))}+`,
          urgency: refused >= 10 ? 'urgent' : 'routine',
          text:
            `${refused} refusals were written after a provider delivery in the last 24 hours — each is permanent and this anchor has no way to lift it; ` +
            `the row keeps its reason until the customer erases it; ten or more in a day is either a real wave or a vendor field this anchor misreads, so read one delivery before trusting the number`,
        });
      }
    } catch (e) {
      incomplete.add('didit_refused_last_day');
      this.log.warn(`could not count the refusals of the last day: ${e instanceof Error ? e.message : String(e)}`);
    }

    try {
      const sanctionsWhere = { status: 'REJECTED' as const, rejectionReason: HIT_REFUSAL, updatedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } };
      const matched = await this.prisma.kycVerification.count({ where: sanctionsWhere });
      if (matched > 0) {
        const newest = await this.prisma.kycVerification.findFirst({
          where: sanctionsWhere,
          orderBy: { updatedAt: 'desc' },
          select: { updatedAt: true },
        });
        alerts.push({
          key: 'didit_sanctions_match',
          fingerprint: newest ? newest.updatedAt.toISOString() : String(matched),
          urgency: 'routine',
          text:
            `A sanctions or watchlist match was recorded for ${matched} ${matched === 1 ? 'customer' : 'customers'} in the last 24 hours. ` +
            `${matched === 1 ? 'That customer is' : 'Each of them is'} refused. Read the match in Didit before you do anything else about that person, and do not set the refusal back.`,
        });
      }
    } catch (e) {
      incomplete.add('didit_sanctions_match');
      this.log.warn(`could not count the sanctions matches of the last day: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (refusals.outOfSession >= 3 || refusals.outOfSessionRefusals >= 1) {
      const n = refusals.outOfSession;
      const atCap = (count: number) => (count >= OUT_OF_SESSION_CAP ? `${count} or more` : String(count));
      const refusalsNote =
        refusals.outOfSessionRefusals > 0
          ? `, including ${atCap(refusals.outOfSessionRefusals)} ${refusals.outOfSessionRefusals === 1 ? 'refusal' : 'refusals'} (most recent sessions first: ${refusals.outOfSessionRefusalSessions.join(', ')})`
          : '';
      alerts.push({
        key: 'didit_out_of_session_deliveries',
        fingerprint: [`${10 ** Math.floor(Math.log10(n))}+`, ...refusals.outOfSessionRefusalSessions.slice(0, 1)].join('/'),
        urgency: 'routine',
        text:
          `${atCap(n)} ${n === 1 ? 'delivery' : 'deliveries'} in the last 24 hours ${n === 1 ? 'was' : 'were'} dropped${refusalsNote}. ` +
          `${refusals.outOfSessionRefusals > 0 ? OUT_OF_SESSION_REFUSAL_ADVICE : 'None of them was a refusal, so no session has to be looked up.'} ` +
          `Most recent reason: ${refusals.outOfSessionReason}.`,
      });
    }

    if (refusals.performsAml === undefined) {
      alerts.push({
        key: 'didit_unscreened_acceptances_last_day',
        fingerprint: 'unknown',
        urgency: 'routine',
        text:
          'boot could not read which checks the bound verification workflow performs, so whether an unscreened acceptance is drift is unknown ' +
          '— the coordinator asks the vendor again every minute and this clears on its own once it knows; if it stays, read the workflow in the Didit console and check DIDIT_WORKFLOW_ID',
      });
    } else if (refusals.performsAml) {
      try {
        const unscreened = await this.prisma.kycVerification.count({
          where: acceptedUnscreenedSince(new Date(Date.now() - 24 * 60 * 60 * 1000)),
        });
        if (unscreened > 0) {
          alerts.push({
            key: 'didit_unscreened_acceptances_last_day',
            fingerprint: `${10 ** Math.floor(Math.log10(unscreened))}+`,
            urgency: !this.cfg.kycRequireAml || unscreened >= 10 ? 'urgent' : 'routine',
            text:
              `${unscreened} acceptances delivered in the last 24 hours carried no screening although the bound workflow performs AML ` +
              `— under KYC_REQUIRE_AML=false those customers can already move funds unscreened; the vendor's payload has probably dropped or moved aml_screenings, so read one delivery. ` +
              `A clear means no such delivery landed in the window, not that the reader is fixed`,
          });
        }
      } catch (e) {
        incomplete.add('didit_unscreened_acceptances_last_day');
        this.log.warn(`could not count the unscreened acceptances of the last day: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    if (refusals.unauthenticated > 0) {
      alerts.push({
        key: 'didit_deliveries_unauthenticated',
        fingerprint: refusals.unauthenticatedReason ?? 'unknown',
        urgency: 'routine',
        text:
          `${refusals.unauthenticated} deliveries arrived that this anchor could not authenticate ` +
          `— the most recent because ${refusals.unauthenticatedReason}. Either the shared secret has ` +
          `drifted from the provider's, or something is posting to the endpoint.`,
      });
    }

    if (refusals.overBudget > 0) {
      alerts.push({
        key: 'didit_budget_exhausted',
        fingerprint: 'budget',
        urgency: 'urgent',
        text:
          `${refusals.overBudget} customers were turned away because ${refusals.budgetReason}. ` +
          `This is the ceiling this anchor was configured with.`,
      });
    }

    if (refusals.foreignLinks > 0) {
      const n = refusals.foreignLinks;
      alerts.push({
        key: 'didit_foreign_link',
        fingerprint: `${10 ** Math.floor(Math.log10(n))}+`,
        urgency: 'urgent',
        text:
          `${n >= OUT_OF_SESSION_CAP ? `${n} or more` : n} ${n === 1 ? 'verification' : 'verifications'} opened in the last 24 hours ` +
          `returned a link that is not on verify.didit.me. The sessions exist, but no customer is shown that link, so none of them can finish. ` +
          `Check whether Didit has moved its verification pages before anyone else starts one.`,
      });
    }

    if (refusals.providerFailures > 0) {
      alerts.push({
        key: 'didit_provider_unreachable',
        fingerprint: refusals.providerReason ?? 'unknown',
        urgency: 'urgent',
        text:
          `${refusals.providerFailures} attempts to start an identity verification did not ` +
          `produce a session — the most recent because ${refusals.providerReason}. ` +
          `No new customer can begin verification while this continues.`,
      });
    }

    if (m.indexer_lag_seconds == null) {
      alerts.push({
        key: 'indexer_stalled',
        fingerprint: 'never',
        urgency: 'urgent',
        text: 'indexer has never run',
      });
    } else if (m.indexer_lag_seconds > INDEXER_LAG_ALERT_SECONDS) {
      alerts.push({
        key: 'indexer_stalled',
        fingerprint: 'lagging',
        urgency: 'urgent',
        text: `indexer lag ${m.indexer_lag_seconds}s (stalled?)`,
      });
    }

    const silentlyBlind = [...incomplete]
      .filter((family) => !alerts.some((a) => familyOf(a.key) === family))
      .sort();
    if (silentlyBlind.length > 0) {
      alerts.unshift({
        key: 'monitoring_blind',
        fingerprint: silentlyBlind.join(','),
        urgency: 'urgent',
        text:
          `${silentlyBlind.length} check(s) could not read what they watch this tick and raised nothing of their own: ${silentlyBlind.join(', ')} ` +
          `— each of those is unread rather than clear, so nothing in them will be reported as cleared and their silence proves nothing`,
      });
    }
    return alerts;
  }

  private async noLpMatchableHistory(fingerprint: string): Promise<AlertHistory> {
    try {
      const row = await this.prisma.alertState.findUnique({ where: { key: 'no_lp_matchable' } });
      return row && row.fingerprint === fingerprint
        ? { kind: 'known', firstSeenAt: row.firstSeenAt, sendCount: row.sendCount }
        : { kind: 'first' };
    } catch {
      return { kind: 'unreadable' };
    }
  }

  private async sample(
    where: Prisma.OrderWhereInput,
  ): Promise<{ id: string; tradeId: string; flow: string; payDeadline: bigint; confirmDeadline: bigint; disputeAt: Date | null; createdAt: Date; settledAt: Date | null; postSettleDeadline: bigint | null }[]> {
    return this.prisma.order.findMany({
      where,
      select: { id: true, tradeId: true, flow: true, payDeadline: true, confirmDeadline: true, disputeAt: true, createdAt: true, settledAt: true, postSettleDeadline: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: ALERT_SAMPLE_LIMIT,
    });
  }

}

function bucketOf(minutesLeft: number): string {
  if (minutesLeft <= 15) return 'under-15m';
  if (minutesLeft <= 60) return 'under-1h';
  if (minutesLeft <= 6 * 60) return 'under-6h';
  return 'over-6h';
}
