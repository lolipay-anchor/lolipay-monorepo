import type { LpMe } from '@lolipay/api-client'

export const FIELDS = {
  first_name: { type: 'string', description: 'given name as it appears on the identity document' },
  last_name: { type: 'string', description: 'family name as it appears on the identity document' },
  email_address: { type: 'string', description: 'an address that can receive verification mail' },
  id_type: { type: 'string', description: 'the kind of identity document being presented' },
  id_country_code: { type: 'string', description: 'ISO 3166-1 alpha-3 code of the issuing country' },
}

export const OPEN_AT_PROVIDER =
  'this verification is open at the provider — complete it at https://verify.didit.me/s/abc123; if it has expired, submit your details again after a day and a new one will be opened'

export const STILL_OPEN =
  'this verification is still open at the provider; if it has expired, submit your details again after a day and a new one will be opened'

export const NOT_STARTED = { status: 'NEEDS_INFO', fields: FIELDS }
export const DID_NOT_COMPLETE = {
  status: 'NEEDS_INFO',
  fields: FIELDS,
  message: 'this verification did not complete, so no trade can be opened yet; submit your details again and a new one will be opened',
}
export const AT_DIDIT = { id: 'GDCP', status: 'PROCESSING', message: OPEN_AT_PROVIDER }
export const WAITING = { id: 'GDCP', status: 'PROCESSING', message: STILL_OPEN }
export const REFUSED = { id: 'GDCP', status: 'REJECTED', message: 'this identity was refused' }
export const ACCEPTED = { id: 'GDCP', status: 'ACCEPTED' }

export const T0 = Date.parse('2026-09-07T16:00:00Z')

export function provider(extra: Partial<LpMe> = {}): LpMe {
  return {
    id: 'lp-1',
    stellarAddress: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X',
    status: 'APPROVED',
    contact: 'lp@example.com',
    liquidityProof: 'https://example.com/proof',
    approvalNote: null,
    online: true,
    matchable: false,
    lastHeartbeatAt: new Date(T0 - 5_000).toISOString(),
    createdAt: new Date(T0 - 86_400_000).toISOString(),
    approvedAt: null,
    paymentMethods: [],
    reachable: true,
    ...extra,
  }
}
