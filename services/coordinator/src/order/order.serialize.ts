import { canSeeFiling, holderOf, postSettleDisputeDeadline, refundOpensAt } from './dispute.util';
import { signingCutoffSecs } from '../config/contract-limits';

export function serializeOrderBase(
  order: any,
  config?: { postSettleDisputeWindowSecs: number } | null,
  viewer?: 'user' | 'lp' | 'admin',
): Record<string, any> {
  const filing = canSeeFiling(order, viewer);
  return {
    id: order.id,
    trade_id: order.tradeId,
    user_address: order.userAddress,
    lp_wallet: order.lpWallet,
    flow: order.flow,
    rail: order.rail,
    usdc_amount: order.usdcAmount?.toString(),
    fiat_amount: order.fiatAmount?.toString(),
    fiat_currency: order.fiatCurrency,
    rate_snapshot: order.rateSnapshot,
    platform_fee_bps: order.platformFeeBps,
    lp_fee_bps: order.lpFeeBps,
    status: order.status,
    pay_deadline: Number(order.payDeadline),
    confirm_deadline: Number(order.confirmDeadline),
    dispute_deadline: Number(order.disputeDeadline),
    refund_opens_at: Number(refundOpensAt(order)),
    expires_at: order.expiresAt,
    sign_by: signingCutoffSecs(Number(order.payDeadline)),
    created_at: order.createdAt,
    ref: order.ref ?? null,
    proof_url: order.proofUrl ?? null,
    proof_rrn: order.proofRrn ?? null,
    proof_amount: order.proofAmount != null ? order.proofAmount.toString() : null,
    proof_paid_at: order.proofPaidAt ?? null,
    settled_at: order.settledAt ?? null,
    settlement_tx_hash: order.settlementTxHash ?? null,
    dispute_by: filing ? (order.disputeBy ?? null) : null,
    dispute_reason: filing ? (order.disputeReason ?? null) : null,
    dispute_note: filing ? (order.disputeNote ?? null) : null,
    dispute_evidence_url: filing ? (order.disputeEvidenceUrl ?? null) : null,
    dispute_user_statement: order.disputeUserStatement ?? null,
    dispute_user_statement_file: order.disputeUserStatementFile ?? null,
    dispute_lp_statement: order.disputeLpStatement ?? null,
    dispute_lp_statement_file: order.disputeLpStatementFile ?? null,
    dispute_at: order.disputeAt ?? null,
    resolution: order.resolution ?? null,
    settled_status: order.settledStatus ?? null,
    resolver_disputed: order.resolverDisputed ?? false,
    on_chain_disputed_by: order.onChainDisputedBy ?? null,
    post_settle_dispute_until:
      config && !(viewer !== undefined && viewer !== 'admin' && holderOf(order) === viewer)
        ? postSettleDisputeDeadline(order)
        : null,
  };
}
