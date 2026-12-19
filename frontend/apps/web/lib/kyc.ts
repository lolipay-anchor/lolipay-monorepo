import { ApiError } from '@lolipay/api-client'

export type KycFieldDescriptor = { type: string; description: string }

export type CustomerRecord = {
  id?: string
  status: 'NEEDS_INFO' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED'
  message?: string
  fields?: Record<string, KycFieldDescriptor>
  provided_fields?: Record<string, KycFieldDescriptor>
}

export function splitProviderLink(message: string): [string, string | null, string] {
  const found = message.match(/https:\/\/[^\s;]+/)
  if (!found || found.index === undefined) return [message, null, '']
  return [
    message.slice(0, found.index),
    found[0],
    message.slice(found.index + found[0].length),
  ]
}

export function explainIdentityRefusal(error: unknown): string {
  const plain = 'Could not start the check. Try again.'
  if (!(error instanceof ApiError)) return plain
  if (error.status === 429)
    return 'Too many attempts from your internet connection, which other people may share. Wait a minute, then try again.'
  const ours = error.status < 500 ? error.status !== 401 && error.status !== 429 : error.status === 503
  return ours && error.message.trim() !== '' && !/→ \d{3}$/.test(error.message) ? error.message : plain
}
