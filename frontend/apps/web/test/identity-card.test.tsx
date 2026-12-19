import * as React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'

vi.mock('@/lib/wallet-kit', () => ({
  getDefaultKit: vi.fn(() => ({})),
}))

const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const { IdentityCard } = await import('@/components/IdentityCard')
const { splitProviderLink, explainIdentityRefusal } = await import('@/lib/kyc')
const { ApiError } = await import('@lolipay/api-client')

const FIELDS = {
  first_name: { type: 'string', description: 'given name as it appears on the identity document' },
  last_name: { type: 'string', description: 'family name as it appears on the identity document' },
  email_address: { type: 'string', description: 'an address that can receive verification mail' },
  id_type: { type: 'string', description: 'the kind of identity document being presented' },
  id_country_code: { type: 'string', description: 'ISO 3166-1 alpha-3 code of the issuing country' },
}

const OPEN_AT_PROVIDER =
  'this verification is open at the provider — complete it at https://verify.didit.me/s/abc123; if it has expired, submit your details again after a day and a new one will be opened'

const AWAITING_SCREENING =
  'identity checks passed, but the sanctions screening this anchor requires has not been completed, so no trade can be opened yet'

function answering(get: unknown) {
  mockRequest.mockImplementation(async (method: string) => {
    if (method === 'GET') return get
    return { id: 'GDCP' }
  })
}

function mount() {
  return render(
    <TestProviders>
      <IdentityCard />
    </TestProviders>,
  )
}

