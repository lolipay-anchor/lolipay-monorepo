import type { CustomerRecord, LpMe } from '@lolipay/api-client'
import { splitProviderLink } from '@lolipay/api-client'

export type IdentityBadge = 'Done' | 'To do' | 'Not finished' | 'Refused' | 'Unknown'

export function identityBadge(
  me: Pick<LpMe, 'identityAccepted'>,
  customer: CustomerRecord | undefined,
): IdentityBadge {
  if (me.identityAccepted === true) return 'Done'
  if (!customer) return 'Unknown'
  if (customer.status === 'NEEDS_INFO') return 'To do'
  if (customer.status === 'REJECTED') return 'Refused'
  if (customer.status === 'ACCEPTED') return 'Unknown'
  return 'Not finished'
}

export function hasFinishableStep(badge: IdentityBadge, customer: CustomerRecord | undefined): boolean {
  if (badge === 'To do') return true
  if (badge !== 'Not finished') return false
  return splitProviderLink(customer?.message ?? '')[1] !== null
}

export function acceptedAwaitingServer(
  me: Pick<LpMe, 'identityAccepted'>,
  customer: CustomerRecord | undefined,
): boolean {
  return me.identityAccepted !== true && customer?.status === 'ACCEPTED'
}

const TRANSPORT = /→ \d{3}$|failed to fetch|networkerror|load failed/i

export function explainIdentityRefusal(message: string): string {
  if (message.trim() === '' || TRANSPORT.test(message)) return 'Could not start the check. Try again.'
  return message
}

export const ME_FRESH_MS = 120_000

export function meIsFresh(updatedAt: number | undefined, now: number): boolean {
  return updatedAt === undefined || updatedAt === 0 || now - updatedAt < ME_FRESH_MS
}
