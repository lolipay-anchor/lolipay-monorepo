export const SESSION_EXPIRED_EVENT = 'lolipay:session-expired'
export const SESSION_EXPIRED = 'Your session expired. Reconnect your wallet to continue.'

export const TOO_MANY_ATTEMPTS =
  'Too many attempts. Wait a minute, then try again.'

export const isFrameworkTooManyText = (text: string) => text.trim() === '' || /^ThrottlerException/.test(text.trim())

export class ApiError extends Error { constructor(public status: number, msg: string){ super(msg) } }
export class ApiClient {
  constructor(private o: { baseUrl: string; getToken: () => string | null; setToken: (t: string) => void }) {}
  get setToken() { return this.o.setToken }

  get baseUrl() { return this.o.baseUrl }
  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    return (await this.requestWithDate<T>(method, path, body)).data
  }

  async requestWithDate<T>(method: string, path: string, body?: unknown, cache?: RequestCache): Promise<{ data: T; date: string | null; sentAt: number; receivedAt: number }> {
    const token = this.o.getToken()

    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData
    const headers: Record<string,string> = isFormData ? {} : { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = `Bearer ${token}`
    const sentAt = Date.now()
    const res = await fetch(this.o.baseUrl + path, {
      method,
      headers,
      body: isFormData ? (body as FormData) : body ? JSON.stringify(body) : undefined,
      ...(cache ? { cache } : {}),
    })
    const receivedAt = Date.now()
    if (!res.ok) await this.refuse(res, token, method, path)

    const date = res.headers?.get?.('date') ?? null
    if (res.status === 204) return { data: undefined as T, date, sentAt, receivedAt }
    try {
      return { data: (await res.json()) as T, date, sentAt, receivedAt }
    } catch {
      throw new ApiError(res.status, `${method} ${path} → ${res.status}`)
    }
  }

  async requestBlob(method: string, path: string): Promise<Blob> {
    const token = this.o.getToken()
    const headers: Record<string, string> = {}
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch(this.o.baseUrl + path, { method, headers })
    if (!res.ok) await this.refuse(res, token, method, path)
    return res.blob()
  }

  private async refuse(res: Response, token: string | null, method: string, path: string): Promise<never> {
    let detail = ''
    try {
      const m: unknown = ((await res.json()) as { message?: unknown } | null)?.message
      if (typeof m === 'string') detail = m
      else if (Array.isArray(m) && m.every((x) => typeof x === 'string')) detail = m.join(', ')
    } catch {
    }
    if (res.status === 401 && token) {
      if (this.o.getToken() === token) {
        this.o.setToken('')
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
      }
      throw new ApiError(401, SESSION_EXPIRED)
    }
    if (res.status === 429 && isFrameworkTooManyText(detail)) detail = TOO_MANY_ATTEMPTS
    throw new ApiError(res.status, detail || `${method} ${path} → ${res.status}`)
  }
}
