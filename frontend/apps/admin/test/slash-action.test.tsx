import * as React from 'react'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getSlashTx: vi.fn(), getSlashState: vi.fn() }
})

import * as apiClient from '@lolipay/api-client'
import { SlashAction, providerDefaulted, formatWindow } from '@/app/orders/page'
import type { Order } from '@lolipay/api-client'

const BASE = {
  id: 'o1',
  trade_id: 't1',
  user_address: 'GUSER',
  lp_wallet: 'GLP',
  rail: 'BANK',
  usdc_amount: '1000000000',
  fiat_amount: '1600000',
  fiat_currency: 'IDR',
  rate_snapshot: '16000',
  platform_fee_bps: 30,
  lp_fee_bps: 120,
  pay_deadline: 1,
  confirm_deadline: 2,
  dispute_deadline: 3,
  expires_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
} as unknown as Order

const SETTLED = new Date(Date.now() - 60_000).toISOString()
const DISPUTED_AFTER = new Date(Date.now() - 30_000).toISOString()

function order(flow: string, status: string): Order {
  return {
    ...BASE,
    flow,
    status,
    settled_at: SETTLED,
    dispute_at: DISPUTED_AFTER,
  } as unknown as Order
}

function undisputed(flow: string, status: string): Order {
  return { ...BASE, flow, status, settled_at: SETTLED, dispute_at: null } as unknown as Order
}

describe('providerDefaulted — who the bond can answer for', () => {
  it('is true only where the provider ended up holding the money', () => {
    expect(providerDefaulted(order('TOP_UP', 'REFUNDED'))).toBe(true)
    expect(providerDefaulted(order('WITHDRAW', 'RELEASED'))).toBe(true)
  })

  it('is false where the user did, because a user posts no bond', () => {
    expect(providerDefaulted(order('TOP_UP', 'RELEASED'))).toBe(false)
    expect(providerDefaulted(order('WITHDRAW', 'REFUNDED'))).toBe(false)
  })

  it('is false before settlement, where the escrow is still the remedy', () => {
    for (const s of ['MATCHED', 'AWAITING_ONCHAIN', 'FUNDED', 'FIAT_PAID']) {
      expect(providerDefaulted(order('WITHDRAW', s))).toBe(false)
      expect(providerDefaulted(order('TOP_UP', s))).toBe(false)
    }
  })

  it('is false on a healthy settlement that nobody disputed', () => {
    expect(providerDefaulted(undisputed('WITHDRAW', 'RELEASED'))).toBe(false)
    expect(providerDefaulted(undisputed('TOP_UP', 'REFUNDED'))).toBe(false)
  })

  it('is true when the dispute and the settlement carry the same time, because the clock no longer decides', () => {
    const at = new Date(Date.now() - 10_000).toISOString()
    const sameTime = { ...BASE, flow: 'WITHDRAW', status: 'RELEASED', settled_at: at, dispute_at: at } as unknown as Order
    expect(providerDefaulted(sameTime)).toBe(true)
  })

  it('is true for an older dispute too, and leaves it to the recovery state to say whether anything is liable', () => {
    const preSettlement = {
      ...BASE,
      flow: 'WITHDRAW',
      status: 'RELEASED',
      settled_at: new Date(Date.now() - 10_000).toISOString(),
      dispute_at: new Date(Date.now() - 60_000).toISOString(),
    } as unknown as Order
    expect(providerDefaulted(preSettlement)).toBe(true)
  })

  it.each([
    ['an open dispute status alone', { status: 'DISPUTED', settled_status: 'REFUNDED' }],
    ['a filer alone', { status: 'REFUNDED', dispute_by: 'user' }],
    ['a dispute time alone', { status: 'REFUNDED', dispute_at: DISPUTED_AFTER }],
    ['a recorded verdict alone', { status: 'REFUNDED', resolution: 'released' }],
  ])('is true on %s when the provider holds the USDC', (_n, extra) => {
    const o = { ...BASE, flow: 'TOP_UP', settled_at: SETTLED, ...extra } as unknown as Order
    expect(providerDefaulted(o)).toBe(true)
  })

  it('while a settled trade is being judged, follows who holds the USDC as the order reports it', () => {
    const judged = (flow: string, settled_status: string | null) =>
      ({ ...order(flow, 'DISPUTED'), settled_status }) as unknown as Order
    expect(providerDefaulted(judged('TOP_UP', 'REFUNDED'))).toBe(true)
    expect(providerDefaulted(judged('WITHDRAW', 'RELEASED'))).toBe(true)
    expect(providerDefaulted(judged('TOP_UP', 'RELEASED'))).toBe(false)
    expect(providerDefaulted(judged('WITHDRAW', 'REFUNDED'))).toBe(false)
  })

  it('while a settled trade is being judged and the order does not say who holds the USDC, is false', () => {
    expect(providerDefaulted(order('WITHDRAW', 'DISPUTED'))).toBe(false)
    expect(providerDefaulted(order('TOP_UP', 'DISPUTED'))).toBe(false)
  })
})

