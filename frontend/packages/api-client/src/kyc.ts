import { ApiError } from './http'

const PROVIDER_HOST = 'verify.didit.me'

function isProviderPage(candidate: string): boolean {
  try {
    const url = new URL(candidate)
    return (
      url.protocol === 'https:' &&
      url.hostname === PROVIDER_HOST &&
      url.port === '' &&
      url.username === '' &&
      url.password === ''
    )
  } catch {
    return false
  }
}

export function splitProviderLink(message: string): [string, string | null, string] {
  const found = message.match(/https:\/\/[^\s;]+/)
  if (!found || found.index === undefined || !isProviderPage(found[0])) return [message, null, '']
  return [
    message.slice(0, found.index),
    found[0],
    message.slice(found.index + found[0].length),
  ]
}

export const TOO_MANY_ATTEMPTS =
  'Too many attempts from your internet connection, which other people may share. Wait a minute, then try again.'

export function isTooManyAttempts(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 429
}

const PLAIN_REFUSAL = 'Could not start the check. Try again.'

export function explainIdentityRefusal(error: unknown): string {
  if (!(error instanceof ApiError)) return PLAIN_REFUSAL
  if (isTooManyAttempts(error)) return TOO_MANY_ATTEMPTS
  const ours = error.status < 500 ? error.status !== 401 : error.status === 503
  return ours && error.message.trim() !== '' && !/→ \d{3}$/.test(error.message) ? error.message : PLAIN_REFUSAL
}
