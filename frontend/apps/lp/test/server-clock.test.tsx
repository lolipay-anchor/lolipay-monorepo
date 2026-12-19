import * as React from 'react'
import { render, screen, fireEvent, renderHook, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { clock, clockOffsetMs, noteServerTime, resetClock } from '@/lib/clock'
import { clockSentence } from '@/lib/order-notice'
import { formatIDR } from '@/lib/money'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/assignments'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
}))
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getAssignments: vi.fn(), getLpMe: vi.fn(), getMarkPaidTx: vi.fn(), uploadProof: vi.fn() }
})

const { AssignmentCard } = await import('@/app/assignments/page')
const AssignmentsPage = (await import('@/app/assignments/page')).default
const { default: DashboardPage } = await import('@/app/page')
const { StoodDownOrders } = await import('@/components/StoodDownOrders')
const apiClient = await import('@lolipay/api-client')
const { useListStale } = await import('@/hooks/useListStale')

const nowSecs = () => Math.floor(Date.now() / 1000)
const FIAT = formatIDR(1500000)
const ACCOUNT = 'BCA 999 a/n Seller'
const MARK = { name: 'Mark fiat paid — sign' }

const serverIs = (deltaMs: number, latencyMs = 0) => {
  const sent = Date.now()
  noteServerTime(new Date(sent + deltaMs + latencyMs / 2).toUTCString(), sent, sent + latencyMs)
}

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'order-c',
    trade_id: 'trade-c',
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

const card = (o: Order, stale = false) => (
  <TestProviders kit={fakeKit}>
    <AssignmentCard assignment={{ order: o }} stale={stale} onRefetch={vi.fn()} submitFn={vi.fn()} />
  </TestProviders>
)

const SENT_LINE = 'Already sent the rupiah for this order? Do not send it again. Mark the order as paid below.'
const CLOCK = (n: number, word: string, m: string, what = 'mark this order as paid') =>
  `The clock on this device is about ${n} min ${word}. Do not go by it: you have ${m} left to ${what}.`

beforeEach(() => {
  resetClock()
  queryClient.clear()
  vi.clearAllMocks()
  vi.mocked(apiClient.getLpMe).mockResolvedValue(null)
})
afterEach(() => resetClock())

describe('the server time is measured once per read and used only when it differs by a minute or more', () => {
  it('a device 10 minutes fast gets a negative offset', () => {
    serverIs(-600_000)
    expect(Math.abs(clockOffsetMs() + 600_000)).toBeLessThan(1500)
  })
  it('a device 10 minutes slow gets a positive offset', () => {
    serverIs(600_000)
    expect(Math.abs(clockOffsetMs() - 600_000)).toBeLessThan(1500)
  })
  it.each([30_000, -30_000, 59_000, -59_000])('a difference of %i ms is applied as measured; only the sentence waits for a minute', (d) => {
    serverIs(d)
    expect(Math.abs(clockOffsetMs() - d)).toBeLessThan(1500)
  })
  it('a slow answer stamped inside its round trip leaves a correct phone at exactly 0', () => {
    serverIs(0, 4000)
    expect(clockOffsetMs()).toBe(0)
  })
  it.each([null, '', 'not a date'])('a Date header of %j changes nothing', (h) => {
    serverIs(-600_000)
    const before = clockOffsetMs()
    const sent = Date.now()
    noteServerTime(h, sent, sent)
    expect(clockOffsetMs()).toBe(before)
  })
  it('a correct phone stays at exactly 0 through answers stamped anywhere inside their round trip', () => {
    const t = Date.now()
    ;[0, 0.1, 0.5, 0.99, 1].forEach((f, i) => {
      const sent = t + i * 7000
      const trip = 3000
      noteServerTime(new Date(sent + f * trip).toUTCString(), sent, sent + trip)
      expect(clockOffsetMs()).toBe(0)
    })
  })
  it('a first answer with a long trip is off by at most the trip plus a second, and the next quick answer corrects it', () => {
    const t = Date.now()
    noteServerTime(new Date(t - 600_000 + 3000).toUTCString(), t, t + 6000)
    expect(clockOffsetMs()).toBeLessThanOrEqual(-600_000 + 6000 + 1000)
    expect(clockOffsetMs()).toBeGreaterThanOrEqual(-600_000 - 1000)
    const u = t + 20_000
    noteServerTime(new Date(u - 600_000 + 100).toUTCString(), u, u + 200)
    expect(Math.abs(clockOffsetMs() + 600_000)).toBeLessThan(1500)
  })
  it('clock() is the device time plus the offset', () => {
    serverIs(600_000)
    expect(Math.abs(clock() - (Date.now() + 600_000))).toBeLessThan(1500)
  })
})

