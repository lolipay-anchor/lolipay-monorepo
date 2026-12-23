import type { Flow, OrderStatus } from '../generated/prisma/client';
import { sessionCookieOptions } from './interactive-session';
import { accountOf } from '../sep10/account-signers.service';
import { baseUnitsToUsdcString, splitFees } from '../money/money';
import { sep24Status, Sep24Status } from './sep24-status';
import { signingCutoffSecs } from '../config/contract-limits';
import { refundOpensAt } from '../order/dispute.util';
import { formatDeadline } from './interactive-page';

export const EARLY_CLAIMER_SENTENCES = 'If you reported the transfer before sending any money, send nothing now, and if you open this deposit at app.lolipay.app, do not mark it as paid there. This deposit then closes without moving anything of yours.';

export interface Sep24Order {
  status: OrderStatus;
  usdcAmount: bigint;
  fiatAmount: bigint;
  fiatCurrency: string;
  platformFeeBps: number;
  lpFeeBps: number;
  lockTxHash: string | null;
  settlementTxHash: string | null;
  settledAt: Date | null;
  ref: string | null;
  payDeadline: bigint;
  confirmDeadline: bigint;
  userClaimedPaidAt: Date | null;
}

export interface Sep24Record {
  id: string;
  stellarAccount: string;
  startedAt: Date;
  kycVerified: boolean;
  kycRefused?: boolean;
  flow: Flow;
  order: Sep24Order | null;
}

export interface Sep24TransactionJson {
  id: string;
  kind: 'deposit' | 'withdrawal';
  status: Sep24Status;
  more_info_url: string;
  started_at: string;
  to: string | null;
  from?: string;
  withdraw_anchor_account?: string | null;
  withdraw_memo?: string | null;
  withdraw_memo_type?: string | null;
  deposit_memo?: string | null;
  deposit_memo_type?: string | null;
  kyc_verified?: boolean;
  amount_in?: string;
  amount_in_asset?: string;
  amount_out?: string;
  amount_out_asset?: string;
  fee_details?: { total: string; asset: string };
  stellar_transaction_id?: string | null;
  refunds?: {
    amount_refunded: string;
    amount_fee: string;
    payments: Array<{ id: string; id_type: 'stellar'; amount: string; fee: string }>;
  };
  external_transaction_id?: string;
  completed_at?: string | null;
  user_action_required_by?: string;
  message?: string;
}

export interface Sep24Assets {
  baseUrl: string;
  usdcIssuer: string;
}

export function serializeSep24(record: Sep24Record, assets: Sep24Assets, now: number = Date.now()): Sep24TransactionJson {
  const withdrawing = record.flow === 'WITHDRAW';
  const held = !withdrawing && record.order?.status === 'FUNDED' && !record.order.userClaimedPaidAt && !record.kycVerified;
  const status = held ? 'pending_anchor' : sep24Status(record.order, record.flow);
  const json: Sep24TransactionJson = {
    id: record.id,
    kind: withdrawing ? 'withdrawal' : 'deposit',
    status,
    more_info_url: withdrawing
      ? `${assets.baseUrl}${sessionCookieOptions(record.id).path}/more-info`
      : `${assets.baseUrl}/sep24/more-info/${record.id}`,
    started_at: record.startedAt.toISOString(),
    to: withdrawing ? null : accountOf(record.stellarAccount),
  };
  if (!ENDED_WIRE_STATUSES.has(status)) json.kyc_verified = record.kycVerified;
  if (withdrawing) {
    json.from = accountOf(record.stellarAccount);
    json.withdraw_anchor_account = null;
    json.withdraw_memo = null;
    json.withdraw_memo_type = null;
  } else {
    json.deposit_memo = null;
    json.deposit_memo_type = null;
  }

  const order = record.order;
  if (!order) return json;

  const usdc = `stellar:USDC:${assets.usdcIssuer}`;
  const { platformFee, lpFee, net } = splitFees(
    order.usdcAmount,
    order.platformFeeBps,
    order.lpFeeBps,
  );
  const fiat = order.fiatAmount.toString();
  const fiatAsset = `iso4217:${order.fiatCurrency}`;
  const netUsdc = baseUnitsToUsdcString(net);
  const grossUsdc = baseUnitsToUsdcString(order.usdcAmount);
  json.amount_in = withdrawing ? grossUsdc : fiat;
  json.amount_in_asset = withdrawing ? usdc : fiatAsset;
  json.amount_out = withdrawing ? fiat : netUsdc;
  json.amount_out_asset = withdrawing ? fiatAsset : usdc;
  json.fee_details = { total: baseUnitsToUsdcString(withdrawing ? 0n : platformFee + lpFee), asset: usdc };

  const awaited = userAction(withdrawing, order, now, held, record.kycRefused === true);
  if (awaited) {
    if (awaited.by !== undefined) json.user_action_required_by = new Date(Number(awaited.by) * 1000).toISOString();
    json.message = awaited.message;
  }
  if (order.ref) json.external_transaction_id = order.ref;
  if (withdrawing && order.lockTxHash) json.stellar_transaction_id = order.lockTxHash;
  if (status === 'completed' || status === 'refunded') {
    json.stellar_transaction_id = withdrawing
      ? (order.lockTxHash ?? null)
      : status === 'completed'
        ? (order.settlementTxHash ?? null)
        : null;
    json.completed_at = order.settledAt?.toISOString() ?? null;
  }
  if (withdrawing && status === 'refunded' && order.settlementTxHash) {
    const none = baseUnitsToUsdcString(0n);
    json.amount_out = '0';
    json.refunds = {
      amount_refunded: grossUsdc,
      amount_fee: none,
      payments: [{ id: order.settlementTxHash, id_type: 'stellar', amount: grossUsdc, fee: none }],
    };
  }
  return json;
}

