import * as React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { ApiError } from '@lolipay/api-client'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'
import {
  FIELDS, NOT_STARTED, DID_NOT_COMPLETE, AT_DIDIT, WAITING, REFUSED, ACCEPTED, provider,
} from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))
const network = vi.hoisted(() => ({ passphrase: 'Test SDF Network ; September 2015' }))
vi.mock('@/lib/trustline', () => ({
  get networkPassphrase() {
    return network.passphrase
  },
}))

const { IdentityRow } = await import('@/components/IdentityRow')

const TODO_ELSEWHERE =
  'If you already passed a check somewhere else and this still says To do, that check does not count for this provider wallet. Do the check again from this app.'
const ACCEPTED_WAIT =
  'Your identity check has passed. This page is waiting for the server to confirm that it counts for this provider wallet, and updates by itself. If this message stays for more than a minute, close this tab, open the app again and sign in.'
const TESTNET_NOTE =
  "On testnet this check runs in Didit's test mode, which returns a test result and does not confirm a real document. Do not upload your own identity document. Use only a sample document that Didit offers you."

function answering(get: unknown) {
  mockRequest.mockImplementation(async (method: string) => {
    if (method === 'GET') return get
    return { id: 'GDCP' }
  })
}

function failing() {
  mockRequest.mockImplementation(async () => {
    throw new Error('network down')
  })
}

function mount(extra: Parameters<typeof provider>[0] = {}) {
  return render(
    <TestProviders>
      <ul>
        <IdentityRow me={provider(extra)} />
      </ul>
    </TestProviders>,
  )
}

const badge = () => screen.getByTestId('identity-badge').textContent
const ok = () => screen.getByTestId('prereq-identity').getAttribute('data-ok')

