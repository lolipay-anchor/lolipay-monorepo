import { ApiError, THROTTLER_MESSAGE, TOO_MANY_ATTEMPTS } from './http'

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

export function isTooManyAttempts(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 429
}

const PLAIN_REFUSAL = 'Could not start the check. Try again.'

export function explainIdentityRefusal(error: unknown): string {
  if (!(error instanceof ApiError)) return PLAIN_REFUSAL
  if (isTooManyAttempts(error)) {
    const own = error.message.trim() !== '' && error.message !== THROTTLER_MESSAGE && !/→ \d{3}$/.test(error.message)
    return own ? error.message : TOO_MANY_ATTEMPTS
  }
  const ours = error.status < 500 ? error.status !== 401 : error.status === 503
  return ours && error.message.trim() !== '' && !/→ \d{3}$/.test(error.message) ? error.message : PLAIN_REFUSAL
}

export const IDENTITY_MAX_LENGTH = 255
export const BLANK_PATTERN = '.*\\S.*'
export const BLANK_TITLE = 'Fill in this box. Spaces alone do not count.'
export const COUNTRY_TITLE = 'Use the 3-letter code, for example IDN for Indonesia.'
export const LAST_NAME_HINT = 'If your document shows only one name, write it in both boxes.'
export const COUNTRY_HINT =
  'Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.'

export const IDENTITY_INITIAL: Record<string, string> = { id_type: 'id_card', id_country_code: 'IDN' }

export const ID_TYPE_OPTIONS = [
  { value: 'id_card', label: 'KTP / national ID card' },
  { value: 'passport', label: 'Passport' },
  { value: 'drivers_license', label: 'Driving licence' },
]

const IDENTITY_LABELS: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  email_address: 'Email address',
  id_type: 'Identity document',
  id_country_code: 'Country that issued it (3-letter code)',
}

export type IdentityFieldProps = {
  label: string
  type: 'text' | 'email' | 'select'
  hint?: string
  title?: string
  pattern?: string
  maxLength?: number
  options?: typeof ID_TYPE_OPTIONS
}

export function identityFieldProps(name: string, description: string): IdentityFieldProps {
  const label = IDENTITY_LABELS[name] ?? description
  if (name === 'first_name') return { label, type: 'text', pattern: BLANK_PATTERN, title: BLANK_TITLE, maxLength: IDENTITY_MAX_LENGTH }
  if (name === 'last_name') {
    return { label, type: 'text', pattern: BLANK_PATTERN, title: BLANK_TITLE, maxLength: IDENTITY_MAX_LENGTH, hint: LAST_NAME_HINT }
  }
  if (name === 'email_address') return { label, type: 'email', maxLength: IDENTITY_MAX_LENGTH }
  if (name === 'id_type') return { label, type: 'select', options: ID_TYPE_OPTIONS }
  if (name === 'id_country_code') {
    return { label, type: 'text', pattern: '[A-Za-z]{3}', title: COUNTRY_TITLE, hint: COUNTRY_HINT }
  }
  return { label, type: 'text' }
}

export const NEEDS_INFO_AFTER_SUBMIT =
  'Your details were received, but the check has not started yet. Make sure every box is filled in, then press Start verification again.'
export const UNREAD_AFTER_SUBMIT =
  'Your details were sent, but this page could not read the result. Reload this page before you send them again.'

export function initialIdentityValues(names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((n) => [n, IDENTITY_INITIAL[n] ?? '']))
}

export function afterSubmitSentence(readFailed: boolean, status: string | undefined): string | null {
  if (readFailed) return UNREAD_AFTER_SUBMIT
  return status === 'NEEDS_INFO' ? NEEDS_INFO_AFTER_SUBMIT : null
}
