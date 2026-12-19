export const UNREADABLE_SCREENING = 'the screening could not be read';
export const SCREENING_DID_NOT_RUN = 'the screening did not run';
export const HIT_REFUSAL = 'sanctions or watchlist match';
export const SCREENING_REQUIRED_FAILED = 'the required screening could not be carried out';
export const UNREADABLE_DECLINE = 'the refusal carried no readable cause';
export const FINAL_DECLINE = 'the refusal was decided by a person or named a finding of fraud';

export function acceptedForFunds(requireAml: boolean) {
  return requireAml
    ? { status: 'ACCEPTED' as const, screenedAt: { not: null } }
    : { status: 'ACCEPTED' as const, deliveredAt: { not: null } };
}

export function awaitingProvider(
  row: { status: string; screenedAt: Date | null; deliveredAt: Date | null },
  requireAml: boolean,
): boolean {
  if (row.status !== 'ACCEPTED') return false;
  return requireAml ? row.screenedAt === null : row.deliveredAt === null;
}

export const SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;

export function staleAcceptance(
  row: { status: string; screenedAt: Date | null; deliveredAt: Date | null; verifiedAt: Date | null } | null | undefined,
  requireAml: boolean,
): boolean {
  if (row?.status !== 'ACCEPTED' || row.screenedAt != null) return false;
  if (row.deliveredAt != null) return requireAml;
  return row.verifiedAt != null && row.verifiedAt.getTime() < Date.now() - SESSION_LIFETIME_MS;
}

export function deliveredButUnreadable() {
  return { status: 'NEEDS_INFO' as const, rejectionReason: UNREADABLE_SCREENING };
}

export function screeningDidNotRun() {
  return { status: 'NEEDS_INFO' as const, rejectionReason: SCREENING_DID_NOT_RUN };
}

export function refusedAfterDelivery(since: Date) {
  return { status: 'REJECTED' as const, deliveredAt: { gte: since } };
}

export function acceptedUnscreenedSince(since: Date) {
  return { status: 'ACCEPTED' as const, screenedAt: null, deliveredAt: { gte: since } };
}

export function popupMayOfferVendor(row: { status: string; deliveredAt: Date | null } | null | undefined): boolean {
  if (!row) return true;
  return row.status !== 'ACCEPTED' && !(row.status === 'PROCESSING' && row.deliveredAt !== null);
}
