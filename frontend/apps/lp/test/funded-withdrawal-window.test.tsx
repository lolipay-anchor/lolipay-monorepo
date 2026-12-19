import * as React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { formatIDR } from '@/lib/money'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/assignments'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getAssignments: vi.fn(), getLpMe: vi.fn(), getMarkPaidTx: vi.fn() }
})

const { AssignmentCard } = await import('@/app/assignments/page')
const AssignmentsPage = (await import('@/app/assignments/page')).default
const apiClient = await import('@lolipay/api-client')

const nowSecs = () => Math.floor(Date.now() / 1000)
const FIAT = formatIDR(1500000)
const ACCOUNT = 'BCA 999 a/n Seller'

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'order-w',
    trade_id: 'trade-w',
    user_address: 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6XTEST',
    lp_wallet: 'GBCTQ3PJVHQR7XKHSMXJHCWXBZBKLJZTEST',
    flow: 'WITHDRAW',
    rail: 'BANK',
    usdc_amount: '1000000000',
    fiat_amount: '1500000',
    fiat_currency: 'IDR',
    rate_snapshot: '15000',
    platform_fee_bps: 50,
    lp_fee_bps: 50,
    status: 'FUNDED',
    pay_deadline: 0,
    confirm_deadline: 0,
    refund_opens_at: nowSecs() + 3600,
    dispute_deadline: 0,
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    payment_instructions: ACCOUNT,
    ...overrides,
  }
}

function card(o: Order) {
  return (
    <TestProviders kit={fakeKit}>
      <AssignmentCard assignment={{ order: o }} onRefetch={vi.fn()} submitFn={vi.fn()} />
    </TestProviders>
  )
}

const end = (o: Order) => new Date(o.refund_opens_at * 1000).toLocaleString()
const AFTER = (e: string) =>
  `The time to mark this order as paid ended at ${e}, and the USDC can go back to the seller. Do not send rupiah for it. If you already sent it, keep your receipt. When this card shows REFUNDED, open a dispute on it. You have only a short time for that.`
const LINE = (e: string, h: string) =>
  `Send the rupiah only if you can also mark this order as paid before ${e}. After that it can no longer be marked as paid, even if you already sent the rupiah, and the USDC can go back to the seller. This account is shown until ${h}.`
const ABOVE = `I confirm I sent ${FIAT} to the account above.`
const WITHHELD_BOX = `I confirm I already sent ${FIAT} to the seller's bank account.`

describe('a FUNDED withdrawal and the end of its window', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.mocked(apiClient.getLpMe).mockResolvedValue(null)
  })
  afterEach(() => vi.useRealTimers())

  it('after the window it never shows "Pay … to", the account, the tick or mark-paid, whoever the provider is', () => {
    const o = order({ refund_opens_at: nowSecs() - 10 })
    render(card(o))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.getByText(AFTER(end(o)))).toBeTruthy()
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(screen.queryByText(/^Pay .* to$/)).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark fiat paid — sign' })).toBeNull()
    expect(screen.queryByTestId('proof-upload-input')).toBeNull()
  })

  it('before the window it shows the account and one line with the deadline under it', () => {
    const o = order()
    render(card(o))
    expect(screen.getByText(ACCOUNT)).toBeTruthy()
    expect(screen.getByText(LINE(end(o), new Date((o.refund_opens_at - 600) * 1000).toLocaleString()))).toBeTruthy()
    expect(screen.queryByText('Do not pay this order')).toBeNull()
  })

  it('an account that went away because the seller lost verification keeps receipt, tick and mark-paid until the window ends', () => {
    const open = order({ payment_instructions: undefined, payment_instructions_withheld: 'kyc_required' })
    const view = render(card(open))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.getByText(WITHHELD_BOX)).toBeTruthy()
    expect(screen.getByTestId('proof-upload-input')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark fiat paid — sign' })).toBeTruthy()
    const closed = order({ payment_instructions: undefined, payment_instructions_withheld: 'kyc_required', refund_opens_at: nowSecs() - 10 })
    view.rerender(card(closed))
    expect(screen.getByText(AFTER(end(closed)))).toBeTruthy()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark fiat paid — sign' })).toBeNull()
  })

  it('an account that is ticked and then replaced by kyc_required clears the tick, and a new tick makes mark-paid work', async () => {
    vi.mocked(apiClient.getMarkPaidTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'np' })
    const o = order()
    const view = render(card(o))
    fireEvent.click(screen.getByRole('checkbox'))
    view.rerender(card({ ...o, payment_instructions: undefined, payment_instructions_withheld: 'kyc_required' }))
    const box = screen.getByRole('checkbox') as HTMLInputElement
    const btn = screen.getByRole('button', { name: 'Mark fiat paid — sign' }) as HTMLButtonElement
    expect(box.checked).toBe(false)
    expect(btn.disabled).toBe(true)
    fireEvent.click(box)
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(apiClient.getMarkPaidTx).toHaveBeenCalledWith(expect.anything(), o.id))
  })
})