describe('row 809: a provider who may already have paid is told so while the account is shown', () => {
  it('shows the sentence on the first load, under the account', () => {
    render(card(order()))
    expect(screen.getByText(SENT_LINE)).toBeTruthy()
  })
  it('does not show it when the account is not shown', () => {
    render(card(order({ payment_instructions: undefined, payment_instructions_withheld: 'kyc_required' })))
    expect(screen.queryByText(SENT_LINE)).toBeNull()
  })
  it('does not show it after the window ended', () => {
    render(card(order({ refund_opens_at: nowSecs() - 10 })))
    expect(screen.queryByText(SENT_LINE)).toBeNull()
  })
})

describe('row 807: the card counts with the server time and says when the device clock is off', () => {
  it('a device 10 minutes fast: the window the device calls ended is still open, mark-paid stays, and it says fast', () => {
    serverIs(-600_000)
    render(card(order({ refund_opens_at: nowSecs() - 240 })))
    expect(screen.getByText(CLOCK(10, 'fast', 'about 5 min'))).toBeTruthy()
    expect(screen.getByRole('button', MARK)).toBeTruthy()
  })
  it('a device 10 minutes slow: the window the device calls open has ended, so there is no mark-paid and no clock line', () => {
    serverIs(600_000)
    render(card(order({ refund_opens_at: nowSecs() + 300 })))
    expect(screen.queryByRole('button', MARK)).toBeNull()
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
  it('a device 10 minutes slow with time left: says slow and the minutes left by the server', () => {
    serverIs(600_000)
    render(card(order({ refund_opens_at: nowSecs() + 1530 })))
    expect(screen.getByText(CLOCK(10, 'slow', 'about 15 min'))).toBeTruthy()
  })
  it('in the last minute it says less than a minute', () => {
    serverIs(-600_000)
    render(card(order({ refund_opens_at: nowSecs() - 570 })))
    expect(screen.getByText(CLOCK(10, 'fast', 'less than a minute'))).toBeTruthy()
  })
  it('a device 30 seconds off shows no clock line', () => {
    serverIs(-30_000)
    render(card(order()))
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
  it('no measurement shows no clock line', () => {
    render(card(order()))
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
  it('the top-up card says the same, ending in "to confirm this payment"', () => {
    serverIs(-600_000)
    render(card(order({ flow: 'TOP_UP', payment_instructions: undefined, refund_opens_at: nowSecs() - 270 })))
    expect(screen.getByText(CLOCK(10, 'fast', 'about 5 min', 'confirm this payment'))).toBeTruthy()
    expect(screen.getByRole('button', { name: /Confirm receipt/ })).toBeTruthy()
  })
})

describe('the account is hidden ten minutes before the window ends', () => {
  const hideAt = (o: Order) => new Date((o.refund_opens_at - 600) * 1000).toLocaleString()
  it('more than ten minutes left: the account and the line with the hide time', () => {
    const o = order({ refund_opens_at: nowSecs() + 700 })
    render(card(o))
    expect(screen.getByText(ACCOUNT)).toBeTruthy()
    expect(screen.getByText(new RegExp(`This account is shown until ${hideAt(o).replace(/[/.*+?^${}()|[\]\\]/g, '\\$&')}\\.$`))).toBeTruthy()
  })
  it('under ten minutes left: the do-not-pay card, no account, mark-paid and the tick for the hidden account stay', () => {
    render(card(order({ refund_opens_at: nowSecs() + 500 })))
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(screen.queryByText(SENT_LINE)).toBeNull()
    expect(screen.getByText(`I confirm I already sent ${FIAT} to the seller's bank account.`)).toBeTruthy()
    expect(screen.getByRole('button', MARK)).toBeTruthy()
  })
  it('the ten minutes are counted with the server time', () => {
    serverIs(-600_000)
    render(card(order({ refund_opens_at: nowSecs() - 100 })))
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
  })
})

describe('every list read reports the server time to the clock', () => {
  it.each([
    ['the assignments page', <AssignmentsPage key="a" />],
    ['the dashboard', <DashboardPage key="d" />],
    ['the stood-down list', <StoodDownOrders key="s" />],
  ])('%s passes the clock its callback', async (_n, ui) => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue([])
    render(<TestProviders kit={fakeKit}>{ui}</TestProviders>)
    await vi.waitFor(() => expect(apiClient.getAssignments).toHaveBeenCalled())
    expect(vi.mocked(apiClient.getAssignments).mock.calls[0][1]).toBe(noteServerTime)
  })
})

describe('the age of a list is a device-time difference, whatever the server clock says', () => {
  const stale = (updatedAt: number) =>
    renderHook(() => useListStale(true, updatedAt, false), { wrapper: ({ children }) => <TestProviders kit={fakeKit}>{children}</TestProviders> }).result.current

  it('a fresh list is fresh on a device 10 minutes slow', () => {
    serverIs(600_000)
    expect(stale(Date.now() - 5_000)).toBe(false)
  })
  it('an old list is old on a device 10 minutes fast', () => {
    serverIs(-600_000)
    expect(stale(Date.now() - 25_000)).toBe(true)
  })
})

describe('a receipt without a typed payment time is stamped with the server time', () => {
  it('on a device 10 minutes fast the stamp is not in the server future', async () => {
    serverIs(-600_000)
    vi.mocked(apiClient.uploadProof).mockResolvedValue(order() as never)
    render(card(order()))
    fireEvent.change(screen.getByTestId('proof-rrn-input'), { target: { value: 'ABC123456789' } })
    fireEvent.change(screen.getByTestId('proof-amount-input'), { target: { value: '1500000' } })
    const file = new File(['x'], 'r.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByTestId('proof-upload-input'), { target: { files: [file] } })
    await waitFor(() => expect(apiClient.uploadProof).toHaveBeenCalled())
    const meta = vi.mocked(apiClient.uploadProof).mock.calls[0][3] as { paidAt: string }
    expect(Math.abs(Date.parse(meta.paidAt) - (Date.now() - 600_000))).toBeLessThan(3000)
  })
})

describe('a page paused while a request was in flight does not move the clock', () => {
  it('a round trip over ten seconds keeps the last offset while it is inside the limits, and a receive before the send keeps it always', () => {
    serverIs(-600_000)
    const before = clockOffsetMs()
    const now = Date.now()
    noteServerTime(new Date(now - 605_000).toUTCString(), now - 11_000, now)
    expect(clockOffsetMs()).toBe(before)
    noteServerTime(new Date(now).toUTCString(), now, now - 1)
    expect(clockOffsetMs()).toBe(before)
  })
  it('a slow answer moves an offset that lies outside its limits to the nearest limit', () => {
    serverIs(-1_800_000)
    const now = Date.now()
    noteServerTime(new Date(now - 600_000).toUTCString(), now - 11_000, now)
    expect(clockOffsetMs()).toBeGreaterThanOrEqual(-600_000 - 1000)
    expect(clockOffsetMs()).toBeLessThanOrEqual(-600_000 + 11_000 + 1000)
  })
  it('a slow answer also lowers an offset above its upper limit', () => {
    serverIs(1_800_000)
    const now = Date.now()
    noteServerTime(new Date(now - 600_000).toUTCString(), now - 11_000, now)
    expect(clockOffsetMs()).toBeGreaterThanOrEqual(-600_000 - 1000)
    expect(clockOffsetMs()).toBeLessThanOrEqual(-600_000 + 11_000 + 1000)
  })
  it('a clamp that ends under a minute is applied as measured', () => {
    serverIs(-1_800_000)
    const now = Date.now()
    noteServerTime(new Date(now).toUTCString(), now - 11_000, now)
    expect(Math.abs(clockOffsetMs())).toBeLessThan(1500)
  })
  it('a slow answer with an unparseable Date changes nothing', () => {
    serverIs(-600_000)
    const before = clockOffsetMs()
    const now = Date.now()
    noteServerTime('not a date', now - 11_000, now)
    expect(clockOffsetMs()).toBe(before)
  })
  it('a round trip of ten seconds is still used', () => {
    const now = Date.now()
    noteServerTime(new Date(now - 600_000 - 5_000).toUTCString(), now - 10_000, now)
    expect(clockOffsetMs()).toBeLessThanOrEqual(-600_000 + 10_000 + 1000)
    expect(clockOffsetMs()).toBeGreaterThanOrEqual(-600_000 - 1000)
  })
  it('H-1: the answer was stamped before a 30 minute pause, the account must not come back after the end', () => {
    const now = Date.now()
    noteServerTime(new Date(now - 1_800_000).toUTCString(), now - 1_800_000, now)
    expect(clockOffsetMs()).toBe(0)
    render(card(order({ refund_opens_at: nowSecs() - 186 })))
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(screen.getByText('Do not pay this order')).toBeTruthy()
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
  it('H-2: the request reached the server after a 30 minute pause, mark-paid and the tick stay with 14 minutes left', () => {
    const o = order({ refund_opens_at: nowSecs() + 894 })
    const view = render(card(o))
    fireEvent.click(screen.getByRole('checkbox'))
    const now = Date.now()
    noteServerTime(new Date(now).toUTCString(), now - 1_800_000, now)
    expect(clockOffsetMs()).toBe(0)
    view.rerender(card(o))
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('button', MARK)).toBeTruthy()
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
})

describe('a clock repaired between two polls', () => {
  const run = (updatedAt: number) =>
    renderHook(({ at }) => useListStale(true, at, false), {
      initialProps: { at: updatedAt },
      wrapper: ({ children }) => <TestProviders kit={fakeKit}>{children}</TestProviders>,
    })
  it('a list stamped in the future is stale, because its age cannot be known', () => {
    expect(run(Date.now() + 30 * 60_000).result.current).toBe(true)
  })
  it('the warning goes away after a good poll, even though the old stamp was later than the new one', () => {
    const h = run(Date.now() + 30 * 60_000)
    expect(h.result.current).toBe(true)
    h.rerender({ at: Date.now() })
    expect(h.result.current).toBe(false)
  })
})

describe('the clock line is not shown over a list that cannot be trusted', () => {
  it('hidden while stale, shown again when fresh', () => {
    serverIs(-600_000)
    const o = order({ refund_opens_at: nowSecs() - 270 })
    const view = render(card(o, true))
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
    view.rerender(card(o, false))
    expect(screen.getByText(/The clock on this device/)).toBeTruthy()
  })
  it('hidden on the top-up card too', () => {
    serverIs(-600_000)
    render(card(order({ flow: 'TOP_UP', payment_instructions: undefined, refund_opens_at: nowSecs() - 270 }), true))
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
  })
})

describe('the same cases on the real assignments page', () => {
  type Note = (date: string | null, sent: number, received: number) => void
  const answer = (list: Order[], note?: [string, number, number]) =>
    async (_c: unknown, cb?: Note) => {
      if (note) cb?.(note[0], note[1], note[2])
      return list.map((o) => ({ order: o }))
    }
  const page = () =>
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )
  const poll = () => act(async () => { await queryClient.invalidateQueries({ queryKey: ['assignments'] }) })
  afterEach(() => vi.useRealTimers())

  it('H-1: a 30 minute pause after the answer was stamped, three minutes after the end: no account, do not pay, no clock line', async () => {
    const now = Date.now()
    const o = order({ refund_opens_at: nowSecs() - 186 })
    vi.mocked(apiClient.getAssignments).mockImplementation(answer([o], [new Date(now - 1_800_000).toUTCString(), now - 1_800_000, now]) as never)
    page()
    await screen.findByTestId('closed-heading')
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
    expect(clockOffsetMs()).toBe(0)
  })

  it('H-2: the request reached the server after a 30 minute pause, with 14 minutes left the button and the tick stay', async () => {
    const o = order({ refund_opens_at: nowSecs() + 894 })
    vi.mocked(apiClient.getAssignments).mockImplementationOnce(answer([o]) as never)
    page()
    fireEvent.click(await screen.findByRole('checkbox'))
    const now = Date.now()
    vi.mocked(apiClient.getAssignments).mockImplementation(answer([o], [new Date(now).toUTCString(), now - 1_800_000, now]) as never)
    await poll()
    await waitFor(() => expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBeGreaterThan(1))
    expect(clockOffsetMs()).toBe(0)
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByRole('button', MARK)).toBeTruthy()
    expect(screen.queryByText(/ended at/)).toBeNull()
  })

  it('a device 30 minutes fast is repaired and the next poll hangs: stale warning, no clock line; a good poll clears it', async () => {
    const real = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(real + 1_800_000)
    const fast = Date.now()
    const o = order({ refund_opens_at: Math.floor(real / 1000) + 720 })
    vi.mocked(apiClient.getAssignments).mockImplementationOnce(answer([o], [new Date(real).toUTCString(), fast, fast]) as never)
    page()
    await screen.findByText(ACCOUNT)
    expect(screen.getByText(/The clock on this device is about 30 min fast/)).toBeTruthy()
    vi.setSystemTime(real)
    vi.mocked(apiClient.getAssignments).mockImplementation(() => new Promise(() => {}) as never)
    act(() => {
      void queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.getByTestId('stale-order-warning')).toBeTruthy())
    expect(screen.queryByText(/The clock on this device/)).toBeNull()
    vi.mocked(apiClient.getAssignments).mockImplementation(answer([o], [new Date(real).toUTCString(), real, real]) as never)
    await act(async () => {
      await queryClient.cancelQueries({ queryKey: ['assignments'] })
    })
    await poll()
    await waitFor(() => expect(screen.queryByTestId('stale-order-warning')).toBeNull())
  })
})

describe('a slow answer still corrects an offset it proves wrong, on the page', () => {
  type Note = (date: string | null, sent: number, received: number) => void
  const slowAnswer = (list: Order[], deltaMs: number) => async (_c: unknown, cb?: Note) => {
    const now = Date.now()
    cb?.(new Date(now + deltaMs).toUTCString(), now - 11_000, now)
    return list.map((o) => ({ order: o }))
  }
  const page = () =>
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )

  it('M-2 repaired clock: a phone that was 30 minutes fast and is now right does not show the account five minutes after the end', async () => {
    serverIs(-1_800_000)
    const o = order({ refund_opens_at: nowSecs() - 300 })
    vi.mocked(apiClient.getAssignments).mockImplementation(slowAnswer([o], 0) as never)
    page()
    await screen.findByTestId('closed-heading')
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(Math.abs(clockOffsetMs())).toBeLessThan(1500)
  })

  it('M-2 repaired clock the other way: a phone that was 30 minutes slow and is now right gets its mark-paid back', async () => {
    serverIs(1_800_000)
    const o = order({ refund_opens_at: nowSecs() + 1200 })
    vi.mocked(apiClient.getAssignments).mockImplementation(slowAnswer([o], 0) as never)
    page()
    await screen.findByRole('button', MARK)
    expect(Math.abs(clockOffsetMs())).toBeLessThan(12_500)
  })

  it('M-2 slow phone that never had a fast answer: 30 minutes slow, five minutes after the end, no account', async () => {
    const o = order({ refund_opens_at: nowSecs() + 1800 - 300 })
    vi.mocked(apiClient.getAssignments).mockImplementation(slowAnswer([o], 1_800_000) as never)
    page()
    await screen.findByTestId('closed-heading')
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    expect(clockOffsetMs()).toBeGreaterThan(1_790_000)
  })
})

describe('when the tick is cleared: only when the account on the card changes', () => {
  const ticked = (o: Order) => {
    const view = render(card(o))
    fireEvent.click(screen.getByRole('checkbox'))
    return view
  }
  const isTicked = () => (screen.getByRole('checkbox') as HTMLInputElement).checked

  it('time passing into the ten-minute hide clears it (the sentence changes)', () => {
    const view = ticked(order({ refund_opens_at: nowSecs() + 660 }))
    expect(isTicked()).toBe(true)
    view.rerender(card(order({ refund_opens_at: nowSecs() + 540 })))
    expect(isTicked()).toBe(false)
  })
  it('an offset that stays on the same side of the hide boundary keeps it', () => {
    const view = ticked(order({ refund_opens_at: nowSecs() + 3600 }))
    serverIs(-300_000)
    view.rerender(card(order({ refund_opens_at: nowSecs() + 3600 })))
    expect(isTicked()).toBe(true)
  })
  it('an offset that crosses the hide boundary clears it', () => {
    const o = order({ refund_opens_at: nowSecs() + 660 })
    const view = ticked(o)
    serverIs(120_000)
    view.rerender(card(o))
    expect(isTicked()).toBe(false)
  })
  it('one answer with no parseable Date changes nothing, so the tick stays', () => {
    serverIs(-600_000)
    const o = order({ refund_opens_at: nowSecs() - 300 })
    const view = ticked(o)
    expect(isTicked()).toBe(true)
    const t = Date.now()
    noteServerTime(null, t, t)
    view.rerender(card(o))
    expect(isTicked()).toBe(true)
  })
})

describe('the measured offset is always applied, and the sentence alone waits for a minute', () => {
  it('the account stays hidden for offsets of 59.5 and 60.5 seconds alike, with no flip between polls', () => {
    const o = order({ refund_opens_at: nowSecs() + 640 })
    serverIs(59_500)
    const view = render(card(o))
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    serverIs(60_500)
    view.rerender(card(o))
    expect(screen.queryByText(ACCOUNT)).toBeNull()
    serverIs(59_500)
    view.rerender(card(o))
    expect(screen.queryByText(ACCOUNT)).toBeNull()
  })
  it('clockSentence says nothing under a minute and speaks from about 70 seconds', () => {
    const o = order({ refund_opens_at: nowSecs() + 3600 })
    const at = Date.now()
    expect(clockSentence(o, at, 59_000, 'x')).toBe('')
    expect(clockSentence(o, at, -59_000, 'x')).toBe('')
    expect(clockSentence(o, at, 70_000, 'x')).toMatch(/about 1 min slow/)
    expect(clockSentence(o, at, -70_000, 'x')).toMatch(/about 1 min fast/)
  })
})

describe('every comparison with a server time uses the corrected clock', () => {
  const dev = { fastBy10min: -600_000, slowBy20min: 1_200_000 }
  type Note = (date: string | null, sent: number, received: number) => void
  void ({} as Note)

  it('8a: the post-settle dispute window is counted with the server time', () => {
    serverIs(dev.fastBy10min)
    const until = new Date(Date.now() - 300_000).toISOString()
    render(card(order({ status: 'RELEASED', post_settle_dispute_until: until, refund_opens_at: nowSecs() - 3600 })))
    expect(screen.getByTestId('lp-open-dispute')).toBeTruthy()
  })
  it('8b: the page announcement counts with the server time', async () => {
    serverIs(dev.slowBy20min)
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order({ refund_opens_at: nowSecs() + 700 }) }] as never)
    render(
      <TestProviders kit={fakeKit}>
        <AssignmentsPage />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('page-announce').textContent).toBe('Do not pay this order'))
  })
  it('8c: the stood-down announcement counts with the server time', async () => {
    serverIs(dev.slowBy20min)
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: order({ refund_opens_at: nowSecs() + 700 }) }] as never)
    render(
      <TestProviders kit={fakeKit}>
        <StoodDownOrders />
      </TestProviders>,
    )
    await waitFor(() => expect(screen.getByTestId('stood-down-orders-announce').textContent).toBe('Do not pay this order'))
  })
})
