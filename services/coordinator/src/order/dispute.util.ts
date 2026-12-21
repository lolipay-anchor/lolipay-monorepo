import { randomUUID } from 'crypto';
import { MAX_DISPUTE_WINDOW_SECS } from '../config/contract-limits';

export function postSettleDeadlineMs(
  order: { settledAt: Date | null; postSettleDeadline?: bigint | null },
): number | null {
  if (order.postSettleDeadline) return Number(order.postSettleDeadline) * 1000;
  if (!order.settledAt) return null;
  return order.settledAt.getTime() + MAX_DISPUTE_WINDOW_SECS * 1000;
}

export function attributeDisputer(
  by: string,
  userAddress: string,
  lpWallet: string | null,
): 'user' | 'lp' | 'resolver' {
  if (by === userAddress) return 'user';
  if (lpWallet && by === lpWallet) return 'lp';
  return 'resolver';
}

export function canDispute(
  order: { status: string; settledAt: Date | null; postSettleDeadline?: bigint | null; onChainDisputedBy?: string | null },
): boolean {
  if (order.onChainDisputedBy) return false;
  if (order.status === 'FIAT_PAID') return true;
  if (order.status === 'RELEASED' || order.status === 'REFUNDED') {
    const deadlineMs = postSettleDeadlineMs(order);
    if (deadlineMs === null) return false;
    return Date.now() <= deadlineMs;
  }
  return false;
}

export function holderOf(order: { flow: string; status: string }): 'user' | 'lp' | null {
  const topUp = order.flow === 'TOP_UP';
  if (order.status === 'RELEASED') return topUp ? 'user' : 'lp';
  if (order.status === 'REFUNDED') return topUp ? 'lp' : 'user';
  return null;
}

export const TOP_UP_DISPUTE_REASONS = ['USDC_NOT_RELEASED', 'PAID_WRONG_AMOUNT', 'OTHER'] as const;
export const FIAT_PAYER_DISPUTE_REASONS = [
  'PAYMENT_NOT_RECEIVED',
  'WRONG_AMOUNT',
  'FAKE_PROOF',
  'OTHER',
] as const;
export const ALL_DISPUTE_REASONS: readonly string[] = Array.from(
  new Set<string>([...TOP_UP_DISPUTE_REASONS, ...FIAT_PAYER_DISPUTE_REASONS]),
);

export function allowedDisputeReasons(flow: string): readonly string[] {
  return flow === 'TOP_UP' ? TOP_UP_DISPUTE_REASONS : FIAT_PAYER_DISPUTE_REASONS;
}

const EVIDENCE_EXTENSIONS = ['jpg', 'png', 'webp', 'pdf'];

export function evidenceKeyFor(orderId: string, role: 'user' | 'lp', closedAt: Date | null): string {
  return closedAt ? `${orderId}-${role}-${closedAt.getTime()}` : `${orderId}-${role}`;
}

export const EVIDENCE_OBJECT_CAP = 10;

export function evidenceUploadKey(
  orderId: string,
  role: 'user' | 'lp',
  closedAt: Date | null,
  ext: string,
): string {
  return `evidence/${evidenceKeyFor(orderId, role, closedAt)}-${randomUUID()}.${ext}`;
}

const GENERATED_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export function isOwnEvidencePath(
  evidenceUrl: string,
  orderId: string,
  role: 'user' | 'lp',
  closedAt: Date | null,
): boolean {
  const base = evidenceKeyFor(orderId, role, closedAt);
  const exts = EVIDENCE_EXTENSIONS.join('|');
  const own = new RegExp(`^evidence/${escapeRegExp(base)}(-${GENERATED_ID})?\\.(${exts})$`);
  return own.test(evidenceUrl);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type FilingOrder = {
  disputeBy?: string | null;
  onChainDisputedBy?: string | null;
  userAddress?: string;
  lpWallet?: string | null;
};

function filingIsSigned(order: FilingOrder): boolean {
  if (!order.disputeBy || !order.onChainDisputedBy) return false;
  return attributeDisputer(order.onChainDisputedBy, order.userAddress ?? '', order.lpWallet ?? null) === order.disputeBy;
}

export function isUnsignedFiling(order: FilingOrder & { status?: string }): boolean {
  return order.disputeBy != null && !filingIsSigned(order);
}

export function canSeeFiling(order: FilingOrder & { status?: string }, viewer: 'user' | 'lp' | 'admin' | undefined): boolean {
  if (viewer === 'admin') return true;
  if (!isUnsignedFiling(order)) return true;
  return viewer !== undefined && viewer === order.disputeBy;
}

export function postSettleDisputeDeadline(
  order: {
    status: string;
    settledAt: Date | null;
    postSettleDeadline?: bigint | null;
    onChainDisputedBy?: string | null;
  },
): string | null {
  if (order.onChainDisputedBy) return null;
  if (order.status !== 'RELEASED' && order.status !== 'REFUNDED') return null;
  const deadlineMs = postSettleDeadlineMs(order);
  if (deadlineMs === null) return null;
  if (Date.now() > deadlineMs) return null;
  return new Date(deadlineMs).toISOString();
}

export const ATTEST_GRACE_SECS = 3600n;

export function refundOpensAt(order: {
  flow: string;
  payDeadline: bigint;
  confirmDeadline: bigint;
}): bigint {
  if (order.flow !== 'TOP_UP') return order.confirmDeadline;
  const graced = order.payDeadline + ATTEST_GRACE_SECS;
  return graced < order.confirmDeadline ? graced : order.confirmDeadline;
}