describe('SlashAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '0',
      remaining: '1000000000',
      slash_deadline: Math.floor(Date.now() / 1000) + 7200,
      liability_established: true,
    } as never)
  })

  it('sends exactly the amount typed, here the full trade value', async () => {
    vi.mocked(apiClient.getSlashTx).mockResolvedValue({
      xdr: 'XDR',
      networkPassphrase: 'NP',
    } as never)
    const submitFn = vi.fn(async () => ({ status: 'SUCCESS' }))
    const onSlashed = vi.fn()

    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={onSlashed} submitFn={submitFn} />
      </TestProviders>,
    )

    await screen.findByText(/already recovered/)
    const input = screen.getByTestId('slash-amount') as HTMLInputElement
    expect(input.value).toBe('')
    fireEvent.change(input, { target: { value: '1000000000' } })

    await screen.findByText(/already recovered/)
    fireEvent.click(screen.getByTestId('slash-submit'))
    await waitFor(() => expect(apiClient.getSlashTx).toHaveBeenCalled())
    expect(vi.mocked(apiClient.getSlashTx).mock.calls[0][2]).toBe('1000000000')
    await waitFor(() => expect(onSlashed).toHaveBeenCalled())
  })

  it('sends a partial amount when the operator lowers it', async () => {
    vi.mocked(apiClient.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'NP' } as never)
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn(async () => ({ status: 'SUCCESS' }))} />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '250000000' } })
    await screen.findByText(/already recovered/)
    fireEvent.click(screen.getByTestId('slash-submit'))
    await waitFor(() => expect(apiClient.getSlashTx).toHaveBeenCalled())
    expect(vi.mocked(apiClient.getSlashTx).mock.calls[0][2]).toBe('250000000')
  })

  it('refuses to submit an empty or zero amount', async () => {
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    const btn = screen.getByTestId('slash-submit') as HTMLButtonElement
    await screen.findByText(/already recovered/)
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '' } })
    expect(btn.disabled).toBe(true)
    await screen.findByText(/already recovered/)
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '0' } })
    expect(btn.disabled).toBe(true)
  })

  it.each(['12.5e9-', '1.5', '00', '-1', ' 1', '1,5'])('keeps %s as typed, marks the field invalid and disables Recover', async (typed) => {
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    const input = screen.getByTestId('slash-amount') as HTMLInputElement
    fireEvent.change(input, { target: { value: typed } })
    expect(input.value).toBe(typed)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('slash-submit').textContent).toBe('Recover')
  })

  it('typing 1.5 key by key never becomes 15', async () => {
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    const input = screen.getByTestId('slash-amount') as HTMLInputElement
    for (const v of ['1', '1.', '1.5']) fireEvent.change(input, { target: { value: v } })
    expect(input.value).toBe('1.5')
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('disables Recover while the recovered figure could not be read, so nothing can be sent without it', async () => {
    vi.mocked(apiClient.getSlashState).mockRejectedValue(new Error('rpc down'))
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByTestId('slash-unreadable')
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '1000' } })
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('accepts 0 and plain digits', async () => {
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    const input = screen.getByTestId('slash-amount') as HTMLInputElement
    fireEvent.change(input, { target: { value: '0' } })
    expect(input.value).toBe('0')
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('slash-submit').textContent).toBe('Recover')
    fireEvent.change(input, { target: { value: '1250' } })
    expect(input.value).toBe('1250')
  })

  it('surfaces the contract refusal to the operator instead of swallowing it', async () => {
    vi.mocked(apiClient.getSlashTx).mockRejectedValue(
      new Error('a verdict is still pending on this trade — resolve the dispute first, then slash'),
    )
    const onSlashed = vi.fn()
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={onSlashed} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '1000000000' } })
    await screen.findByText(/already recovered/)
    fireEvent.click(screen.getByTestId('slash-submit'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('resolve the dispute first')
    expect(onSlashed).not.toHaveBeenCalled()
  })

  it('does not call onSlashed when submission fails', async () => {
    vi.mocked(apiClient.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'NP' } as never)
    const onSlashed = vi.fn()
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction
          order={order('WITHDRAW', 'RELEASED')}
          onSlashed={onSlashed}
          submitFn={vi.fn(async () => { throw new Error('The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.') })}
        />
      </TestProviders>,
    )
    await screen.findByText(/already recovered/)
    fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: '1000000000' } })
    await screen.findByText(/already recovered/)
    fireEvent.click(screen.getByTestId('slash-submit'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.')
    expect(onSlashed).not.toHaveBeenCalled()
  })
})

