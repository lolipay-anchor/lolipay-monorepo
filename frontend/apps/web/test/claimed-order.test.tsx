import * as React from 'react'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({
  getDefaultKit: vi.fn(() => ({})),
}))

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}))

const mockGetOrder = vi.hoisted(() => vi.fn())
const mockGetOrders = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder, getOrders: mockGetOrders }
})

const { stepsFor, activeCountdown } = await import('@/lib/steps')
const { OrderStatus: OrderStatusComponent } = await import('@/components/OrderStatus')
const { IvePaidSheet } = await import('@/components/IvePaidSheet')
const { queryClient } = await import('@/app/providers')
const { ActiveOrderCard } = await import('@/components/ActiveOrderCard')

const NOW = Math.floor(Date.now() / 1000)
const CLAIMED_AT = new Date(Date.now() - 600_000).toISOString()

const CLAIMED: Order = {
  id: 'ord-claim',
  trade_id: 'tr-1',
  user_address: 'GDXXX',
  lp_wallet: 'GDYYY',
  flow: 'TOP_UP',
  rail: 'BANK',
  usdc_amount: '1000000000',
  fiat_amount: '1600000',
  fiat_currency: 'IDR',
  rate_snapshot: '16000',
  platform_fee_bps: 30,
  lp_fee_bps: 120,
  status: 'FUNDED',
  pay_deadline: NOW + 3600,
  confirm_deadline: NOW + 7200,
  refund_opens_at: NOW + 7200,
  dispute_deadline: NOW + 86400,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  created_at: new Date().toISOString(),
  payment_instructions: 'BCA 1234567890 a.n. Merchant',
  payment_institution: 'BCA',
  ref: 'LP-REF-1',
  user_claimed_paid_at: CLAIMED_AT,
}

const when = (ms: number) =>
  new Date(ms).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })

async function show(order: Order) {
  mockGetOrder.mockResolvedValue(order)
  render(
    <TestProviders>
      <OrderStatusComponent id={order.id} />
    </TestProviders>,
  )
  await waitFor(() => expect(screen.getByTestId('ive-paid-slot')).toBeTruthy())
  return screen.getByTestId('ive-paid-slot')
}

describe('row 917: claimed TOP_UP on the web', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
  })

  it('before refund_opens_at: the claimed card wins over payment_instructions', async () => {
    const slot = await show(CLAIMED)
    const card = within(slot).getByTestId('claimed-card')
    expect(card.textContent).toContain('Transfer reported')
    expect(card.textContent).toContain('You told us you sent the rupiah.')
    expect(card.textContent).toContain(`You told us at ${when(Date.parse(CLAIMED_AT))} that you sent Rp 1.600.000.`)
    expect(card.textContent).toContain('Do not send it again.')
    expect(card.textContent).toContain(`If it is not confirmed by ${when((CLAIMED.refund_opens_at + 1) * 1000)}`)
    expect(card.textContent).toContain('send nothing now')
    expect(slot.textContent).not.toContain('Transfer to')
    expect(slot.textContent).not.toContain('Send exactly')
    expect(slot.textContent).not.toContain('BCA 1234567890')
    expect(slot.textContent).not.toContain('Send the rupiah from an account in your own name')
  })

  it('past pay_deadline but before refund_opens_at: still the claimed card, not the given account', async () => {
    const slot = await show({ ...CLAIMED, pay_deadline: NOW - 60, refund_opens_at: NOW + 3600 })
    expect(within(slot).getByTestId('claimed-card').textContent).toContain('If it is not confirmed by')
    expect(slot.textContent).not.toContain('The account you were given:')
    expect(slot.textContent).not.toContain('Payment window closed')
    expect(within(slot).queryByRole('button', { name: "I've paid" })).toBeNull()
  })

  it('after refund_opens_at: the second variant', async () => {
    const refundAt = NOW - 30
    const slot = await show({ ...CLAIMED, pay_deadline: NOW - 600, refund_opens_at: refundAt })
    const text = within(slot).getByTestId('claimed-card').textContent ?? ''
    expect(text).toContain(`The time for the provider to confirm it ran out at ${when((refundAt + 1) * 1000)}`)
    expect(text).toContain('Do not send any more money for this order.')
    expect(text).toContain('open a dispute from this page')
    expect(text).not.toContain('If it is not confirmed by')
    expect(slot.textContent).not.toContain('The account you were given:')
  })

  it("keeps I've paid before pay_deadline and drops the amber box", async () => {
    const slot = await show(CLAIMED)
    expect(slot.textContent).not.toContain('Send the rupiah from an account in your own name')
    expect(within(slot).getByRole('button', { name: "I've paid" })).toBeTruthy()
  })

  it('claimed countdown and step labels', async () => {
    const slot = await show(CLAIMED)
    expect(screen.getByText('"I\'ve paid" closes in')).toBeTruthy()
    expect(screen.queryByText('Pay within')).toBeNull()
    expect(screen.queryByText('Pay the merchant')).toBeNull()
    const stepper = screen.getAllByText('Transfer reported').filter((el) => !slot.contains(el))
    expect(stepper).toHaveLength(1)
    expect(within(slot).getAllByText('Transfer reported')).toHaveLength(1)
  })

  it('an order without the key renders exactly as before', async () => {
    const plain = { ...CLAIMED }
    delete plain.user_claimed_paid_at
    const slot = await show(plain)
    expect(within(slot).queryByTestId('claimed-card')).toBeNull()
    expect(slot.textContent).toContain('Transfer to')
    expect(slot.textContent).toContain('Send exactly')
    expect(slot.textContent).toContain('Send the rupiah from an account in your own name')
    expect(screen.getByText('Pay within')).toBeTruthy()
    expect(screen.getByText('Pay the merchant')).toBeTruthy()
    expect(screen.queryByText('Transfer reported')).toBeNull()
  })

  it('a null key is unclaimed', async () => {
    const slot = await show({ ...CLAIMED, user_claimed_paid_at: null })
    expect(within(slot).queryByTestId('claimed-card')).toBeNull()
    expect(screen.getByText('Pay within')).toBeTruthy()
  })

  it('countdown label only changes on a claimed FUNDED top-up before pay_deadline', () => {
    const base = { ...CLAIMED }
    expect(activeCountdown(base)).toMatchObject({ label: '"I\'ve paid" closes in' })
    expect(activeCountdown({ ...base, user_claimed_paid_at: null })).toMatchObject({ label: 'Pay within' })
    expect(activeCountdown({ ...base, pay_deadline: NOW - 5 })).toMatchObject({ label: 'Can still be confirmed for' })
    expect(activeCountdown({ ...base, flow: 'WITHDRAW' })).toMatchObject({ label: 'Merchant pays within' })
  })

  it('stepsFor: states identical claimed vs unclaimed, only [2].label differs', () => {
    const a = stepsFor('FUNDED', 'TOP_UP')
    const b = stepsFor('FUNDED', 'TOP_UP', true)
    expect(a[2].label).toBe('Pay the merchant')
    expect(b.map((s) => s.state)).toEqual(a.map((s) => s.state))
    expect(b.map((s) => s.label)).toEqual([a[0].label, a[1].label, 'Transfer reported', a[3].label])
    expect(stepsFor('FIAT_PAID', 'TOP_UP', true)).toEqual(stepsFor('FIAT_PAID', 'TOP_UP'))
    expect(stepsFor('REFUNDED', 'TOP_UP', true)).toEqual(stepsFor('REFUNDED', 'TOP_UP'))
    expect(stepsFor('FUNDED', 'WITHDRAW', true)).toEqual(stepsFor('FUNDED', 'WITHDRAW'))
  })
})

