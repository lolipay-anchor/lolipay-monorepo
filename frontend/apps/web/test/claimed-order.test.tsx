import * as React from 'react'
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react'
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
const mockGetMarkPaidTx = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder, getOrders: mockGetOrders, getMarkPaidTx: mockGetMarkPaidTx }
})

const { stepsFor, activeCountdown } = await import('@/lib/steps')
const { OrderStatus: OrderStatusComponent } = await import('@/components/OrderStatus')
const { IvePaidSheet } = await import('@/components/IvePaidSheet')
const { queryClient } = await import('@/app/providers')
const { ActiveOrderCard } = await import('@/components/ActiveOrderCard')

const NOW = Math.floor(Date.now() / 1000)
const at59 = (t: number) => Math.floor(t / 60) * 60 + 59
const REFUND_AT = at59(NOW + 7200)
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
  refund_opens_at: REFUND_AT,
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

const paragraphs = (el: HTMLElement) => Array.from(el.querySelectorAll('p')).map((p) => p.textContent)
const claimedLine = `You told us at ${when(Date.parse(CLAIMED_AT))} that you sent Rp 1.600.000.`
const EARLY_BEFORE = 'If you have not sent any rupiah yet, this order closes without moving anything of yours as long as you send none now and do not press "I\'ve paid".'
const EARLY_AFTER = 'The time to send the rupiah has passed, so do not start a transfer now. If you have not sent any, this order closes without moving anything of yours.'
const SHEET_BOX = `You already told us at ${when(Date.parse(CLAIMED_AT))} that you sent Rp 1.600.000. Signing here also records it on the Stellar network. After that, the escrow is no longer returned to the provider when the time for the provider to confirm runs out: it moves only when the provider releases the USDC to you, or when a dispute decides where it goes. Only sign if the money has actually left your account. If the provider does not find it, they can open a dispute.`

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

  it('before refund_opens_at, before pay_deadline: the claimed card wins over payment_instructions, every paragraph in full', async () => {
    const slot = await show(CLAIMED)
    const card = within(slot).getByTestId('claimed-card')
    expect(paragraphs(card)).toEqual([
      'Transfer reported',
      'You told us you sent the rupiah.',
      `${claimedLine} That is recorded on this order, and we have asked the provider to check their own account. Do not send it again. Keep your transfer receipt.`,
      `If it is not confirmed by ${when(REFUND_AT * 1000)}, the escrow can be returned to the provider and this order closes without sending you USDC.`,
      EARLY_BEFORE,
    ])
    expect(when(REFUND_AT * 1000)).not.toBe(when((REFUND_AT + 1) * 1000))
    expect(slot.textContent).not.toContain('Transfer to')
    expect(slot.textContent).not.toContain('Send exactly')
    expect(slot.textContent).not.toContain('BCA 1234567890')
    expect(slot.textContent).not.toContain('Send the rupiah from an account in your own name')
  })

  it('past pay_deadline but before refund_opens_at: the claimed card without the button sentence, not the given account', async () => {
    const slot = await show({ ...CLAIMED, pay_deadline: NOW - 60, refund_opens_at: at59(NOW + 3600) })
    const ps = paragraphs(within(slot).getByTestId('claimed-card'))
    expect(ps).toHaveLength(5)
    expect(ps[4]).toBe(EARLY_AFTER)
    expect(slot.textContent).not.toContain('The account you were given:')
    expect(slot.textContent).not.toContain('Payment window closed')
    expect(within(slot).queryByRole('button', { name: "I've paid" })).toBeNull()
  })

  it('after refund_opens_at: the second variant, every paragraph in full', async () => {
    const refundAt = at59(NOW - 90)
    const slot = await show({ ...CLAIMED, pay_deadline: NOW - 600, refund_opens_at: refundAt })
    expect(paragraphs(within(slot).getByTestId('claimed-card'))).toEqual([
      'Transfer reported',
      'You told us you sent the rupiah.',
      `${claimedLine} The time for the provider to confirm it ran out at ${when(refundAt * 1000)}, and from then the escrow can be returned to the provider. Do not send any more money for this order. Keep your transfer receipt. If the escrow is returned to the provider and you did pay, open a dispute from this page.`,
    ])
    expect(slot.textContent).not.toContain('The account you were given:')
  })

  it('a claimed order with an account and a failed refetch still shows refresh-failed', async () => {
    mockGetOrder.mockResolvedValueOnce(CLAIMED).mockRejectedValue(new Error('offline'))
    queryClient.clear()
    render(
      <TestProviders>
        <OrderStatusComponent id={CLAIMED.id} />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('ive-paid-slot')).toBeTruthy())
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('refresh-failed')).toBeTruthy())
    expect(screen.queryByTestId('stale-do-not-send')).toBeNull()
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

  it('an order without the key shows the unclaimed card, amber box and labels', async () => {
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

  it('claimed: title, aria label, box in full, checkbox, buttons, no To row, starts unticked', () => {
    render(sheet({ user_claimed_paid_at: CLAIMED_AT }))
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('Record your transfer on Stellar?')
    expect(screen.getByRole('heading', { name: 'Record your transfer on Stellar?' })).toBeTruthy()
    expect(paragraphs(dialog)).toEqual([SHEET_BOX])
    expect(dialog.textContent).not.toContain('freeze your reputation')
    expect(dialog.textContent).not.toContain('Did you already pay?')
    expect(dialog.textContent).not.toContain('BCA 1234567890')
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

  it('a claim that lands while the sheet is open unticks the checkbox and disables sign', () => {
    const { rerender } = render(sheet({}))
    fireEvent.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    rerender(sheet({ user_claimed_paid_at: CLAIMED_AT }))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Yes, record it — sign' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('on the order page: a claim arriving through a refetch unticks an open sheet and disables sign', async () => {
    const plain = { ...CLAIMED }
    delete plain.user_claimed_paid_at
    const slot = await show(plain)
    fireEvent.click(within(slot).getByRole('button', { name: "I've paid" }))
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Did you already pay?')
    fireEvent.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    mockGetOrder.mockResolvedValue(CLAIMED)
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Record your transfer on Stellar?'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Yes, record it — sign' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('reopening after cancel starts unticked', () => {
    const onClose = vi.fn()
    const el = (open: boolean) => (
      <TestProviders>
        <IvePaidSheet
          order={{ id: 'ord-claim', fiat_amount: '1600000', payment_instructions: 'BCA 1234567890', user_claimed_paid_at: CLAIMED_AT }}
          open={open}
          onClose={onClose}
          onConfirmed={vi.fn()}
        />
      </TestProviders>
    )
    const { rerender } = render(el(true))
    fireEvent.click(screen.getByRole('checkbox'))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    rerender(el(false))
    rerender(el(true))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('button', { name: 'Yes, record it — sign' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('unclaimed sheet: title, To row, checkbox sentence and button label', () => {
    render(sheet({}))
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Did you already pay?')
    expect(screen.getByText('To')).toBeTruthy()
    expect(screen.getByText('I confirm I transferred exactly Rp 1.600.000 to the account above.')).toBeTruthy()
    expect(screen.getByRole('button', { name: "Yes, I've paid — sign" })).toBeTruthy()
  })

  it('a claim landing mid-signature on the page keeps the spinner, the sign button and go back disabled, and sends once', async () => {
    queryClient.clear()
    const plain = { ...CLAIMED }
    delete plain.user_claimed_paid_at
    mockGetMarkPaidTx.mockReset()
    mockGetMarkPaidTx.mockReturnValue(new Promise(() => {}))
    const slot = await show(plain)
    fireEvent.click(within(slot).getByRole('button', { name: "I've paid" }))
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: "Yes, I've paid — sign" }))
    expect(await screen.findByLabelText('loading')).toBeTruthy()
    mockGetOrder.mockResolvedValue(CLAIMED)
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Record your transfer on Stellar?'))
    const dialog = screen.getByRole('dialog')
    const [sign, back] = Array.from(dialog.querySelectorAll('button')) as HTMLButtonElement[]
    expect(screen.getByLabelText('loading')).toBeTruthy()
    expect(sign.disabled).toBe(true)
    expect(back.textContent).toBe('Not now — go back')
    expect(back.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(sign)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.getByLabelText('loading')).toBeTruthy()
    expect(back.disabled).toBe(true)
    expect(mockGetMarkPaidTx).toHaveBeenCalledTimes(1)
  })

  it('the claimed page and its open sheet carry no account, institution or reference anywhere in the markup; the unclaimed page does', async () => {
    queryClient.clear()
    const markers = ['ACCTZZ', '987654321', 'ZEDHOLDER', 'INSTQQ', 'REFQQ77']
    const fixture = { payment_instructions: 'ACCTZZ987654321 a.n. ZEDHOLDER', payment_institution: 'INSTQQ', ref: 'REFQQ77' }
    const present = () => markers.filter((m) => document.body.innerHTML.includes(m))
    const plain = { ...CLAIMED, ...fixture }
    delete plain.user_claimed_paid_at
    const unclaimedSlot = await show(plain)
    await waitFor(() => expect(present()).toEqual(markers))
    cleanup()
    queryClient.clear()
    const slot = await show({ ...CLAIMED, ...fixture })
    await waitFor(() => expect(within(slot).getByTestId('claimed-card')).toBeTruthy())
    expect(present()).toEqual([])
    fireEvent.click(within(slot).getByRole('button', { name: "I've paid" }))
    fireEvent.click(screen.getByRole('checkbox'))
    expect(present()).toEqual([])
    void unclaimedSlot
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
