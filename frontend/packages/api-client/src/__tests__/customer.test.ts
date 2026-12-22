import { describe, it, expect, vi, afterEach } from 'vitest'
import { ApiClient, ApiError } from '../http'
import { getCustomer, putCustomer } from '../endpoints'
import { splitProviderLink, isTooManyAttempts } from '../kyc'

function makeClient() {
  const fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  const client = new ApiClient({ baseUrl: 'https://api.test', getToken: () => null, setToken: () => {} })
  return { client, fetchMock }
}

describe('customer endpoints', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('getCustomer reads GET /customer', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ status: 'NEEDS_INFO' }) })
    expect(await getCustomer(client)).toEqual({ status: 'NEEDS_INFO' })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/customer')
    expect(fetchMock.mock.calls[0][1].method).toBe('GET')
  })

  it('putCustomer sends the typed fields as the body of PUT /customer', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: true, status: 202, json: async () => ({ id: 'G1' }) })
    await putCustomer(client, { first_name: 'Budi' })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.test/customer')
    expect(fetchMock.mock.calls[0][1].method).toBe('PUT')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ first_name: 'Budi' })
  })
})

describe('splitProviderLink', () => {
  it('cuts the message around an https link and stops the link at a semicolon', () => {
    expect(splitProviderLink('complete it at https://verify.didit.me/s/1; if expired')).toEqual([
      'complete it at ', 'https://verify.didit.me/s/1', '; if expired',
    ])
  })

  it('returns the whole message and no link when there is none, and never a non-https link', () => {
    expect(splitProviderLink('no link here')).toEqual(['no link here', null, ''])
    expect(splitProviderLink('go to http://evil.example/')).toEqual(['go to http://evil.example/', null, ''])
  })

  it.each([
    'https://verify.didit.me@evil.example/x',
    'https://user:pw@verify.didit.me/x',
    'https://user@verify.didit.me/x',
    'https://:pw@verify.didit.me/x',
    'https://verify.didit.me.evil.example/x',
    'https://evil.example/verify.didit.me',
    'https://sub.verify.didit.me/x',
    'https://verify.didit.me:8443/x',
    'https://example.com/s/1',
  ])('refuses %s as a link', (url) => {
    const message = `complete it at ${url}; if expired`
    expect(splitProviderLink(message)).toEqual([message, null, ''])
  })

  it('accepts the Didit host over https with a path and a query', () => {
    expect(splitProviderLink('at https://verify.didit.me/u/abc?x=1; later')[1]).toBe('https://verify.didit.me/u/abc?x=1')
  })
})

describe('isTooManyAttempts', () => {
  it('is true only for an error carrying status 429', () => {
    expect(isTooManyAttempts(new ApiError(429, 'x'))).toBe(true)
    expect(isTooManyAttempts(new ApiError(500, 'x'))).toBe(false)
    expect(isTooManyAttempts(new Error('429'))).toBe(false)
    expect(isTooManyAttempts(null)).toBe(false)
  })
})

describe('a 429 reads the connection sentence unless our server wrote its own', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const SENTENCE =
    'Too many attempts. Wait a minute, then try again.'

  it.each([
    ['a framework body', { message: 'ThrottlerException: Too Many Requests' }],
    ['an empty body', {}],
  ])('with %s', async (_n, body) => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => body })
    await expect(getCustomer(client)).rejects.toMatchObject({ status: 429, message: SENTENCE })
  })

  it.each([
    ['text that starts with ThrottlerException', { message: 'ThrottlerException: Slow down' }],
    ['a message that is an object', { message: { reason: 'x' } }],
    ['a message that is a number', { message: 429 }],
    ['a list of things that are not text', { message: [{ a: 1 }, 2] }],
  ])('reads the friendly sentence for %s, as an ApiError', async (_n, body) => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => body })
    const refused = await getCustomer(client).catch((e) => e)
    expect(refused).toBeInstanceOf(ApiError)
    expect(refused).toMatchObject({ status: 429, message: SENTENCE })
  })

  it('keeps a sentence our server wrote on a 429', async () => {
    const own = 'Five identity checks were started for this wallet account in the last 24 hours, which is the limit. Wait 24 hours, then try again.'
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ message: own }) })
    await expect(getCustomer(client)).rejects.toMatchObject({ status: 429, message: own })
  })

  it('leaves other statuses with their own words', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ message: 'bad field' }) })
    await expect(getCustomer(client)).rejects.toMatchObject({ status: 400, message: 'bad field' })
  })

  it('leaves a 503 with its own words, not the sentence for too many attempts', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({ message: 'partner down' }) })
    await expect(getCustomer(client)).rejects.toMatchObject({ status: 503, message: 'partner down' })
  })
})
