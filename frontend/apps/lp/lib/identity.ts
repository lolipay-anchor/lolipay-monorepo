import type { CustomerRecord, LpMe } from '@lolipay/api-client'

export type IdentityBadge = 'Done' | 'To do' | 'Not finished' | 'Refused' | 'Unknown'

export function identityBadge(
  me: Pick<LpMe, 'identityAccepted'>,
  customer: CustomerRecord | undefined,
): IdentityBadge {
  if (me.identityAccepted === true) return 'Done'
  if (!customer) return 'Unknown'
  if (customer.status === 'NEEDS_INFO') return 'To do'
  if (customer.status === 'REJECTED') return 'Refused'
  return 'Not finished'
}