describe('row 917: the claimed IvePaidSheet', () => {
  const sheet = (o: Partial<Order>) => (
    <TestProviders>
      <IvePaidSheet
        order={{ id: 'ord-claim', fiat_amount: '1600000', payment_instructions: 'BCA 1234567890', ...o }}
        open
        onClose={vi.fn()}
        onConfirmed={vi.fn()}
      />
    </TestProviders>
  )

  it('claimed: title, box, checkbox, buttons, no To row, aria label', () => {
    render(sheet({ user_claimed_paid_at: CLAIMED_AT }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Record your transfer on Stellar?')
    expect(screen.getByRole('heading', { name: 'Record your transfer on Stellar?' })).toBeTruthy()
    const text = dialog.textContent ?? ''
    expect(text).toContain(`You already told us at ${when(Date.parse(CLAIMED_AT))} that you sent Rp 1.600.000.`)
    expect(text).toContain('Signing here also records it on the Stellar network.')
    expect(text).toContain('Only sign if the money has actually left your account.')
    expect(text).toContain('If the provider does not find it, they can open a dispute.')
    expect(text).not.toContain('freeze your reputation')
    expect(text).not.toContain('Did you already pay?')
    expect(text).not.toContain('BCA 1234567890')
    expect(screen.queryByText('To')).toBeNull()
    expect(screen.getByText('I sent exactly Rp 1.600.000 for this order.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Yes, record it — sign' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Not now — go back' })).toBeTruthy()
    const box = screen.getByRole('checkbox') as HTMLInputElement
    expect(box.checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Yes, record it — sign' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(box)
    expect((screen.getByRole('button', { name: 'Yes, record it — sign' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('unclaimed: unchanged', () => {
    render(sheet({}))
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Did you already pay?')
    expect(screen.getByText('To')).toBeTruthy()
    expect(screen.getByText('I confirm I transferred exactly Rp 1.600.000 to the account above.')).toBeTruthy()
    expect(screen.getByRole('button', { name: "Yes, I've paid — sign" })).toBeTruthy()
  })

  it('opened from a claimed order page', async () => {
    const slot = await showFromPage()
    fireEvent.click(within(slot).getByRole('button', { name: "I've paid" }))
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Record your transfer on Stellar?')
  })
})

async function showFromPage() {
  queryClient.clear()
  mockGetOrder.mockResolvedValue(CLAIMED)
  render(
    <TestProviders>
      <OrderStatusComponent id={CLAIMED.id} />
    </TestProviders>,
  )
  await waitFor(() => expect(screen.getByTestId('ive-paid-slot')).toBeTruthy())
  return screen.getByTestId('ive-paid-slot')
}

describe('row 917: the home card is unchanged by a claim', () => {
  async function card(order: Order) {
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    sessionStorage.setItem('lp_addr', 'GDCPLKM7CKTQSH7VM4BV3XXTYJB9SC6X')
    queryClient.clear()
    mockGetOrders.mockResolvedValue([order])
    const { container, unmount } = render(
      <TestProviders>
        <ActiveOrderCard />
      </TestProviders>,
    )
    await waitFor(() => expect(container.querySelector('[href]')).not.toBeNull())
    const html = container.innerHTML
    unmount()
    return html
  }

  it('same markup claimed and unclaimed', async () => {
    const a = await card({ ...CLAIMED, user_claimed_paid_at: null })
    const b = await card(CLAIMED)
    expect(b).toBe(a)
    expect(b).not.toContain('Transfer reported')
  })
})
