import { ApiError } from '@lolipay/api-client'

export type { KycFieldDescriptor, CustomerRecord } from '@lolipay/api-client'
export { splitProviderLink } from '@lolipay/api-client'

export function explainIdentityRefusal(error: unknown): string {
  const plain = 'Could not start the check. Try again.'
  if (!(error instanceof ApiError)) return plain
  if (error.status === 429)
    return 'Too many attempts from your internet connection, which other people may share. Wait a minute, then try again.'
  const ours = error.status < 500 ? error.status !== 401 && error.status !== 429 : error.status === 503
  return ours && error.message.trim() !== '' && !/→ \d{3}$/.test(error.message) ? error.message : plain
}
