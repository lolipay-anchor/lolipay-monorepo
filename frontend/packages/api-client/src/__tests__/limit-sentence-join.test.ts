import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ApiClient } from '../http'
import { putCustomer } from '../endpoints'
import { explainIdentityRefusal, isTooManyAttempts } from '../kyc'

const SERVER_SOURCE = resolve(__dirname, '../../../../../services/coordinator/src/kyc/didit-kyc-provider.ts')

function serverSentence(): string {
  const source = readFileSync(SERVER_SOURCE, 'utf8')
  const found = /export const TOO_MANY_SESSIONS_SENTENCE = '([^']+)'/.exec(source)
  if (!found) throw new Error('the limit sentence was not found in the coordinator source')
  return found[1]
}

describe('the sentence of the per-account limit reaches the app unchanged', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('reads the real server sentence, not a copy typed into the test', () => {
    expect(serverSentence()).toMatch(/^Five identity checks were started/)
  })

  it('through PUT /customer and the refusal explainer', async () => {
    const sentence = serverSentence()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const client = new ApiClient({ baseUrl: 'https://api.test', getToken: () => null, setToken: () => {} })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ statusCode: 429, message: sentence }) })
    const refused = await putCustomer(client, {} as never).catch((e) => e)
    expect(isTooManyAttempts(refused)).toBe(true)
    expect(refused.message).toBe(sentence)
    expect(explainIdentityRefusal(refused)).toBe(sentence)
  })
})
