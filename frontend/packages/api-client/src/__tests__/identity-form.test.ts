import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ApiError, TOO_MANY_ATTEMPTS } from '../http'
import {
  explainIdentityRefusal,
  identityFieldProps,
  IDENTITY_INITIAL,
  ID_TYPE_OPTIONS,
  IDENTITY_MAX_LENGTH,
  BLANK_PATTERN,
  BLANK_TITLE,
  COUNTRY_TITLE,
  LAST_NAME_HINT,
  COUNTRY_HINT,
  initialIdentityValues,
  afterSubmitSentence,
  NEEDS_INFO_AFTER_SUBMIT,
  UNREAD_AFTER_SUBMIT,
} from '../kyc'

const popup = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../../../services/coordinator/src/sep24/interactive-page.ts'),
  'utf8',
)
const unescape = (s: string) => s.replace(/\\\\/g, '\\').replace(/\\'/g, "'")

describe('the label map the apps use and the popup type the same words', () => {
  const popupLabel = (name: string) => popup.match(new RegExp(`<label for="${name}">([^<]*)</label>`))?.[1]
  it.each([
    ['first_name', 'First name'],
    ['last_name', 'Last name'],
    ['email_address', 'Email address'],
    ['id_type', 'Identity document'],
    ['id_country_code', 'Country that issued it (3-letter code)'],
  ])('%s', (name, label) => {
    expect(identityFieldProps(name, 'server words').label).toBe(label)
    expect(popupLabel(name)).toBe(label)
  })

  it('lists the same document types in the same order, the first selected', () => {
    const fromPopup = [...popup.matchAll(/<option value="([a-z_]+)"[^>]*>([^<]*)<\/option>/g)].map((m) => ({ value: m[1], label: m[2] }))
    expect(fromPopup).toEqual(ID_TYPE_OPTIONS)
    expect(popup).toContain(`<option value="${IDENTITY_INITIAL.id_type}" selected>`)
  })

  it('starts the country with the same code', () => {
    expect(popup).toContain(`name="id_country_code" value="${IDENTITY_INITIAL.id_country_code}"`)
  })

  it('gives the country box the same pattern and no length limit, so a longer word is refused instead of cut to three letters', () => {
    const box = popup.match(/<input id="id_country_code"[^>]*>/)?.[0] ?? ''
    expect(box).not.toBe('')
    expect(box).not.toMatch(/maxlength/i)
    const countryPattern = identityFieldProps('id_country_code', '').pattern
    expect(box).toContain(`pattern="${countryPattern}"`)
    expect(identityFieldProps('id_country_code', '').maxLength).toBeUndefined()
  })

  it('carries the same hints, titles, and the length limit of the name and email boxes', () => {
    for (const text of [LAST_NAME_HINT, COUNTRY_HINT, BLANK_TITLE, COUNTRY_TITLE]) expect(popup).toContain(text)
    expect(popup).toContain(`maxlength="${IDENTITY_MAX_LENGTH}"`)
    expect(unescape(popup)).toContain(`pattern="${BLANK_PATTERN}"`)
  })
})

describe('identityFieldProps', () => {
  it('falls back to the server description for a field it has no words for', () => {
    expect(identityFieldProps('address', 'Home address').label).toBe('Home address')
  })

  it('refuses blank-only names, bounds the lengths and gives the country a 3-letter pattern', () => {
    expect(identityFieldProps('first_name', '').pattern).toBe(BLANK_PATTERN)
    expect(identityFieldProps('last_name', '').maxLength).toBe(IDENTITY_MAX_LENGTH)
    expect(identityFieldProps('email_address', '').maxLength).toBe(IDENTITY_MAX_LENGTH)
    expect(identityFieldProps('id_country_code', '').pattern).toBe('[A-Za-z]{3}')
    expect(identityFieldProps('id_country_code', '').maxLength).toBeUndefined()
    expect(identityFieldProps('last_name', '').hint).toBe(LAST_NAME_HINT)
    expect(identityFieldProps('id_type', '').options).toEqual(ID_TYPE_OPTIONS)
  })
})

describe('explainIdentityRefusal', () => {
  const plain = 'Could not start the check. Try again.'
  it('keeps what our server wrote on a refusal', () => {
    expect(explainIdentityRefusal(new ApiError(400, 'account does not match'))).toBe('account does not match')
    expect(explainIdentityRefusal(new ApiError(403, 'this identity was refused'))).toBe('this identity was refused')
    expect(explainIdentityRefusal(new ApiError(503, 'identity checks are paused'))).toBe('identity checks are paused')
  })
  it('says the connection sentence on the throttler 429, a blank one and a raw request line', () => {
    expect(explainIdentityRefusal(new ApiError(429, 'ThrottlerException: Too Many Requests'))).toBe(TOO_MANY_ATTEMPTS)
    expect(explainIdentityRefusal(new ApiError(429, '   '))).toBe(TOO_MANY_ATTEMPTS)
    expect(explainIdentityRefusal(new ApiError(429, 'PUT /customer → 429'))).toBe(TOO_MANY_ATTEMPTS)
  })
  it('keeps the sentence our server wrote on a 429', () => {
    const own = 'Five identity checks were started for this wallet account in the last 24 hours, which is the limit. Wait 24 hours, then try again.'
    expect(explainIdentityRefusal(new ApiError(429, own))).toBe(own)
  })
  it.each([
    [401, 'Unauthorized'],
    [500, 'Internal server error'],
    [502, 'PUT /customer → 502'],
    [400, 'PUT /customer → 400'],
    [400, '   '],
    [503, 'POST /x → 503'],
  ])('hides %s %s', (status, message) => {
    expect(explainIdentityRefusal(new ApiError(status, message))).toBe(plain)
  })
  it('hides anything that is not an ApiError', () => {
    expect(explainIdentityRefusal(new Error('Failed to fetch'))).toBe(plain)
    expect(explainIdentityRefusal(undefined)).toBe(plain)
  })
})

describe('start values and the sentence after a submit', () => {
  it('starts the list on the ID card and the country on IDN, so an untouched form still sends them', () => {
    expect(initialIdentityValues(['first_name', 'id_type', 'id_country_code'])).toEqual({
      first_name: '',
      id_type: 'id_card',
      id_country_code: 'IDN',
    })
  })
  it('says the check has not started when the read after the send still asks for details', () => {
    expect(afterSubmitSentence(false, 'NEEDS_INFO')).toBe(NEEDS_INFO_AFTER_SUBMIT)
  })
  it('says the page could not read the result when the read failed, even if the old answer says NEEDS_INFO', () => {
    expect(afterSubmitSentence(true, 'NEEDS_INFO')).toBe(UNREAD_AFTER_SUBMIT)
  })
  it('says nothing once the check has moved on', () => {
    expect(afterSubmitSentence(false, 'PROCESSING')).toBeNull()
    expect(afterSubmitSentence(false, undefined)).toBeNull()
  })
})