describe('the confirmation tick belongs to the sentence it was given for', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
  })

  const box = () => screen.getByRole('checkbox') as HTMLInputElement

  it('survives a refresh that hands the card a new object with the same account', () => {
    const o = order()
    const view = render(card(o))
    fireEvent.click(box())
    view.rerender(card({ ...o }))
    expect(box().checked).toBe(true)
  })

  it('is cleared when the account disappears, and stays cleared when the account comes back', () => {
    const o = order()
    const view = render(card(o))
    fireEvent.click(box())
    view.rerender(card({ ...o, payment_instructions: undefined }))
    expect(screen.getByText(WITHHELD_BOX)).toBeTruthy()
    expect(box().checked).toBe(false)
    view.rerender(card(o))
    expect(screen.getByText(ABOVE)).toBeTruthy()
    expect(box().checked).toBe(false)
  })

  it('a tick given while no account was shown does not carry over when the account appears', () => {
    const o = order({ payment_instructions: undefined })
    const view = render(card(o))
    fireEvent.click(box())
    expect(box().checked).toBe(true)
    view.rerender(card({ ...o, payment_instructions: ACCOUNT }))
    expect(box().checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Mark fiat paid — sign' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('when the window ends under the provider', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
  })
  afterEach(() => vi.useRealTimers())

  it('moves focus to the card heading when the focused control disappears', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_800_000_000_000))
    const o = order({ refund_opens_at: 1_800_000_000 + 5 })
    const view = render(card(o))
    const checkbox = screen.getByRole('checkbox')
    checkbox.focus()
    expect(document.activeElement).toBe(checkbox)
    vi.setSystemTime(new Date(1_800_000_000_000 + 10_000))
    view.rerender(card({ ...o }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('closed-heading'))
  })

  it('does not pull focus to the card when nothing in it was focused', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_800_000_000_000))
    const o = order({ refund_opens_at: 1_800_000_000 + 5 })
    const view = render(card(o))
    expect(document.activeElement).toBe(document.body)
    vi.setSystemTime(new Date(1_800_000_000_000 + 10_000))
    view.rerender(card({ ...o }))
    expect(screen.getByTestId('closed-heading')).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves focus alone when it was somewhere else', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(1_800_000_000_000))
    const o = order({ refund_opens_at: 1_800_000_000 + 5 })
    const view = render(card(o))
    const other = document.createElement('input')
    document.body.appendChild(other)
    other.focus()
    vi.setSystemTime(new Date(1_800_000_000_000 + 10_000))
    view.rerender(card({ ...o }))
    expect(document.activeElement).toBe(other)
    other.remove()
  })

  it('gives Open dispute a 44 px target', () => {
    const o = order({ status: 'FIAT_PAID' })
    render(card(o))
    expect(screen.getByTestId('lp-open-dispute').className).toContain('min-h-[44px]')
  })
})

describe('the Assign page announces once', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    vi.mocked(apiClient.getLpMe).mockResolvedValue(null)
  })

  const region = () => screen.getByTestId('page-announce')

  it('has one polite region that says "Do not pay this order" when a card shows it', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([
      { order: order({ id: 'a', payment_instructions: undefined }) },
      { order: order({ id: 'b', payment_instructions: undefined }) },
    ])
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )
    await screen.findAllByText('Do not pay this order')
    expect(region().getAttribute('aria-live')).toBe('polite')
    expect(region().textContent).toBe('Do not pay this order')
    expect(screen.getAllByTestId('page-announce').length).toBe(1)
  })

  it('is empty when no card says it', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order() }])
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )
    await screen.findByText(ACCOUNT)
    expect(region().textContent).toBe('')
  })

  it('keeps one alert on the page, not one per stale card', async () => {
    vi.mocked(apiClient.getAssignments).mockResolvedValueOnce([
      { order: order({ id: 'a' }) },
      { order: order({ id: 'b' }) },
      { order: order({ id: 'c' }) },
    ])
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )
    await screen.findAllByText(ACCOUNT)
    vi.mocked(apiClient.getAssignments).mockRejectedValue(new Error('down'))
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['assignments'] })
    })
    await screen.findAllByTestId('stale-order-warning')
    expect(screen.getAllByTestId('stale-order-warning').length).toBe(3)
    expect(screen.getAllByRole('alert').length).toBe(1)
    expect(region().textContent).toBe('Do not send the rupiah yet.')
  })
})
