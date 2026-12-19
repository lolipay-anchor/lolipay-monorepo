import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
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
  return { ...actual, getMarkPaidTx: vi.fn(), uploadProof: vi.fn() }
})

const { AssignmentCard } = await import('@/app/assignments/page')
const apiClient = await import('@lolipay/api-client')

const nowSecs = () => Math.floor(Date.now() / 1000)
const FIAT = formatIDR(1500000)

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

const windowEnd = (o: Order) => new Date(o.refund_opens_at * 1000).toLocaleString()

const BEFORE = (end: string) =>
  `The seller's bank account is not shown to you, so do not send rupiah for this order. If you already sent it, add your receipt and mark the order as paid below before ${end}. If it is not marked as paid by then, the USDC can go back to the seller.`
const AFTER = (end: string) =>
  `The time to mark this order as paid ended at ${end}, and the USDC can go back to the seller. Do not send rupiah for it. If you already sent it, keep your receipt. When this card shows REFUNDED, open a dispute on it. You have only a short time for that.`
const CHECKBOX = `I confirm I already sent ${FIAT} to the seller's bank account.`

describe('AssignmentCard: a FUNDED withdrawal that carries no account', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
  })

  it.each([
    ['the provider was refused', { payment_instructions_withheld: 'provider_refused' as const }],
    ['the provider is suspended and the server sends no marker', {}],
  ])('before the window ends, %s: says do not pay, and keeps receipt and mark-paid', (_n, extra) => {
    const o = order(extra)
    render(card(o))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.getByText(BEFORE(windowEnd(o)))).toBeTruthy()
    expect(screen.getByText(CHECKBOX)).toBeTruthy()
    expect(screen.getByTestId('proof-upload-input')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark fiat paid — sign' })).toBeTruthy()
    expect(screen.getByText(/Only mark as paid AFTER/)).toBeTruthy()
  })

  it.each([
    ['refused', { payment_instructions_withheld: 'provider_refused' as const }],
    ['no marker', {}],
  ])('%s: never shows "pay this account" or "the account above"', (_n, extra) => {
    render(card(order(extra)))
    expect(screen.queryByText(new RegExp(`Pay ${FIAT.replace(/[.$]/g, '\\$&')} to`))).toBeNull()
    expect(screen.queryByText(/account above/)).toBeNull()
    expect(screen.queryByText('—')).toBeNull()
  })

  it.each([
    ['refused', { payment_instructions_withheld: 'provider_refused' as const }],
    ['no marker', {}],
  ])('after the window ends, %s: only the closing text, no checkbox, no receipt, no mark-paid', (_n, extra) => {
    const o = order({ refund_opens_at: nowSecs() - 10, ...extra })
    render(card(o))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.getByText(AFTER(windowEnd(o)))).toBeTruthy()
    expect(screen.queryByText(BEFORE(windowEnd(o)))).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByTestId('proof-upload-input')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Mark fiat paid — sign' })).toBeNull()
    expect(screen.queryByText(/account above/)).toBeNull()
  })

  it('before the window ends it still marks the order as paid once the checkbox is ticked', async () => {
    vi.mocked(apiClient.getMarkPaidTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'np' })
    const o = order({ payment_instructions_withheld: 'provider_refused' })
    render(card(o))
    const btn = screen.getByRole('button', { name: 'Mark fiat paid — sign' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    expect(btn.disabled).toBe(false)
    fireEvent.click(btn)
    await waitFor(() => expect(apiClient.getMarkPaidTx).toHaveBeenCalledWith(expect.anything(), o.id))
  })

  it('with an account the card is the ordinary one and says nothing of this', () => {
    render(card(order({ payment_instructions: 'BCA 999 a/n Seller' })))
    expect(screen.queryByText('Do not pay this order')).toBeNull()
    expect(screen.getByText('BCA 999 a/n Seller')).toBeTruthy()
    expect(screen.getByText(`I confirm I sent ${FIAT} to the account above.`)).toBeTruthy()
  })

  it('an account that disappeared because the seller lost verification gets the same do-not-pay card', () => {
    render(card(order({ payment_instructions_withheld: 'kyc_required' })))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.getByText(BEFORE(windowEnd(order({ payment_instructions_withheld: 'kyc_required' }))))).toBeTruthy()
    expect(screen.queryByText(/Withheld until the customer finishes identity verification/)).toBeNull()
  })

  it('a top-up is never given this card', () => {
    render(card(order({ flow: 'TOP_UP' })))
    expect(screen.queryByText('Do not pay this order')).toBeNull()
  })

  it('a tick given for "the account above" does not carry over when the account disappears', () => {
    const o = order({ payment_instructions: 'BCA 999 a/n Seller' })
    const view = render(card(o))
    fireEvent.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    view.rerender(card({ ...o, payment_instructions: undefined }))
    expect(screen.getByText(CHECKBOX)).toBeTruthy()
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Mark fiat paid — sign' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
