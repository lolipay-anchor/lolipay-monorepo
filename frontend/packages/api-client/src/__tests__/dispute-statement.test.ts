import { describe, it, expect, vi, afterEach } from 'vitest'
import { ApiClient } from '../http'
import { postDisputeStatement, downloadDisputeStatementFile } from '../endpoints'

describe('dispute statement endpoints', () => {
  afterEach(() => { vi.restoreAllMocks() })

  function makeClient() {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const client = new ApiClient({ baseUrl: 'https://api.test', getToken: () => 'jwt-token', setToken: () => {} })
    return { client, fetchMock }
  }

  it('postDisputeStatement sends the note and the file as one form', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ saved: true }) })
    const file = new Blob(['x'], { type: 'image/png' })
    const result = await postDisputeStatement(client, 'ord_1', { note: 'my side', file })
    const [url, opts] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.test/orders/ord_1/dispute-statement')
    expect(opts.method).toBe('POST')
    expect(opts.body).toBeInstanceOf(FormData)
    expect(opts.body.get('note')).toBe('my side')
    expect(opts.body.get('file')).toBeInstanceOf(Blob)
    expect(result).toEqual({ saved: true })
  })

  it('postDisputeStatement without a file sends no file part', async () => {
    const { client, fetchMock } = makeClient()
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ saved: true }) })
    await postDisputeStatement(client, 'ord_1', { note: 'text only' })
    expect(fetchMock.mock.calls[0][1].body.has('file')).toBe(false)
  })

  it.each(['user', 'lp'] as const)('downloadDisputeStatementFile asks for the %s side', async (side) => {
    const { client, fetchMock } = makeClient()
    const blob = new Blob(['b'])
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, blob: async () => blob })
    expect(await downloadDisputeStatementFile(client, 'ord_1', side)).toBe(blob)
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api.test/orders/ord_1/dispute-evidence?statement=${side}`)
  })
})