describe('SlashAction — what has already been recovered', () => {
  beforeEach(() => vi.clearAllMocks())

  it('puts what is left in the field only when the button is pressed, not the full trade value', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '600000000',
      remaining: '400000000',
      slash_deadline: Math.floor(Date.now() / 1000) + 7200,
      liability_established: true,
    } as never)
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByTestId('slash-state')
    await waitFor(() => expect((screen.getByTestId('slash-fill') as HTMLButtonElement).disabled).toBe(false))
    expect((screen.getByTestId('slash-amount') as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByTestId('slash-fill'))
    expect((screen.getByTestId('slash-amount') as HTMLInputElement).value).toBe('400000000')
  })

  it('tells the operator how much was already taken, so a repeat is visible', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '600000000',
      remaining: '400000000',
      slash_deadline: Math.floor(Date.now() / 1000) + 7200,
      liability_established: true,
    } as never)
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('TOP_UP', 'REFUNDED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    const note = await screen.findByTestId('slash-state')
    await waitFor(() => expect(note.textContent).toContain('60.00 of 100.00'))
    expect(note.textContent).toContain('40.00 left')
    expect(note.textContent).toContain('Each recovery is paid on top of the earlier ones, so check the figure above before you type an amount.')
  })

  it('re-reads the running total after a submission so the next click cannot repeat it', async () => {
    vi.mocked(apiClient.getSlashState)
      .mockResolvedValueOnce({ trade_amount: '1000000000', recovered: '0', remaining: '1000000000', slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: true } as never)
      .mockResolvedValueOnce({ trade_amount: '1000000000', recovered: '1000000000', remaining: '0', slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: true } as never)
    vi.mocked(apiClient.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'NP' } as never)

    render(
      <TestProviders kit={fakeKit}>
        <SlashAction
          order={order('WITHDRAW', 'RELEASED')}
          onSlashed={vi.fn()}
          submitFn={vi.fn(async () => ({ status: 'SUCCESS' }))}
        />
      </TestProviders>,
    )
    await waitFor(() => expect((screen.getByTestId('slash-fill') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('slash-fill'))
    expect((screen.getByTestId('slash-amount') as HTMLInputElement).value).toBe('1000000000')
    fireEvent.click(screen.getByTestId('slash-submit'))
    await waitFor(() => expect(screen.getByTestId('slash-state').textContent).toContain('0.00 left'))
    expect((screen.getByTestId('slash-amount') as HTMLInputElement).value).toBe('')
    expect((screen.getByTestId('slash-submit') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('slash-fill') as HTMLButtonElement).disabled).toBe(true)
  })

  it('falls back to the trade value when the running total cannot be read', async () => {
    vi.mocked(apiClient.getSlashState).mockRejectedValue(new Error('rpc down'))
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    const note = await screen.findByTestId('slash-state')
    expect(note.textContent).toContain('Up to 100.00')
    expect((await screen.findByTestId('slash-unreadable')).textContent).toBe(
      'The recovery status of this trade could not be fully read from the chain. Reload this page. Before you press Recover, check how much has already been recovered and how long you have left, even if you have just signed.',
    )
  })

  it.each(['RELEASED', 'REFUNDED', 'DISPUTED'])(
    'a %s order whose chain read came back unknown keeps the panel, says so in full, and does not claim there is no liability',
    async (status) => {
      vi.mocked(apiClient.getSlashState).mockResolvedValue({
        trade_amount: '1000000000',
        recovered: '0',
        remaining: '1000000000',
        slash_deadline: null,
        liability_established: null,
      } as never)
      render(
        <TestProviders kit={fakeKit}>
          <SlashAction order={order('WITHDRAW', status)} onSlashed={vi.fn()} submitFn={vi.fn()} />
        </TestProviders>,
      )
      const note = await screen.findByTestId('slash-unreadable')
      expect(note.textContent).toBe(
        'The recovery status of this trade could not be fully read from the chain. Reload this page. Before you press Recover, check how much has already been recovered and how long you have left, even if you have just signed.',
      )
      expect(screen.getByTestId('slash-submit')).toBeTruthy()
      expect(screen.queryByTestId('slash-window')).toBeNull()
      expect(document.body.textContent).not.toContain('No liability established yet')
    },
  )

  it('says nothing about an unreadable state while the state can be read', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '0',
      remaining: '1000000000',
      slash_deadline: Math.floor(Date.now() / 1000) + 7200,
      liability_established: true,
    } as never)
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await screen.findByTestId('slash-window')
    expect(screen.queryByTestId('slash-unreadable')).toBeNull()
  })

  it('is not shown when the trade is settled and no liability was ever established', async () => {
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '0',
      remaining: '1000000000',
      slash_deadline: null,
      liability_established: false,
    } as never)
    render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', 'RELEASED')} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
    await waitFor(() => expect(apiClient.getSlashState).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByTestId('slash-submit')).toBeNull())
  })
})