describe('the identity card is this app’s own door to verification', () => {
  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    queryClient.clear()
    mockRequest.mockReset()
  })

  it('asks the anchor what it holds about this customer', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-card')
    expect(mockRequest).toHaveBeenCalledWith('GET', '/customer')
  })

  it('builds the form from the fields the anchor asked for, never from a list this app invented', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      expect(document.querySelector(`[name="${name}"]`)).toBeTruthy()
    }
    expect(document.querySelectorAll('#identity-form-fields input').length).toBe(4)
    expect(document.querySelectorAll('#identity-form-fields select').length).toBe(1)
  })

  it('sends exactly what was typed to PUT /customer', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')

    fireEvent.change(document.querySelector('[name="first_name"]')!, { target: { value: 'Budi' } })
    fireEvent.change(document.querySelector('[name="last_name"]')!, { target: { value: 'Santoso' } })
    fireEvent.change(document.querySelector('[name="email_address"]')!, { target: { value: 'budi@example.com' } })
    fireEvent.change(document.querySelector('[name="id_type"]')!, { target: { value: 'id_card' } })
    fireEvent.change(document.querySelector('[name="id_country_code"]')!, { target: { value: 'IDN' } })

    fireEvent.submit(screen.getByTestId('identity-form'))

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith('PUT', '/customer', {
        first_name: 'Budi',
        last_name: 'Santoso',
        email_address: 'budi@example.com',
        id_type: 'id_card',
        id_country_code: 'IDN',
      })
    })
  })

  it('replaces the form with the provider page once the anchor has opened one, so nobody submits the same details twice', async () => {
    let asked = 0
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') {
        asked += 1
        return asked === 1
          ? { status: 'NEEDS_INFO', fields: FIELDS }
          : { id: 'GDCP', status: 'PROCESSING', message: OPEN_AT_PROVIDER }
      }
      return { id: 'GDCP' }
    })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value: 'x' } })
    }
    fireEvent.submit(screen.getByTestId('identity-form'))

    await waitFor(() => {
      expect(screen.queryByTestId('identity-form')).toBeNull()
    })
    expect(
      screen.getByTestId('identity-card').querySelector('a')?.getAttribute('href'),
    ).toBe('https://verify.didit.me/s/abc123')
  })

  it('will not let a half-filled submission leave the browser, because the anchor records it as incomplete rather than refusing it', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      expect(document.querySelector(`[name="${name}"]`)!.hasAttribute('required')).toBe(true)
    }
    expect(document.querySelector('[name="email_address"]')!.getAttribute('type')).toBe('email')
  })

  it('opens the anchor’s own sentence, with the provider page reachable from it', async () => {
    answering({ id: 'GDCP', status: 'PROCESSING', message: OPEN_AT_PROVIDER })
    mount()
    const card = await screen.findByTestId('identity-card')
    expect(card.textContent).toContain('this verification is open at the provider')
    expect(card.textContent).toContain('if it has expired, submit your details again after a day')

    const link = card.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://verify.didit.me/s/abc123')
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('shows a waiting customer the anchor’s words and promises no conclusion of its own', async () => {
    answering({ id: 'GDCP', status: 'PROCESSING', message: AWAITING_SCREENING })
    mount()
    const card = await screen.findByTestId('identity-card')
    expect(card.textContent).toContain(AWAITING_SCREENING)
    expect(card.querySelector('a')).toBeNull()
    expect(card.textContent).not.toMatch(/soon|shortly|will be|any moment/i)
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('says verified only for the status the anchor lets through its own money gate', async () => {
    answering({ id: 'GDCP', status: 'ACCEPTED', provided_fields: FIELDS })
    mount()
    const card = await screen.findByTestId('identity-card')
    expect(card.textContent).toContain('Verified')
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('repeats a refusal in the anchor’s words and offers no way to resubmit, because the anchor will not take one', async () => {
    answering({ id: 'GDCP', status: 'REJECTED', message: 'this identity was refused' })
    mount()
    const card = await screen.findByTestId('identity-card')
    expect(card.textContent).toContain('this identity was refused')
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('shows the anchor’s refusal when the submission is turned down, rather than a success this app invented', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return { status: 'NEEDS_INFO', fields: FIELDS }
      throw new ApiError(400, 'this anchor has already opened 40 verifications in the last day, which is its whole budget')
    })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value: 'x' } })
    }
    fireEvent.submit(screen.getByTestId('identity-form'))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'this anchor has already opened 40 verifications in the last day, which is its whole budget',
    )
  })

  it.each([
    ['a gateway error', () => new ApiError(502, 'PUT /customer → 502')],
    ['a server error with a raw body', () => new ApiError(500, 'Internal server error')],
    ['an expired session', () => new ApiError(401, 'Unauthorized')],
    ['a browser that could not connect', () => new TypeError('Failed to fetch')],
    ['a Safari connection message', () => new TypeError('The network connection was lost.')],
    ['a blank message', () => new ApiError(400, '   ')],
    ['a raw request line on a refusal', () => new ApiError(403, 'PUT /customer → 403')],
  ])('shows a plain sentence, not the raw error, when the submission cannot get through (%s)', async (_n, make) => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return { status: 'NEEDS_INFO', fields: FIELDS }
      throw make()
    })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value: 'x' } })
    }
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByTestId('identity-refusal')).textContent).toBe('Could not start the check. Try again.')
  })

  it('keeps a sentence our own server wrote while it is unavailable (503)', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return { status: 'NEEDS_INFO', fields: FIELDS }
      throw new ApiError(503, 'identity checks are paused for now')
    })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value: 'x' } })
    }
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByTestId('identity-refusal')).textContent).toBe('identity checks are paused for now')
  })

  it('says plainly that too many attempts came from the connection on a real 429', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return { status: 'NEEDS_INFO', fields: FIELDS }
      throw new ApiError(429, 'ThrottlerException: Too Many Requests')
    })
    mount()
    await screen.findByTestId('identity-form')
    for (const name of Object.keys(FIELDS)) {
      fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value: 'x' } })
    }
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Wait a minute, then try again.')
  })

  it('renders nothing at all when the anchor cannot be reached, so no status is fabricated', async () => {
    mockRequest.mockRejectedValue(new Error('network down'))
    mount()
    await waitFor(() => {
      expect(screen.queryByTestId('identity-card')).toBeNull()
    })
  })
})

describe('explainIdentityRefusal keeps what our server wrote and drops raw request lines', () => {
  const x = explainIdentityRefusal
  it.each([[400,'account does not match the account this token speaks for'],[403,'this identity was refused and cannot be resubmitted here'],[403,'this wallet is no longer permitted to register a customer'],[404,'this token names an account that cannot be read'],[503,'this anchor has already opened 40 verifications in the last day, which is its whole budget'],[503,'identity verification could not be started']])('kept %s %s',(s,m)=>expect(x(new ApiError(s,m))).toBe(m))
  it.each([401,429,403,413,503,202])('no raw request line %s',(s)=>expect(x(new ApiError(s,`PUT /customer → ${s}`))).not.toContain('→'))
  it('a 429 keeps the sentence our server wrote, and says the connection sentence for the throttler and for no text',()=>{
    const want = 'Too many attempts. Wait a minute, then try again.'
    const own = 'Five identity checks were started for this wallet account in the last 24 hours, which is the limit. Wait 24 hours, then try again.'
    expect(x(new ApiError(429,own))).toBe(own)
    expect(x(new ApiError(429,'ThrottlerException: Too Many Requests'))).toBe(want)
    expect(x(new ApiError(429,''))).toBe(want)
  })

})