describe('the provider app shows the identity check as a row with an honest badge', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    network.passphrase = 'Test SDF Network ; September 2015'
  })

  it('not started: To do, the row label, the form, the testnet note, and the sentence for a check done elsewhere', async () => {
    answering(NOT_STARTED)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-form')
    expect(screen.getByText('Identity check passed')).toBeTruthy()
    expect(badge()).toBe('To do')
    expect(ok()).toBe('false')
    expect(screen.getByTestId('identity-testnet-note').textContent).toBe(TESTNET_NOTE)
    expect(screen.getByTestId('identity-elsewhere').textContent).toBe(TODO_ELSEWHERE)
  })

  it('did not finish: To do with the coordinator message and the form again', async () => {
    answering(DID_NOT_COMPLETE)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-form')
    expect(badge()).toBe('To do')
    expect(screen.getByTestId('identity-message').textContent).toContain('did not complete')
  })

  it('open at Didit: Not finished, the coordinator message, a link to the provider page, no form, never "in review"', async () => {
    answering(AT_DIDIT)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-message')
    expect(badge()).toBe('Not finished')
    const link = screen.getByRole('link') as HTMLAnchorElement
    expect(link.href).toBe('https://verify.didit.me/s/abc123')
    expect(screen.queryByTestId('identity-form')).toBeNull()
    expect(screen.queryByTestId('identity-elsewhere')).toBeNull()
    expect(document.body.textContent).not.toMatch(/in review/i)
  })

  it('waiting for a result: Not finished with the coordinator message and no form', async () => {
    answering(WAITING)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-message')
    expect(badge()).toBe('Not finished')
    expect(screen.getByTestId('identity-message').textContent).toContain('still open at the provider')
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('refused: Refused with the reason, no form, no retry, no sentence about a check done elsewhere', async () => {
    answering(REFUSED)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-message')
    expect(badge()).toBe('Refused')
    expect(screen.getByTestId('identity-message').textContent).toBe('this identity was refused')
    expect(screen.queryByTestId('identity-form')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByTestId('identity-elsewhere')).toBeNull()
  })

  it('done: only when the server says the identity is accepted', async () => {
    answering(ACCEPTED)
    mount({ identityAccepted: true })
    await waitFor(() => expect(badge()).toBe('Done'))
    expect(ok()).toBe('true')
    expect(screen.queryByTestId('identity-form')).toBeNull()
    expect(screen.queryByTestId('identity-elsewhere')).toBeNull()
    expect(screen.getByTestId('identity-testnet-note').textContent).toBe(TESTNET_NOTE)
  })

  it('accepted at /customer while the server says not accepted: never Done', async () => {
    answering(ACCEPTED)
    mount({ identityAccepted: false })
    expect((await screen.findByTestId('identity-message')).textContent).toBe(ACCEPTED_WAIT)
    expect(badge()).toBe('—')
    expect(ok()).toBe('unknown')
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('/customer failing to load: no badge claim, an announced error, and not Done', async () => {
    failing()
    mount({ identityAccepted: false })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The status of your identity check could not be loaded. This page tries again by itself. If this message stays, check your internet connection.')
    expect(badge()).toBe('—')
    expect(ok()).toBe('unknown')
  })

  it('/customer failing to load while the server says accepted: still Done, from the field alone', async () => {
    failing()
    mount({ identityAccepted: true })
    await waitFor(() => expect(badge()).toBe('Done'))
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the field missing, /customer accepted: never Done', async () => {
    answering(ACCEPTED)
    mount()
    await waitFor(() => expect(badge()).toBe('—'))
    expect(ok()).toBe('unknown')
  })

  it('the field missing, /customer not started: To do', async () => {
    answering(NOT_STARTED)
    mount()
    await screen.findByTestId('identity-form')
    expect(badge()).toBe('To do')
  })

  it('the testnet note is absent when the app is not on the test network', async () => {
    network.passphrase = 'Public Global Stellar Network ; September 2015'
    answering(NOT_STARTED)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-form')
    expect(screen.queryByTestId('identity-testnet-note')).toBeNull()
  })

  it('submits the typed details, then moves focus to the status message', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return mockRequest.mock.calls.some((c) => c[0] === 'PUT') ? AT_DIDIT : NOT_STARTED
      return { id: 'GDCP' }
    })
    mount({ identityAccepted: false })
    const first = (await screen.findByLabelText(/First name/)) as HTMLInputElement
    expect(first.required).toBe(true)
    fireEvent.change(first, { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'Santoso' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'b@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() =>
      expect(mockRequest).toHaveBeenCalledWith('PUT', '/customer', {
        first_name: 'Budi',
        last_name: 'Santoso',
        email_address: 'b@example.com',
        id_type: 'id_card',
        id_country_code: 'IDN',
      }),
    )
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('identity-message')))
  })

  it('announces a refused submission', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return NOT_STARTED
      throw new ApiError(400, 'email_address is not valid')
    })
    mount({ identityAccepted: false })
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    const alert = await screen.findByTestId('identity-refusal')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(alert.textContent).toBe('email_address is not valid')
  })

  it('keeps the message in a polite live region', async () => {
    answering(WAITING)
    mount({ identityAccepted: false })
    const message = await screen.findByTestId('identity-message')
    expect(message.parentElement?.getAttribute('aria-live')).toBe('polite')
    expect(message.getAttribute('aria-live')).toBeNull()
  })

  it('done: the coordinator message of a stale answer is not shown beside Done', async () => {
    answering(AT_DIDIT)
    mount({ identityAccepted: true })
    await waitFor(() => expect(badge()).toBe('Done'))
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByTestId('identity-message')).toBeNull()
  })

  it.each([
    ['refused', { ...REFUSED, fields: FIELDS }, false],
    ['open at Didit', { ...AT_DIDIT, fields: FIELDS }, false],
    ['accepted', { ...ACCEPTED, fields: FIELDS }, false],
    ['done', { ...NOT_STARTED }, true],
  ])('offers no form when the state is %s even if the answer carries fields', async (_n, body, accepted) => {
    answering(body)
    mount({ identityAccepted: accepted })
    await waitFor(() => expect(mockRequest).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByTestId('identity-form')).toBeNull()
  })

  it('paints the Refused badge in the danger tone', async () => {
    answering(REFUSED)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-message')
    expect(screen.getByTestId('identity-badge').parentElement?.className).toContain('bg-lp-danger-soft')
  })

  it('does not take focus when a message is already there on load', async () => {
    answering(AT_DIDIT)
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-message')
    expect(document.activeElement).not.toBe(screen.getByTestId('identity-message'))
  })

  it('takes focus once after a submission and gives it back for good, so a later change of the message does not pull the user out of another field', async () => {
    let wrote = false
    let reads = 0
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        wrote = true
        return { id: 'GDCP' }
      }
      reads += 1
      return wrote ? (reads % 2 ? AT_DIDIT : WAITING) : NOT_STARTED
    })
    render(
      <TestProviders>
        <ul>
          <IdentityRow me={provider({ identityAccepted: false })} />
        </ul>
        <input data-testid="elsewhere" />
      </TestProviders>,
    )
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('identity-message')))
    const other = screen.getByTestId('elsewhere')
    other.focus()
    await act(async () => {
      queryClient.setQueryData(['customer'], AT_DIDIT)
    })
    await waitFor(() => expect(screen.getByTestId('identity-message').textContent).toContain('complete it at'))
    expect(document.activeElement).toBe(other)
  })

  it('a second submit that leaves the message unchanged still hands focus to the message', async () => {
    mockRequest.mockImplementation(async (method: string) =>
      method === 'PUT' ? { id: 'GDCP' } : { ...NOT_STARTED, message: 'Fill in the form below.' },
    )
    render(
      <TestProviders>
        <ul>
          <IdentityRow me={provider({ identityAccepted: false })} />
        </ul>
        <input data-testid="elsewhere" />
      </TestProviders>,
    )
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('identity-message')))
    screen.getByTestId('elsewhere').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('identity-message')))
  })

  it('says plainly that too many attempts came from the connection on a 429', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return NOT_STARTED
      throw new ApiError(429, 'ThrottlerException: Too Many Requests')
    })
    mount({ identityAccepted: false })
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    expect((await screen.findByTestId('identity-refusal')).textContent).toBe(
      'Too many attempts. Wait a minute, then try again.',
    )
  })

  it('hides a raw transport error behind a plain sentence', async () => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return NOT_STARTED
      throw new Error('PUT /customer → 500')
    })
    mount({ identityAccepted: false })
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    expect((await screen.findByTestId('identity-refusal')).textContent).toBe('Could not start the check. Try again.')
  })

  it('asks the lpMe read to refresh when /customer says accepted and the server has not confirmed', async () => {
    answering(ACCEPTED)
    const spy = vi.spyOn(queryClient, 'invalidateQueries')
    mount({ identityAccepted: false })
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['lpMe'] }))
  })

  it('does not ask for that refresh when the server already confirmed', async () => {
    answering(ACCEPTED)
    const spy = vi.spyOn(queryClient, 'invalidateQueries')
    mount({ identityAccepted: true })
    await waitFor(() => expect(badge()).toBe('Done'))
    await new Promise((r) => setTimeout(r, 30))
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['lpMe'] })
  })
})