const ENDED_WIRE_STATUSES: ReadonlySet<Sep24Status> = new Set<Sep24Status>(['completed', 'refunded', 'expired']);

export const DEPOSIT_CLOSED_MESSAGE =
  'This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.';

export const DEPOSIT_REFUNDED_REFUSED_MESSAGE =
  'This deposit closed without completing, so the escrow returned the USDC to the provider. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app.';

const DEPOSIT_HELD_REFUSED_MESSAGE =
  'Do not send rupiah for this deposit. This anchor has refused the identity behind it, so it does not show you an account to pay. ' +
  'If you already sent the rupiah, do not send it again, keep your receipt and write to support@lolipay.app. ' +
  'This deposit runs to its own deadline, after which the escrow can be returned to the provider and it closes.';

const DEPOSIT_HELD_MESSAGE =
  'Do not send rupiah for this deposit now. There is no account to show you at the moment. Look at this deposit again later to see if that has changed. ' +
  'If you already sent the rupiah, do not send it again, and keep your receipt. To see more about this order, sign in with this same wallet at app.lolipay.app.';

function userAction(withdrawing: boolean, order: Sep24Order, now: number, held = false, refused = false): { by?: bigint; message: string } | null {
  if (withdrawing) {
    if (order.status === 'MATCHED' || order.status === 'AWAITING_ONCHAIN') {
      const cutoff = signingCutoffSecs(Number(order.payDeadline));
      return {
        by: BigInt(cutoff),
        message:
          cutoff * 1000 > now
            ? `If you have not locked your USDC yet, finish in the withdrawal window before ${formatDeadline(cutoff)}. If it is not locked in time, nothing leaves your wallet and this withdrawal expires.`
            : 'The signing window for this withdrawal has closed; it will expire on its own. Start a new one from your wallet when you are ready.',
      };
    }
    if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
      return {
        message:
          "This withdrawal was closed before lolipay saw your USDC locked. If you signed the lock, wait five minutes, then open this withdrawal's page again and check your wallet before you start a new withdrawal. If the lock still reaches the network, the withdrawal opens again.",
      };
    }
    if (order.status === 'FIAT_PAID') {
      return {
        message:
          'The provider says the rupiah was sent. Check your bank account first. If the money is there, release the USDC in the withdrawal window. If it is not there, do not release it. Your USDC stays in escrow until you release it or a dispute is decided.',
      };
    }
    return null;
  }
  if (order.status === 'FUNDED') {
    const nowSecs = Math.floor(now / 1000);
    const refundAtSecs = Number(refundOpensAt({ flow: 'TOP_UP', payDeadline: order.payDeadline, confirmDeadline: order.confirmDeadline }));
    if (order.userClaimedPaidAt) {
      return {
        message:
          Number(order.payDeadline) * 1000 > now
            ? `You told this anchor you sent the rupiah, and the provider has been asked to check their account. Do not send it a second time. Keep your transfer receipt. If it is not confirmed by ${formatDeadline(refundAtSecs)}, the escrow can be returned to the provider and this deposit closes. ${EARLY_CLAIMER_SENTENCES}`
            : refundAtSecs >= nowSecs
              ? `You told this anchor you sent the rupiah, and the provider has been asked to check their account. The time to send it has passed — do not start a transfer now. Keep your transfer receipt. One already sent can still be confirmed until ${formatDeadline(refundAtSecs)}; after that anyone, including the provider, can return the escrow to them.`
              : 'You told this anchor you sent the rupiah. The time to confirm it has passed, and anyone, including the provider, can now return the escrow to them. Do not send any more money for this deposit. Keep your transfer receipt.',
      };
    }
    return {
      by: held ? undefined : order.payDeadline,
      message:
        Number(order.payDeadline) * 1000 > now
          ? held
            ? refused
              ? DEPOSIT_HELD_REFUSED_MESSAGE
              : DEPOSIT_HELD_MESSAGE
            : 'Send the rupiah to the provider account shown on the deposit page you opened from your wallet.'
          : refundAtSecs >= nowSecs
            ? `The time to send the rupiah has passed. Do not start a transfer now. One you already sent can still be confirmed by the anchor until ${formatDeadline(refundAtSecs)}; after that anyone, including the provider, can return the escrow to them.`
            : 'The time to send the rupiah has passed. Do not send it now; anyone, including the provider, can now return the escrow to them.',
    };
  }
  if (refused && (order.status === 'CANCELLED' || order.status === 'EXPIRED')) {
    return { message: DEPOSIT_CLOSED_MESSAGE };
  }
  if (refused && order.status === 'REFUNDED') {
    return { message: DEPOSIT_REFUNDED_REFUSED_MESSAGE };
  }
  if (order.status === 'CANCELLED' || order.status === 'EXPIRED') {
    return {
      message:
        'This deposit was closed. Do not send rupiah for it. If you already sent some, do not send it again, keep your receipt and write to support@lolipay.app. A deposit can open again in rare cases. Open its page again to check, and send rupiah only if it then shows you an account to pay.',
    };
  }
  if (order.status === 'REFUNDED') {
    return {
      message:
        'This deposit closed without completing, and the escrow sent no USDC to you. If you sent no rupiah, there is nothing to do. If you did send the rupiah, keep your transfer receipt: sign in with this same wallet at app.lolipay.app, where the order shows whether a dispute can still be opened and until when.',
    };
  }
  return null;
}