describe('the identity form says what to type and sends what it shows', () => {
  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    queryClient.clear()
    mockRequest.mockReset()
  })

  const change = (name: string, value: string) =>
    fireEvent.change(document.querySelector(`[name="${name}"]`)!, { target: { value } })

  it('uses the shared labels, hints and limits', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    expect(screen.getByLabelText('First name')).toBeTruthy()
    expect(screen.getByLabelText('Last name')).toBeTruthy()
    expect(screen.getByLabelText('Email address')).toBeTruthy()
    expect(screen.getByLabelText('Identity document').tagName).toBe('SELECT')
    const country = screen.getByLabelText('Country that issued it (3-letter code)') as HTMLInputElement
    expect(country.value).toBe('IDN')
    for (const [label, text] of [
      ['Last name', 'If your document shows only one name, write it in both boxes.'],
      ['Country that issued it (3-letter code)', 'Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.'],
    ]) {
      const ref = screen.getByLabelText(label).getAttribute('aria-describedby')
      expect(ref).toBeTruthy()
      expect(document.getElementById(ref as string)?.textContent).toBe(text)
    }
    expect(screen.getByLabelText('First name').hasAttribute('aria-describedby')).toBe(false)
    expect(country.getAttribute('pattern')).toBe('[A-Za-z]{3}')
    expect(country.hasAttribute('maxlength')).toBe(false)
    expect(country.getAttribute('title')).toBe('Use the 3-letter code, for example IDN for Indonesia.')
    expect(screen.getByText('If your document shows only one name, write it in both boxes.')).toBeTruthy()
    expect(screen.getByText('Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.')).toBeTruthy()
    for (const label of ['First name', 'Last name']) {
      const input = screen.getByLabelText(label) as HTMLInputElement
      expect(input.getAttribute('pattern')).toBe('.*\\S.*')
      expect(input.getAttribute('title')).toBe('Fill in this box. Spaces alone do not count.')
      expect(input.maxLength).toBe(255)
    }
    expect((screen.getByLabelText('Email address') as HTMLInputElement).maxLength).toBe(255)
  })

  it('does not send a Last name that is only a space when the button is pressed', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    change('first_name', 'Budi')
    change('last_name', ' ')
    change('email_address', 'b@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(mockRequest.mock.calls.some((c) => c[0] === 'PUT')).toBe(false)
  })

  it('sends the document type and the country it shows when the person never touches them', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    change('first_name', 'Budi')
    change('last_name', 'Santoso')
    change('email_address', 'b@example.com')
    fireEvent.submit(screen.getByTestId('identity-form'))
    await waitFor(() =>
      expect(mockRequest).toHaveBeenCalledWith('PUT', '/customer', {
        first_name: 'Budi',
        last_name: 'Santoso',
        email_address: 'b@example.com',
        id_type: 'id_card',
        id_country_code: 'IDN',
      }),
    )
  })

  it('says the check has not started when the read after the send still asks for details', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    change('first_name', 'Budi')
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your details were received, but the check has not started yet. Make sure every box is filled in, then press Start verification again.',
    )
  })

  it('shows no alert before the first press', async () => {
    answering({ status: 'NEEDS_INFO', fields: FIELDS })
    mount()
    await screen.findByTestId('identity-form')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps saying the check has not started when a later read fails, because the result was read', async () => {
    let failing = false
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') return { id: 'GDCP' }
      if (failing) throw new Error('network down')
      return { status: 'NEEDS_INFO', fields: FIELDS }
    })
    mount()
    await screen.findByTestId('identity-form')
    change('first_name', 'Budi')
    fireEvent.submit(screen.getByTestId('identity-form'))
    const first = (await screen.findByRole('alert')).textContent
    expect(first).toContain('the check has not started yet')
    failing = true
    await act(async () => {
      await queryClient.refetchQueries()
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(queryClient.getQueryState(['customer'])?.status).toBe('error')
    expect(screen.getByRole('alert').textContent).toBe(first)
  })

  it('drops the old server message when a send succeeds and the read after it fails, so the old message is not read as the new result', async () => {
    let sent = false
    const OLD = 'this verification did not complete, so no trade can be opened yet; submit your details again and a new one will be opened'
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        sent = true
        return { id: 'GDCP' }
      }
      if (sent) throw new Error('network down')
      return { status: 'NEEDS_INFO', fields: FIELDS, message: OLD }
    })
    mount()
    await screen.findByTestId('identity-form')
    expect(screen.getByText(OLD)).toBeTruthy()
    change('first_name', 'Budi')
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your details were sent, but this page could not read the result. Reload this page before you send them again.',
    )
    expect(screen.queryByText(OLD)).toBeNull()
  })

  it('says the page could not read the result when the read after the send fails', async () => {
    let sent = false
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        sent = true
        return { id: 'GDCP' }
      }
      if (sent) throw new Error('network down')
      return { status: 'NEEDS_INFO', fields: FIELDS }
    })
    mount()
    await screen.findByTestId('identity-form')
    change('first_name', 'Budi')
    fireEvent.submit(screen.getByTestId('identity-form'))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your details were sent, but this page could not read the result. Reload this page before you send them again.',
    )
  })
})

