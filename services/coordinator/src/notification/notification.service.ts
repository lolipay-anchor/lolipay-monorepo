import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import type { OrderStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.gateway';
import { OutboxService } from '../outbox/outbox.service';
import { PersonService } from '../person/person.service';
import { EMAIL_OUTBOX_KIND } from '../email/email.service';
import { signingCutoffSecs } from '../config/contract-limits';
import { refundOpensAt, postSettleDeadlineMs } from '../order/dispute.util';
import { formatDeadline } from '../sep24/interactive-page';
import { decidedMessage, DecidedInput, PROVIDER_STAKE_SENTENCE } from './dispute-decided';

const NOTIFICATIONS_PAGE_SIZE = 50;
const NOTIFICATIONS_ORDER: Prisma.NotificationOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

type Role = 'user' | 'lp';
export interface NoticeOrder {
  id: string;
  userAddress: string;
  lpWallet: string | null;
  lpId?: string | null;
  flow: string;
  settledAt?: Date | null;
  postSettleDeadline?: bigint | null;
  payDeadline?: bigint | number | null;
  confirmDeadline?: bigint | number | null;
  disputeClosedAt?: Date | null;
  settledStatus?: string | null;
}
interface Ref {
  id: string;
  postSettleDeadline?: bigint | null;
  payDeadline?: bigint | number | null;
  confirmDeadline?: bigint | number | null;
  disputeClosedAt?: Date | null;
  settledStatus?: string | null;
}

export function caseOf(id: string): string {
  return `#${id.slice(-6).toUpperCase()}`;
}

function returnClause(flow: string, ref: Ref, word: 'cancelled' | 'closed' = 'cancelled'): string {
  const at =
    ref.payDeadline != null && ref.confirmDeadline != null
      ? `after ${formatDeadline(refundOpensAt({ flow, payDeadline: BigInt(ref.payDeadline), confirmDeadline: BigInt(ref.confirmDeadline) }))}`
      : 'once the escrow allows it';
  return `If no USDC left your wallet for this order, there is nothing to get back. If it did leave, or still leaves, and the order stays ${word}, it is in the escrow, and ${at} anyone can send the transaction that returns it to your wallet in full. This does not always happen by itself. If it does not come back, write to support@lolipay.app.`;
}

function providerClosedBody(isBuy: boolean, ref: Ref): string {
  return isBuy
    ? `Do not lock USDC for this order now. If you already signed the lock, it can still go through. If the order then opens again, you get a new notice. ${returnClause('TOP_UP', ref, 'closed')}`
    : "Do not send rupiah for it. If the user's lock still reaches the network, the order opens again and you get a new notice.";
}
interface Msg {
  title: string;
  body: string;
}

function windowOpen(settledAt: Date | null | undefined, ref: Ref): { open: boolean; until: string | null } {
  if (ref.postSettleDeadline) {
    const ms = Number(ref.postSettleDeadline) * 1000;
    return { open: Date.now() <= ms, until: formatDeadline(ref.postSettleDeadline) };
  }
  const ceiling = postSettleDeadlineMs({ settledAt: settledAt ?? null, postSettleDeadline: null });
  return { open: ceiling !== null && Date.now() <= ceiling, until: null };
}

function providerHoldsNotice(lead: string, settledAt: Date | null | undefined, ref: Ref): string {
  const w = windowOpen(settledAt, ref);
  if (!w.open) return lead;
  return `${lead} The user may still open a dispute on this order ${w.until ? `until ${w.until}` : 'for a short time'}. ${PROVIDER_STAKE_SENTENCE}`;
}

function withdrawRefundedProviderBody(caseNo: string, settledAt: Date | null | undefined, ref: Ref): string {
  const w = windowOpen(settledAt, ref);
  const head = 'The USDC was returned to the seller and it did not come to you. If you already sent the rupiah for this order,';
  if (!w.open) return `${head} write to support@lolipay.app and name case ${caseNo}.`;
  return `${head} you can open a dispute on it ${w.until ? `until ${w.until}` : 'for a short time'}, on Assignments in the provider app. It cannot bring the USDC back: lolipay has no step that does that.`;
}

const USER_DO_NOT_PAY =
  'Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app. If the order opens again, you get a new notice. Then send rupiah only if the order page shows you an account to pay.';

function messageFor(
  flow: string,
  status: string,
  role: Role,
  settledAt?: Date | null,
  payDeadline?: bigint | number | null,
  lpPenalized = false,
  ref: Ref = { id: '' },
): Msg | null {
  const isBuy = flow === 'TOP_UP';
  const caseNo = caseOf(ref.id);
  switch (status) {
    case 'MATCHED': {
      if (role !== 'lp') return null;
      if (!isBuy) {
        return {
          title: 'New order assigned',
          body: 'An order has been assigned to you. The seller locks their USDC first — nothing is needed from you yet.',
        };
      }
      const buildsUntil =
        payDeadline == null ? null : new Date(signingCutoffSecs(Number(payDeadline)) * 1000);
      return {
        title: 'New order — lock the USDC',
        body: buildsUntil
          ? `An order has been assigned to you. Lock the USDC in escrow before ${buildsUntil.toISOString()} or the assignment expires.`
          : 'An order has been assigned to you. Lock the USDC in escrow before the assignment expires.',
      };
    }
    case 'MATCHED_EXPIRED':
      if (role === 'user')
        return isBuy
          ? { title: 'Order expired', body: `Case ${caseNo}: this order was not completed in time and was closed. ${USER_DO_NOT_PAY}` }
          : {
              title: 'Order expired',
              body: `Case ${caseNo}: this order was not completed in time and was closed before lolipay saw your USDC locked. If you signed the lock, wait five minutes, then check this order and your wallet before you start a new one. If the lock still reaches the network, the order opens again and you get a new notice.`,
            };
      return lpPenalized
        ? {
            title: 'Assignment expired — you have been set unavailable',
            body: `The order assigned to you was not completed on-chain in time, so this anchor has set you unavailable and you will not be assigned new orders. Set yourself available again on your dashboard, where the readiness list shows your stake and payment method. ${providerClosedBody(isBuy, ref)}`,
          }
        : {
            title: 'Assignment expired',
            body: `The order assigned to you was not completed on-chain in time and the assignment has been closed. ${providerClosedBody(isBuy, ref)}`,
          };
    case 'CANCELLED':
      return role === 'user'
        ? isBuy
          ? { title: 'Order cancelled', body: `Case ${caseNo}: this order was cancelled. ${USER_DO_NOT_PAY}` }
          : {
              title: 'Order cancelled',
              body: `Case ${caseNo}: this order was cancelled before lolipay saw your USDC locked. If you signed the lock, wait five minutes, then check this order and your wallet before you start a new one. If the lock still reaches the network, the order opens again and you get a new notice.`,
            }
        : {
            title: 'Assignment cancelled',
            body: isBuy
              ? `Case ${caseNo}: this order was cancelled. Do not lock USDC for it. If you already signed the lock, it can still go through. If the order then opens again, you get a new notice. ${returnClause('TOP_UP', ref)}`
              : `Case ${caseNo}: this order was cancelled. ${providerClosedBody(false, ref)}`,
          };
    case 'FUNDED':
      if (isBuy)
        return role === 'user'
          ? { title: 'USDC locked', body: 'The merchant locked the USDC — pay now to receive it.' }
          : { title: 'You locked USDC', body: 'USDC is locked in escrow for your order.' };
      return role === 'user'
        ? { title: 'USDC locked', body: `Case ${caseNo}: your USDC is locked. The provider has not marked the rupiah as sent yet. If that does not happen in time, your USDC can go back to your wallet. The order page shows until when.` }
        : { title: 'Seller locked USDC', body: `Case ${caseNo}: the seller's USDC is locked. Open the provider app and find the order. Send rupiah only while the order card shows you the account to pay, then mark the order as paid there. If the card shows no account, do not send rupiah. If you cannot find the order, do not send any either, and write to support@lolipay.app.` };
    case 'FIAT_PAID':
      if (isBuy)
        return role === 'user'
          ? { title: 'Payment marked', body: 'Waiting for the merchant to release your USDC.' }
          : {
              title: 'Marked as paid on chain',
              body: 'This order is now marked as paid on chain, so it can only be released or settled through a dispute. If the rupiah is in your account and you have not released yet, release it in the provider app. If it is not, open a dispute there.',
            };
      return role === 'user'
        ? { title: 'Merchant paid', body: 'Confirm you received it to release the USDC.' }
        : { title: 'You marked paid', body: 'Waiting for the seller to confirm & release.' };
    case 'RELEASED':
      if (isBuy)
        return role === 'user'
          ? { title: 'USDC released 🎉', body: 'Your USDC has been released. Trade complete.' }
          : { title: 'Trade complete', body: 'The USDC was released to the buyer.' };
      return role === 'user'
        ? { title: 'Trade complete', body: 'Your USDC was released to the merchant.' }
        : { title: 'USDC released 🎉', body: providerHoldsNotice('The USDC was released to you. Trade complete.', settledAt, ref) };
    case 'REFUNDED':
      if (isBuy)
        return role === 'user'
          ? {
              title: 'Order refunded',
              body: `Case ${caseNo}: the USDC went back to the provider and did not come to you. If you sent no rupiah, there is nothing to do. If you sent rupiah for this order, open it at app.lolipay.app with the same wallet, and open a dispute while it shows a dispute deadline.`,
            }
          : {
              title: 'Order refunded',
              body: providerHoldsNotice('The USDC you locked was returned to your wallet in full.', settledAt, ref),
            };
      return role === 'user'
        ? {
            title: 'Order refunded',
            body: 'Your USDC was returned to your wallet in full.',
          }
        : {
            title: 'Order refunded',
            body: withdrawRefundedProviderBody(caseNo, settledAt, ref),
          };
    case 'DISPUTED': {
      const settled = Boolean(settledAt);
      const another = settled && Boolean(ref.disputeClosedAt);
      const title = another ? 'Another dispute opened' : 'Dispute opened';
      const lead = another
        ? `Case ${caseNo}: another dispute was opened on this order, after an earlier one was decided. Opening it moved no USDC.`
        : settled
          ? `Case ${caseNo}: a dispute was opened on this order after it was settled. Opening it moved no USDC.`
          : `Case ${caseNo}: a dispute was opened on this order. The USDC stays in the escrow until the dispute is decided.`;
      const parts = [lead];
      if (role === 'user' && !settled && isBuy) parts.push('If you have not sent the rupiah yet, do not send it now.');
      const providerHolds =
        (isBuy && ref.settledStatus === 'REFUNDED') || (!isBuy && ref.settledStatus === 'RELEASED');
      if (role === 'lp' && settled && providerHolds) {
        parts.push('If it is decided for the user, up to the trade amount in total may be taken from your stake and paid to the user.');
      }
      const where = role === 'user' ? 'at app.lolipay.app with the same wallet' : 'in the provider app';
      const proof =
        role === 'user'
          ? isBuy
            ? 'your transfer receipt'
            : 'the statement of the account you gave for this order'
          : isBuy
            ? 'the statement of the account the rupiah was sent to'
            : 'your transfer receipt';
      parts.push(
        `If you have not written your side yet, open the order ${where} and add it there, with ${proof}. Do it soon: the dispute can be decided at any time, and after that you cannot add anything. If you cannot open the order, write to support@lolipay.app and name this case.`,
      );
      return { title, body: parts.join(' ') };
    }
    default:
      return null;
  }
}

@Injectable()
export class NotificationService {
  constructor(
    private prisma: PrismaService,
    private outbox: OutboxService,
    private people: PersonService,
    private realtime?: RealtimeGateway,
  ) {}

  async notifyOrderStatus(order: NoticeOrder, status: string, lpPenalized = false): Promise<void> {
    await this.prisma.$transaction((tx) => this.writeOrderStatus(tx, order, status as Exclude<OrderStatus, 'DISPUTED'>, { lpPenalized }));
    this.emitOrderStatus(order, status);
  }

  emitOrderStatus(order: NoticeOrder, status: string): void {
    this.realtime?.emitOrderUpdate({
      id: order.id,
      status,
      flow: order.flow,
      userAddress: order.userAddress,
      lpWallet: order.lpWallet,
    });
  }

  writeOrderStatus(tx: Prisma.TransactionClient, order: NoticeOrder, status: 'DISPUTED', opts: { disputedAt: Date }): Promise<void>;
  writeOrderStatus(
    tx: Prisma.TransactionClient,
    order: NoticeOrder,
    status: Exclude<OrderStatus, 'DISPUTED'>,
    opts?: { lpPenalized?: boolean },
  ): Promise<void>;
  async writeOrderStatus(
    tx: Prisma.TransactionClient,
    order: NoticeOrder,
    status: string,
    opts: { lpPenalized?: boolean; disputedAt?: Date } = {},
  ): Promise<void> {
    const key = status === 'DISPUTED' && opts.disputedAt ? `DISPUTED:${Math.floor(opts.disputedAt.getTime() / 1000)}` : status;
    const u = messageFor(order.flow, status, 'user', order.settledAt, order.payDeadline, opts.lpPenalized ?? false, order);
    const l = messageFor(order.flow, status, 'lp', order.settledAt, order.payDeadline, opts.lpPenalized ?? false, order);
    await this.writeRows(tx, order, key, u, l);
  }

  async writeDisputeDecided(tx: Prisma.TransactionClient, order: NoticeOrder, eventId: string, input: DecidedInput): Promise<void> {
    await this.writeRows(
      tx,
      order,
      `DISPUTE_DECIDED:${eventId}`,
      decidedMessage(input, 'user'),
      decidedMessage(input, 'lp'),
    );
  }

  private async writeRows(
    tx: Prisma.TransactionClient,
    order: NoticeOrder,
    key: string,
    u: Msg | null,
    l: Msg | null,
  ): Promise<void> {
    const rows: any[] = [];
    if (u) rows.push({ address: order.userAddress, orderId: order.id, event: key, ...u });
    if (l && order.lpWallet && order.lpWallet !== order.userAddress) {
      rows.push({ address: order.lpWallet, orderId: order.id, event: key, ...l });
    }
    if (rows.length === 0) return;
    const lpId = order.lpId ?? null;
    const recipients = [];
    for (const r of rows) {
      const isLpRow = r.address === order.lpWallet;
      const person = isLpRow ? null : await this.people.lookupPerson(r.address, tx);
      const lp = isLpRow && lpId ? await tx.lp.findUnique({ where: { id: lpId }, select: { id: true, alertEmail: true } }) : null;
      recipients.push({ row: r, isLpRow, person, lp });
    }
    await tx.notification.createMany({ data: rows, skipDuplicates: true });
    for (const { row, isLpRow, person, lp } of recipients) {
      if (isLpRow) {
        if (!lp?.alertEmail) continue;
        await this.outbox.enqueue(tx, {
          kind: EMAIL_OUTBOX_KIND,
          dedupeKey: `${EMAIL_OUTBOX_KIND}:${order.id}:${key}:${lp.id}`,
          payload: { personId: null, lpId: lp.id, subject: row.title, text: row.body },
        });
        continue;
      }
      if (!person?.email) continue;
      await this.outbox.enqueue(tx, {
        kind: EMAIL_OUTBOX_KIND,
        dedupeKey: `${EMAIL_OUTBOX_KIND}:${order.id}:${key}:${person.id}`,
        payload: { personId: person.id, lpId: null, subject: row.title, text: row.body },
      });
    }
  }

  list(address: string, take = NOTIFICATIONS_PAGE_SIZE) {
    return this.prisma.notification.findMany({
      where: { address },
      orderBy: NOTIFICATIONS_ORDER,
      take,
    });
  }

  unreadCount(address: string) {
    return this.prisma.notification.count({ where: { address, read: false } });
  }

  async markAllRead(address: string, take = NOTIFICATIONS_PAGE_SIZE) {
    const shown = await this.prisma.notification.findMany({
      where: { address },
      orderBy: NOTIFICATIONS_ORDER,
      take,
      select: { id: true },
    });
    if (shown.length === 0) return;
    await this.prisma.notification.updateMany({
      where: { id: { in: shown.map((r) => r.id) }, read: false },
      data: { read: true },
    });
  }
}