describe('a raw server answer never reaches the provider', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    network.passphrase = 'Test SDF Network ; September 2015'
  })
  it.each([
    ['Internal server error', 500],
    ['PUT /customer → 502', 502],
    ['Unauthorized', 401],
  ])('%s hides behind the plain sentence', async (message, status) => {
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'GET') return NOT_STARTED
      throw new ApiError(status, message)
    })
    mount({ identityAccepted: false })
    fireEvent.change(await screen.findByLabelText(/First name/), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText(/Last name/), { target: { value: 'S' } })
    fireEvent.change(screen.getByLabelText(/Email address/), { target: { value: 'x@y.id' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    expect((await screen.findByTestId('identity-refusal')).textContent).toBe('Could not start the check. Try again.')
  })
})

describe('the identity form says what to type and sends what it shows', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    network.passphrase = 'Test SDF Network ; September 2015'
  })

  const fill = async () => {
    fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Budi' } })
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Santoso' } })
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'b@example.com' } })
  }

  it('uses the shared labels, the hints and the limits', async () => {
    mockRequest.mockImplementation(async () => NOT_STARTED)
    mount({ identityAccepted: false })
    await fill()
    expect(screen.getByLabelText('Identity document').tagName).toBe('SELECT')
    expect((screen.getByLabelText('Country that issued it (3-letter code)') as HTMLInputElement).value).toBe('IDN')
    for (const [label, text] of [
      ['Last name', 'If your document shows only one name, write it in both boxes.'],
      ['Country that issued it (3-letter code)', 'Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.'],
    ]) {
      const ref = screen.getByLabelText(label).getAttribute('aria-describedby')
      expect(ref).toBeTruthy()
      expect(document.getElementById(ref as string)?.textContent).toBe(text)
    }
    expect(screen.getByLabelText('First name').hasAttribute('aria-describedby')).toBe(false)
    expect(screen.getByText('If your document shows only one name, write it in both boxes.')).toBeTruthy()
    expect(screen.getByText('Keep IDN for Indonesia. For another country, use its 3-letter code, for example SGP for Singapore.')).toBeTruthy()
    for (const label of ['First name', 'Last name']) {
      const input = screen.getByLabelText(label) as HTMLInputElement
      expect(input.getAttribute('pattern')).toBe('.*\\S.*')
      expect(input.getAttribute('title')).toBe('Fill in this box. Spaces alone do not count.')
      expect(input.maxLength).toBe(255)
    }
    expect((screen.getByLabelText('Email address') as HTMLInputElement).maxLength).toBe(255)
    expect(screen.getByLabelText('Country that issued it (3-letter code)').hasAttribute('maxlength')).toBe(false)
    expect((screen.getByLabelText('Country that issued it (3-letter code)') as HTMLInputElement).getAttribute('title')).toBe(
      'Use the 3-letter code, for example IDN for Indonesia.',
    )
  })

  it('does not send a Last name that is only a space, and does not send a country of nine letters', async () => {
    mockRequest.mockImplementation(async (method: string) => (method === 'PUT' ? { id: 'GDCP' } : NOT_STARTED))
    mount({ identityAccepted: false })
    await fill()
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(mockRequest.mock.calls.some((c) => c[0] === 'PUT')).toBe(false)
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Santoso' } })
    fireEvent.change(screen.getByLabelText('Country that issued it (3-letter code)'), { target: { value: 'Indonesia' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(mockRequest.mock.calls.some((c) => c[0] === 'PUT')).toBe(false)
  })

  it('sends the document type and the country it shows when the person never touches them', async () => {
    mockRequest.mockImplementation(async (method: string) => (method === 'PUT' ? { id: 'GDCP' } : NOT_STARTED))
    mount({ identityAccepted: false })
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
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
    mockRequest.mockImplementation(async (method: string) => (method === 'PUT' ? { id: 'GDCP' } : NOT_STARTED))
    mount({ identityAccepted: false })
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Your details were received, but the check has not started yet. Make sure every box is filled in, then press Start verification again.',
      ),
    )
  })

  it('keeps saying the check has not started when a later read fails, because the result was read', async () => {
    let failing = false
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') return { id: 'GDCP' }
      if (failing) throw new Error('network down')
      return NOT_STARTED
    })
    mount({ identityAccepted: false })
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('the check has not started yet'))
    const first = screen.getByRole('alert').textContent
    failing = true
    await act(async () => {
      await queryClient.refetchQueries()
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(queryClient.getQueryState(['customer'])?.status).toBe('error')
    expect(screen.getAllByRole('alert').map((n) => n.textContent)).toContain(first)
    expect(screen.queryByText(/could not read the result/)).toBeNull()
  })

  it('drops the old server message when a send succeeds and the read after it fails, so the old message is not read as the new result', async () => {
    let sent = false
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        sent = true
        return { id: 'GDCP' }
      }
      if (sent) throw new Error('network down')
      return DID_NOT_COMPLETE
    })
    mount({ identityAccepted: false })
    await screen.findByTestId('identity-form')
    expect(screen.getByTestId('identity-message').textContent).toContain('did not complete')
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Your details were sent, but this page could not read the result. Reload this page before you send them again.',
      ),
    )
    expect(screen.queryByText(/did not complete/)).toBeNull()
  })

  it('says the page could not read the result when the read after the send fails', async () => {
    let sent = false
    mockRequest.mockImplementation(async (method: string) => {
      if (method === 'PUT') {
        sent = true
        return { id: 'GDCP' }
      }
      if (sent) throw new Error('network down')
      return NOT_STARTED
    })
    mount({ identityAccepted: false })
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Start verification' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(
        'Your details were sent, but this page could not read the result. Reload this page before you send them again.',
      ),
    )
  })
})