describe('the operator can see the clock they are racing', () => {
  beforeEach(() => vi.clearAllMocks())

  function withState(over: Record<string, unknown>, status = 'RELEASED') {
    vi.mocked(apiClient.getSlashState).mockResolvedValue({
      trade_amount: '1000000000',
      recovered: '0',
      remaining: '1000000000',
      slash_deadline: Math.floor(Date.now() / 1000) + 7200,
      liability_established: true,
      ...over,
    } as never)
    return render(
      <TestProviders kit={fakeKit}>
        <SlashAction order={order('WITHDRAW', status)} onSlashed={vi.fn()} submitFn={vi.fn()} />
      </TestProviders>,
    )
  }

  it('shows how long is left and keeps counting down while the page stays open', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
      withState({ slash_deadline: Math.floor(Date.now() / 1000) + 5430 })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(screen.getByTestId('slash-window').textContent).toContain('1h 30m left to sign this.')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      expect(screen.getByTestId('slash-window').textContent).toContain('1h 29m left to sign this.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('raises the alarm when under an hour remains', async () => {
    withState({ slash_deadline: Math.floor(Date.now() / 1000) + 600 })
    const w = await screen.findByTestId('slash-window')
    await waitFor(() => expect(w.getAttribute('role')).toBe('alert'))
    expect(w.className).toContain('danger')
  })

  it('says plainly when the window has already closed', async () => {
    withState({ slash_deadline: Math.floor(Date.now() / 1000) - 5 })
    const w = await screen.findByTestId('slash-window')
    await waitFor(() => expect(w.textContent).toMatch(/no longer reachable/i))
  })

  it('explains why a slash is refused when no verdict exists yet', async () => {
    withState({ liability_established: false }, 'DISPUTED')
    const w = await screen.findByTestId('slash-window')
    await waitFor(() => expect(w.textContent).toMatch(/resolve the dispute/i))
  })
})

describe('formatWindow', () => {
  it('reads as hours and minutes when there is time', () => {
    expect(formatWindow(7200)).toBe('2h 0m')
    expect(formatWindow(5430)).toBe('1h 30m')
  })

  it('drops to minutes and seconds when it gets tight', () => {
    expect(formatWindow(125)).toBe('2m 5s')
  })

  it('counts the last seconds', () => {
    expect(formatWindow(9)).toBe('9s')
  })
})