describe('the provider page is pulled out of the sentence the anchor wrote', () => {
  it('finds the link and leaves the punctuation around it alone', () => {
    expect(splitProviderLink(OPEN_AT_PROVIDER)).toEqual([
      'this verification is open at the provider — complete it at ',
      'https://verify.didit.me/s/abc123',
      '; if it has expired, submit your details again after a day and a new one will be opened',
    ])
  })

  it('returns no link from a sentence that carries none', () => {
    expect(splitProviderLink(AWAITING_SCREENING)).toEqual([AWAITING_SCREENING, null, ''])
  })

  it('never turns a plain-http address into a link, because the anchor only ever writes https', () => {
    expect(splitProviderLink('open it at http://verify.didit.me/s/abc')).toEqual([
      'open it at http://verify.didit.me/s/abc',
      null,
      '',
    ])
  })
})

describe('the identity card on testnet', () => {
  const NOTE =
    'This is a test. Do not upload your own identity document. Use only a sample document that Didit offers you.'

  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    queryClient.clear()
    mockRequest.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('says it is a test next to the Didit link', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet')
    answering({ status: 'PROCESSING', message: OPEN_AT_PROVIDER })
    mount()
    expect((await screen.findByTestId('identity-test-note')).textContent).toBe(NOTE)
  })

  it('does not say it on the public network', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'public')
    answering({ status: 'PROCESSING', message: OPEN_AT_PROVIDER })
    mount()
    await screen.findByTestId('identity-card')
    expect(screen.queryByTestId('identity-test-note')).toBeNull()
  })

  it.each([
    ['NEXT_PUBLIC_STELLAR_NETWORK', 'mainnet', false],
    ['NEXT_PUBLIC_STELLAR_NETWORK', 'testnet', true],
  ])('%s=%s decides alone', async (name, value, shown) => {
    vi.stubEnv(name, value)
    vi.stubEnv('NEXT_PUBLIC_RPC_URL', shown ? 'https://rpc.example.org' : 'https://soroban-testnet.stellar.org')
    answering({ status: 'PROCESSING', message: OPEN_AT_PROVIDER })
    mount()
    await screen.findByTestId('identity-card')
    expect(screen.queryByTestId('identity-test-note') !== null).toBe(shown)
  })

  it.each([
    ['https://soroban-testnet.stellar.org', true],
    ['https://mainnet.sorobanrpc.com', false],
    ['', true],
  ])('with no network name, the RPC address %s decides (%s)', async (rpc, shown) => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', '')
    vi.stubEnv('NEXT_PUBLIC_RPC_URL', rpc)
    answering({ status: 'PROCESSING', message: OPEN_AT_PROVIDER })
    mount()
    await screen.findByTestId('identity-card')
    expect(screen.queryByTestId('identity-test-note') !== null).toBe(shown)
  })

  it('does not say it where there is no Didit link', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet')
    answering({ status: 'ACCEPTED', message: 'verified' })
    mount()
    await screen.findByTestId('identity-card')
    expect(screen.queryByTestId('identity-test-note')).toBeNull()
  })
})
