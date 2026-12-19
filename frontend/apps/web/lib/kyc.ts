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

const TRANSPORT = /→ \d{3}$|failed to fetch|networkerror|load failed/i

export function explainIdentityRefusal(message: string): string {
  if (message.trim() === '' || TRANSPORT.test(message)) return 'Could not start the check. Try again.'
  return message
}
