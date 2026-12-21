import * as React from 'react'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>()
  return {
    ...actual,
    rpc: { ...actual.rpc, Server: vi.fn() },
    TransactionBuilder: { ...actual.TransactionBuilder, fromXDR: vi.fn() },
  }
})

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/assignments'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
}))

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    getAssignments: vi.fn(),
    getRaiseDisputeTx: vi.fn(),
    getOrder: vi.fn(),
    getLpMe: vi.fn(async () => ({})),
  }
})

const { AssignmentCard } = await import('@/app/assignments/page')
const { StoodDownOrders } = await import('@/components/StoodDownOrders')
const { readLimit } = await import('@/lib/dispute-notes')
const { DISPUTE_DECIDED_SENTENCE } = await import('@lolipay/api-client')
const AssignmentsPage = (await import('@/app/assignments/page')).default
const apiClient = await import('@lolipay/api-client')
const sdk = await import('@stellar/stellar-sdk')

const NP = 'Test SDF Network ; September 2015'
const MAX_TIME = 1_790_000_000
const TX = { timeBounds: { maxTime: String(MAX_TIME) } }
const retryAt = new Date(Math.ceil((MAX_TIME + 15) / 60) * 60 * 1000).toLocaleString()
const LABEL = 'Order #RDER-1 (99.50 USDC, Rp 1.500.000)'
const AT = '2026-12-20T00:00:00.000Z'
const AT2 = '2026-12-20T00:10:00.000Z'

const ENDING_OPEN_PRESS = 'A dispute is open on it now, and no other one can be opened while it is open.'
const ENDING_OPEN_SIGNED = 'A dispute is open on it now, but it is not the one you just signed. No other one can be opened while it is open.'
const ENDING_DECIDED = 'A dispute was opened on it before, by you or by someone else, and it has been decided. After an order is settled, you can open one dispute on it only if the USDC did not go to your wallet. If you have already opened yours, you cannot open another.'
const ENDING_OTHER = 'Check the order before you press Open dispute again. An earlier try that was not confirmed may have opened one.'
const stoppedPress = (ending: string) => `${LABEL} has changed, so your press was stopped. Your wallet was not asked to sign, and this press did not open a dispute. ${ending}`
const stoppedSigned = (ending: string) => `${LABEL} changed while your wallet was open. You signed, but the dispute was not sent to the network, so this press did not open one. ${ending}`
const CHECK_BEFORE_AGAIN = 'Check the order before you press Open dispute again. An earlier try that was not confirmed may have opened one.'
const COULD_NOT_CHECK_SIGNED = `We could not check ${LABEL} after you signed, so your press was stopped. Your signature was not sent to the network or kept by this app, and this press did not open a dispute. ${CHECK_BEFORE_AGAIN}`
const COULD_NOT_CHECK = `We could not check ${LABEL}, so your press was stopped. Your wallet was not asked to sign, and this press did not open a dispute. ${CHECK_BEFORE_AGAIN}`
const ONE_DISPUTE = 'You can open only one dispute on an order after it is settled. You already opened yours on this order, and it has been decided, so you cannot open another. Nothing was sent to the network.'
const FIXED_LINE = 'A dispute was opened on this order before, by you or by someone else, and it has been decided. After an order is settled, you can open one dispute on it only if the USDC did not go to your wallet. If you have already opened yours, you cannot open another.'
const unconfirmed = (tail: string) =>
  `The dispute on ${LABEL} has not been confirmed yet. It may already be open, or may still open${tail}. If the order shows DISPUTED, is missing from this page, or has changed since your press, do not press Open dispute again: this try may have gone through. If you are not sure, write to support@lolipay.app and name the case. If the order has not changed, you can press again.`

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'order-1',
    trade_id: 'trade-abc',
    user_address: 'GUSER',
    lp_wallet: 'GLP',
    flow: 'WITHDRAW',
    rail: 'BANK',
    usdc_amount: '1000000000',
    fiat_amount: '1500000',
    fiat_currency: 'IDR',
    rate_snapshot: '15000',
    platform_fee_bps: 50,
    lp_fee_bps: 50,
    status: 'FIAT_PAID',
    pay_deadline: 0,
    confirm_deadline: 0,
    refund_opens_at: 0,
    dispute_deadline: 0,
    expires_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    ...overrides,
  }
}

const settledOpen = () => new Date(Date.now() + 3600_000).toISOString()

function network(poll: () => Promise<unknown>) {
  const send = vi.fn(async () => ({ status: 'PENDING', hash: 'deadbeef' }))
  vi.mocked(sdk.rpc.Server).mockImplementation(function () {
    return { sendTransaction: send, pollTransaction: vi.fn(poll) } as never
  } as unknown as typeof sdk.rpc.Server)
  vi.mocked(sdk.TransactionBuilder.fromXDR).mockReturnValue(TX as never)
  return send
}

const success = () => Promise.resolve({ status: 'SUCCESS' })
const notFound = () => Promise.resolve({ status: 'NOT_FOUND' })

function mountPage(orders: Order[]) {
  vi.mocked(apiClient.getAssignments).mockResolvedValue(orders.map((order) => ({ order })) as never)
  return render(
    <TestProviders kit={fakeKit}>
      <AssignmentsPage />
    </TestProviders>,
  )
}

async function press() {
  fireEvent.click(await screen.findByTestId('lp-open-dispute'))
}

const note = () => screen.getByTestId('dispute-note')

beforeEach(() => {
  queryClient.clear()
  readLimit.ms = 5000
  vi.clearAllMocks()
  vi.mocked(apiClient.getRaiseDisputeTx).mockResolvedValue({ xdr: 'XDR', networkPassphrase: NP })
  vi.mocked(fakeKit.signTransaction).mockReset()
  vi.mocked(fakeKit.signTransaction).mockResolvedValue({ signedTxXdr: 'SIGNED_XDR' } as never)
})

describe('the fixed line above Open dispute on a settled card', () => {
  const card = (order: Order) => (
    <TestProviders kit={fakeKit}>
      <AssignmentCard assignment={{ order }} onRefetch={vi.fn()} />
    </TestProviders>
  )

  it.each([
    ['dispute_at', { dispute_at: AT }],
    ['resolution', { resolution: 'RELEASE' }],
  ])('is there when a settled order had a dispute (%s)', (_n, extra) => {
    render(card(makeOrder({ status: 'RELEASED', flow: 'TOP_UP', post_settle_dispute_until: settledOpen(), ...extra })))
    expect(screen.getByTestId('dispute-decided-line')).toHaveTextContent(FIXED_LINE)
  })

  it('is there on REFUNDED too', () => {
    render(card(makeOrder({ status: 'REFUNDED', post_settle_dispute_until: settledOpen(), dispute_at: AT })))
    expect(screen.getByTestId('dispute-decided-line')).toBeTruthy()
  })

  it('is not there when the settled order had no dispute', () => {
    render(card(makeOrder({ status: 'RELEASED', flow: 'TOP_UP', post_settle_dispute_until: settledOpen() })))
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
  })

  it.each([
    ['RELEASED', 'WITHDRAW'],
    ['REFUNDED', 'TOP_UP'],
  ])('holder (%s %s, no button): decided sentence and support line, no button', (status, flow) => {
    render(card(makeOrder({ status, flow, dispute_at: AT } as Partial<Order>)))
    expect(screen.getByTestId('dispute-decided-line')).toHaveTextContent(DISPUTE_DECIDED_SENTENCE)
    expect(screen.getByTestId('dispute-decided-line').textContent).toBe(DISPUTE_DECIDED_SENTENCE)
    expect(screen.getByTestId('support-line')).toHaveTextContent(
      'If something is wrong with this order, write to support@lolipay.app and name case #RDER-1.',
    )
    expect(screen.queryByTestId('lp-open-dispute')).toBeNull()
  })

  it('holder with no dispute on record: support line only', () => {
    render(card(makeOrder({ status: 'RELEASED', flow: 'WITHDRAW' })))
    expect(screen.getByTestId('support-line')).toBeTruthy()
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
  })

  it('non-holder with the button: no support line', () => {
    render(card(makeOrder({ status: 'RELEASED', flow: 'TOP_UP', post_settle_dispute_until: settledOpen() })))
    expect(screen.queryByTestId('support-line')).toBeNull()
  })

  it.each(['MATCHED', 'FUNDED', 'FIAT_PAID', 'DISPUTED', 'CANCELLED', 'EXPIRED'])(
    '%s: no support line',
    (status) => {
      render(card(makeOrder({ status } as Partial<Order>)))
      expect(screen.queryByTestId('support-line')).toBeNull()
    },
  )

  it('non-holder whose window has closed: support line, no button', () => {
    render(card(makeOrder({
      status: 'RELEASED',
      flow: 'TOP_UP',
      post_settle_dispute_until: new Date(Date.now() - 3600_000).toISOString(),
    })))
    expect(screen.getByTestId('support-line')).toHaveTextContent(
      'If something is wrong with this order, write to support@lolipay.app and name case #RDER-1.',
    )
    expect(screen.queryByTestId('lp-open-dispute')).toBeNull()
  })

  it('Completed is not shown under DISPUTED', () => {
    render(card(makeOrder({ status: 'DISPUTED', dispute_at: AT })))
    expect(screen.queryByText('Completed')).toBeNull()
  })

  it('is not there before settlement', () => {
    render(card(makeOrder({ status: 'FIAT_PAID', dispute_at: AT })))
    expect(screen.queryByTestId('dispute-decided-line')).toBeNull()
  })

  it('is only the decided sentence when the button is not shown', () => {
    render(card(makeOrder({ status: 'RELEASED', dispute_at: AT })))
    expect(screen.queryByTestId('lp-open-dispute')).toBeNull()
    expect(screen.getByTestId('dispute-decided-line').textContent).toBe(DISPUTE_DECIDED_SENTENCE)
  })
})

describe('the press is checked against the order before the wallet', () => {
  it('the order is settled with a dispute: the wallet is not asked, the page says so', async () => {
    const send = network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedPress(ENDING_DECIDED)))
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('the order is DISPUTED', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedPress(ENDING_OPEN_PRESS)))
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
  })

  it('the order is settled with no dispute on record: the other ending', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED' }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedPress(ENDING_OTHER)))
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
  })

  it('settled to settled with a new dispute_at is stopped', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'REFUNDED', dispute_at: AT2 }))
    mountPage([makeOrder({ status: 'REFUNDED', flow: 'WITHDRAW', dispute_at: AT, post_settle_dispute_until: settledOpen() })])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedPress(ENDING_DECIDED)))
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
  })

  it('the order cannot be read: the press is stopped and says so', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockRejectedValue(new Error('offline'))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(COULD_NOT_CHECK))
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
  })

  it('the page reads the assignments again after a stop', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    mountPage([makeOrder()])
    await screen.findByTestId('lp-open-dispute')
    const before = vi.mocked(apiClient.getAssignments).mock.calls.length
    await press()
    await waitFor(() => expect(vi.mocked(apiClient.getAssignments).mock.calls.length).toBeGreaterThan(before))
  })

  it('an unchanged order goes through to the wallet and the network, once', async () => {
    const send = network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(fakeKit.signTransaction).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('dispute-note')).toBeNull()
  })
})

describe('the key is compared again after the signature', () => {
  function slowWallet() {
    let release: (v: unknown) => void = () => {}
    vi.mocked(fakeKit.signTransaction).mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    return async () => {
      await act(async () => {
        release({ signedTxXdr: 'SIGNED_XDR' })
        await new Promise((r) => setTimeout(r, 30))
      })
    }
  }

  it('DISPUTED during the prompt', async () => {
    const send = network(success)
    const finish = slowWallet()
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    await finish()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedSigned(ENDING_OPEN_SIGNED)))
    expect(send).not.toHaveBeenCalled()
  })

  it('settled with a dispute during the prompt', async () => {
    const send = network(success)
    const finish = slowWallet()
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    await finish()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedSigned(ENDING_DECIDED)))
    expect(send).not.toHaveBeenCalled()
  })

  it('settled to settled with a new dispute_at during the prompt', async () => {
    const send = network(success)
    const finish = slowWallet()
    const settled = (at: string | null) => makeOrder({ status: 'REFUNDED', dispute_at: at, post_settle_dispute_until: settledOpen() })
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(settled(AT))
    mountPage([settled(AT)])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockResolvedValue(settled(AT2))
    await finish()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedSigned(ENDING_DECIDED)))
    expect(send).not.toHaveBeenCalled()
  })

  it('the card is gone but the key is the same: it is sent once', async () => {
    const send = network(success)
    const finish = slowWallet()
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('lp-open-dispute')).toBeNull())
    await finish()
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  })

  it('the order read after the signature hangs: it is stopped and nothing is sent', async () => {
    const send = network(success)
    const finish = slowWallet()
    readLimit.ms = 30
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockImplementation(() => new Promise(() => {}))
    await finish()
    await waitFor(() => expect(note()).toHaveTextContent(COULD_NOT_CHECK_SIGNED))
    expect(note()).toHaveAttribute('role', 'alert')
    expect(send).not.toHaveBeenCalled()
    readLimit.ms = 5000
  })

  it('the order cannot be read after the signature: it is stopped and nothing is sent', async () => {
    const send = network(success)
    const finish = slowWallet()
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockRejectedValue(new Error('offline'))
    await finish()
    await waitFor(() => expect(note()).toHaveTextContent(COULD_NOT_CHECK_SIGNED))
    expect(note()).toHaveAttribute('role', 'alert')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('not confirmed, and refused after the signature: at page level', () => {
  it('not confirmed says its own text with the time, in the page', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(unconfirmed(` until ${retryAt}`)))
    expect(screen.queryByText(/It cannot happen twice/)).toBeNull()
  })

  it('without a time bound it leaves the time out', async () => {
    network(notFound)
    vi.mocked(sdk.TransactionBuilder.fromXDR).mockReturnValue({} as never)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(unconfirmed('')))
  })

  it('it stays when the card goes, and goes when the order shows another dispute_at', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('lp-open-dispute')).toBeNull())
    expect(note()).toBeTruthy()
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'RELEASED', flow: 'TOP_UP', dispute_at: AT, post_settle_dispute_until: settledOpen() }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('once removed it does not come back when the card leaves the list', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'RELEASED', flow: 'TOP_UP', dispute_at: AT, post_settle_dispute_until: settledOpen() }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('lp-open-dispute')).toBeNull())
    expect(screen.queryByTestId('dispute-note')).toBeNull()
  })

  it('it stays when only the status changes and the dispute_at is the same', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'RELEASED', flow: 'TOP_UP', post_settle_dispute_until: settledOpen() }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await screen.findByText('RELEASED')
    expect(note()).toBeTruthy()
  })

  it('a new press on the same order keeps it while the press is pending', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    vi.mocked(apiClient.getOrder).mockImplementation(() => new Promise(() => {}))
    await press()
    expect(note()).toHaveTextContent(unconfirmed(` until ${retryAt}`))
  })

  it('a new press on the same order that is confirmed removes it', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    network(success)
    await press()
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('a refusal after the signature carries the order in front', async () => {
    network(() => Promise.resolve({ status: 'FAILED', resultXdr: 'x' }))
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveAttribute('role', 'alert'))
    await waitFor(() => expect(note().textContent).toMatch(new RegExp(`^${LABEL.replace(/[()]/g, '\\$&')}: `)))
  })
})

describe('notes stay with their own order, at page level', () => {
  const A = () => makeOrder({ id: 'order-1' })
  const B = () => makeOrder({ id: 'order-2' })
  const byId = (a: Order, b: Order) => vi.mocked(apiClient.getOrder).mockImplementation((async (_c: unknown, id: string) => (id === a.id ? a : b)) as never)
  const pressNth = async (n: number) => {
    await waitFor(() => expect(screen.getAllByTestId('lp-open-dispute').length).toBeGreaterThan(n))
    fireEvent.click(screen.getAllByTestId('lp-open-dispute')[n])
  }
  const textsOf = () => screen.queryAllByTestId('dispute-note').map((n) => n.textContent)

  it('a press on another order leaves the note of the first', async () => {
    let calls = 0
    network(() => (calls++ === 0 ? notFound() : success()))
    byId(A(), B())
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    await pressNth(1)
    await waitFor(() => expect(calls).toBeGreaterThan(1))
    expect(textsOf().some((t) => t?.includes('Order #RDER-1'))).toBe(true)
  })

  it('a not-confirmed note and a stop on another order live side by side, newest first', async () => {
    let calls = 0
    network(() => (calls++ === 0 ? notFound() : success()))
    vi.mocked(apiClient.getOrder).mockImplementation((async (_c: unknown, id: string) =>
      id === 'order-1' ? A() : makeOrder({ id: 'order-2', status: 'RELEASED', dispute_at: AT })) as never)
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    await pressNth(1)
    await waitFor(() => expect(textsOf()).toHaveLength(2))
    expect(screen.getAllByTestId('dispute-note')[0]).toHaveRole('status')
    expect(textsOf()[0]).toContain('Order #RDER-2')
    expect(textsOf()[1]).toContain('Order #RDER-1')
  })

  it('a refusal of the dispute transaction goes when the order changes status, and stays while it does not', async () => {
    network(success)
    vi.mocked(apiClient.getRaiseDisputeTx).mockRejectedValue(new Error('A dispute cannot be opened on this order now.'))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toBeTruthy())
    const list = async (o: Order) => {
      vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: o }] as never)
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['assignments'] })
      })
    }
    await list(makeOrder())
    expect(note()).toBeTruthy()
    await list(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('when the read after the wallet fails and the list shows a change, it stops and does not send', async () => {
    const send = network(success)
    let release: (v: unknown) => void = () => {}
    vi.mocked(fakeKit.signTransaction).mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    readLimit.ms = 30
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockImplementationOnce(() => new Promise(() => {}))
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'DISPUTED', dispute_at: AT }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await screen.findByText('DISPUTED')
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 120))
    })
    readLimit.ms = 5000
    await waitFor(() => expect(note()).toHaveTextContent(ENDING_OPEN_SIGNED))
    expect(send).not.toHaveBeenCalled()
  })

  it('when the read after the wallet fails and the list is frozen at the old state, it stops and sends nothing', async () => {
    const send = network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    readLimit.ms = 30
    mountPage([makeOrder()])
    vi.mocked(apiClient.getOrder).mockImplementationOnce(() => new Promise(() => {}))
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(COULD_NOT_CHECK_SIGNED))
    expect(note()).toHaveAttribute('role', 'alert')
    expect(send).not.toHaveBeenCalled()
  })

  it('a refusal note survives a changed dispute_at when the status did not change', async () => {
    network(success)
    let refuse: (e: Error) => void = () => {}
    vi.mocked(apiClient.getRaiseDisputeTx).mockImplementationOnce(() => new Promise((_, rej) => (refuse = rej)) as never)
    mountPage([makeOrder()])
    await press()
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ dispute_at: AT2 }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(queryClient.getQueryData(['assignments'])).toMatchObject([{ order: { dispute_at: AT2 } }]))
    await act(async () => {
      refuse(new Error('A dispute cannot be opened on this order now.'))
    })
    await waitFor(() => expect(screen.queryAllByTestId('dispute-note')).toHaveLength(1))
  })

  it('a refusal note survives a list moved to RELEASED with a new dispute_at', async () => {
    network(success)
    let refuse: (e: Error) => void = () => {}
    vi.mocked(apiClient.getRaiseDisputeTx).mockImplementationOnce(() => new Promise((_, rej) => (refuse = rej)) as never)
    mountPage([makeOrder()])
    await press()
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'RELEASED', dispute_at: AT2 }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await screen.findByText('RELEASED')
    await act(async () => {
      refuse(new Error('A dispute cannot be opened on this order now.'))
    })
    await waitFor(() => expect(screen.queryAllByTestId('dispute-note')).toHaveLength(1))
  })

  it('a stop on the same order does not replace its not-confirmed note', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(A())
    mountPage([A()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(2))
    expect(textsOf()[0]).toBe(stoppedPress(ENDING_DECIDED))
    expect(textsOf()[1]).toBe(unconfirmed(` until ${retryAt}`))
  })

  it('a not-confirmed note is in ink with role status', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveAttribute('role', 'status'))
    expect(note()).not.toHaveClass('text-lp-danger')
  })

  it('the next press on the same order removes its stop', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(stoppedPress(ENDING_DECIDED)))
    vi.mocked(apiClient.getOrder).mockImplementation(() => new Promise(() => {}))
    await press()
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('a stop after the signature that says a dispute is open goes when the order comes back decided', async () => {
    network(success)
    let release: (v: unknown) => void = () => {}
    vi.mocked(fakeKit.signTransaction).mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(makeOrder())
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 30))
    })
    await waitFor(() => expect(note()).toHaveTextContent(ENDING_OPEN_SIGNED))
    expect(note()).toHaveAttribute('role', 'status')
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'RELEASED', flow: 'TOP_UP', dispute_at: AT, post_settle_dispute_until: settledOpen() }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('a press on the same order that the wallet declines keeps its not-confirmed note', async () => {
    network(notFound)
    byId(A(), B())
    mountPage([A()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    vi.mocked(fakeKit.signTransaction).mockRejectedValueOnce(new Error('User rejected transaction'))
    await pressNth(0)
    await waitFor(() => expect(screen.getByText('User rejected transaction')).toBeTruthy())
    expect(textsOf()).toEqual([unconfirmed(` until ${retryAt}`)])
  })

  it('"A dispute is open on it now" goes when the order comes back decided, not before', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(ENDING_OPEN_PRESS))
    const list = async (o: Order) => {
      vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: o }] as never)
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['assignments'] })
      })
    }
    await list(makeOrder())
    expect(note()).toHaveTextContent(ENDING_OPEN_PRESS)
    await list(makeOrder({ status: 'RELEASED', flow: 'TOP_UP', post_settle_dispute_until: settledOpen() }))
    expect(note()).toHaveTextContent(ENDING_OPEN_PRESS)
    await list(makeOrder({ status: 'RELEASED', flow: 'TOP_UP', dispute_at: AT, post_settle_dispute_until: settledOpen() }))
    await waitFor(() => expect(screen.queryByTestId('dispute-note')).toBeNull())
  })

  it('"A dispute is open on it now" stays while the list shows the order DISPUTED, even with the new dispute_at', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'DISPUTED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(ENDING_OPEN_PRESS))
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder({ status: 'DISPUTED', dispute_at: AT }) }] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
    await screen.findByText('DISPUTED')
    expect(note()).toHaveTextContent(ENDING_OPEN_PRESS)
  })

  it('a confirmed press on another order leaves the not-confirmed note of the first', async () => {
    let calls = 0
    network(() => (calls++ === 0 ? notFound() : success()))
    byId(A(), B())
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    await pressNth(1)
    await waitFor(() => expect(calls).toBeGreaterThan(1))
    await waitFor(() => expect(screen.getAllByTestId('lp-open-dispute')[1]).not.toBeDisabled())
    await new Promise((r) => setTimeout(r, 30))
    expect(textsOf()).toEqual([unconfirmed(` until ${retryAt}`)])
  })

  it('the suspended screen shows a note after its card has left', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder())
    vi.mocked(apiClient.getAssignments).mockResolvedValue([{ order: makeOrder() }] as never)
    render(
      <TestProviders kit={fakeKit}>
        <StoodDownOrders />
      </TestProviders>,
    )
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(unconfirmed(` until ${retryAt}`)))
    vi.mocked(apiClient.getAssignments).mockResolvedValue([] as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['stoodDownAssignments'] })
    })
    await waitFor(() => expect(screen.queryByTestId('lp-open-dispute')).toBeNull())
    expect(note()).toBeTruthy()
  })

  it('the refusal of the dispute transaction is shown at page level with the order named, in red', async () => {
    network(success)
    vi.mocked(apiClient.getRaiseDisputeTx).mockRejectedValue(new Error('A dispute cannot be opened on this order now.'))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(`${LABEL}: A dispute cannot be opened on this order now.`))
    expect(note()).toHaveAttribute('role', 'alert')
    expect(note()).toHaveClass('text-lp-danger')
  })

  it('error 19 from the dispute transaction is shown as the one-dispute sentence, with the order named', async () => {
    network(success)
    vi.mocked(apiClient.getRaiseDisputeTx).mockRejectedValue(new apiClient.ApiError(409, 'this dispute has already been resolved'))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(`${LABEL}: ${ONE_DISPUTE}`))
    expect(note()?.textContent).not.toContain('already been resolved')
  })

  it('a stop and a not-confirmed note are in ink with role status; could not check is red', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveAttribute('role', 'status'))
    expect(note()).not.toHaveClass('text-lp-danger')
  })

  it('the read before the wallet gives up at the limit: the wallet is not asked, could not check shows in red', async () => {
    network(success)
    readLimit.ms = 30
    vi.mocked(apiClient.getOrder).mockImplementation(() => new Promise(() => {}))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note()).toHaveTextContent(COULD_NOT_CHECK))
    expect(note()).toHaveAttribute('role', 'alert')
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
    readLimit.ms = 5000
  })

  it('a note box can be told from the page', async () => {
    network(success)
    vi.mocked(apiClient.getOrder).mockResolvedValue(makeOrder({ status: 'RELEASED', dispute_at: AT }))
    mountPage([makeOrder()])
    await press()
    await waitFor(() => expect(note().className).toMatch(/border/))
    expect(note().className).not.toMatch(/(^|\s)bg-lp-paper(\s|$)/)
  })
})

describe('refusal notes follow the page list, and notes of two orders stay apart', () => {
  const A = () => makeOrder({ id: 'order-1' })
  const B = () => makeOrder({ id: 'order-2' })
  const pressNth = async (n: number) => {
    await waitFor(() => expect(screen.getAllByTestId('lp-open-dispute').length).toBeGreaterThan(n))
    fireEvent.click(screen.getAllByTestId('lp-open-dispute')[n])
  }
  const textsOf = () => screen.queryAllByTestId('dispute-note').map((n) => n.textContent)
  const setList = async (orders: Order[]) => {
    vi.mocked(apiClient.getAssignments).mockResolvedValue(orders.map((order) => ({ order })) as never)
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['assignments'] })
    })
  }
  const REFUSAL = 'A dispute cannot be opened on this order now.'

  it('an order that left the list while the wallet was open counts as changed: the second read hangs, nothing is sent', async () => {
    const send = network(success)
    let release: (v: unknown) => void = () => {}
    vi.mocked(fakeKit.signTransaction).mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(A())
    readLimit.ms = 30
    mountPage([A()])
    await press()
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockImplementationOnce(() => new Promise(() => {}))
    await setList([])
    await waitFor(() => expect(screen.queryByTestId('lp-open-dispute')).toBeNull())
    await setList([makeOrder({ status: 'RELEASED', dispute_at: AT, post_settle_dispute_until: settledOpen() })])
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 120))
    })
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    expect(textsOf()[0]).toContain('changed while your wallet was open')
    expect(send).not.toHaveBeenCalled()
  })

  it('an order missing from the list when the second read fails is stopped', async () => {
    const send = network(success)
    let release: (v: unknown) => void = () => {}
    vi.mocked(fakeKit.signTransaction).mockImplementationOnce(() => new Promise((r) => (release = r)) as never)
    vi.mocked(apiClient.getOrder).mockResolvedValueOnce(A())
    readLimit.ms = 30
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    vi.mocked(apiClient.getOrder).mockImplementationOnce(() => new Promise(() => {}))
    await setList([B()])
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 120))
    })
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    expect(send).not.toHaveBeenCalled()
  })

  it('a refusal that arrives after the list has moved is still shown', async () => {
    network(success)
    let refuse: (e: Error) => void = () => {}
    vi.mocked(apiClient.getRaiseDisputeTx).mockImplementationOnce(() => new Promise((_, rej) => (refuse = rej)) as never)
    mountPage([makeOrder()])
    await press()
    await setList([makeOrder({ status: 'RELEASED' })])
    await screen.findByText('RELEASED')
    await act(async () => {
      refuse(new Error(REFUSAL))
    })
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    expect(textsOf()[0]).toContain(REFUSAL)
  })

  it('two not-confirmed notes of two orders both stay', async () => {
    network(notFound)
    vi.mocked(apiClient.getOrder).mockImplementation((async (_c: unknown, id: string) => (id === 'order-1' ? A() : B())) as never)
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    await pressNth(1)
    await waitFor(() => expect(textsOf()).toHaveLength(2))
    expect(textsOf().filter((t) => t?.includes('has not been confirmed yet'))).toHaveLength(2)
  })

  it('a new press on one order removes only its own refusal, the other order keeps its refusal', async () => {
    network(success)
    vi.mocked(apiClient.getRaiseDisputeTx).mockRejectedValue(new Error(REFUSAL))
    mountPage([A(), B()])
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    await pressNth(1)
    await waitFor(() => expect(textsOf()).toHaveLength(2))
    vi.mocked(apiClient.getRaiseDisputeTx).mockImplementationOnce(() => new Promise(() => {}))
    await pressNth(0)
    await waitFor(() => expect(textsOf()).toHaveLength(1))
    expect(textsOf()[0]).toContain('Order #RDER-2')
  })
})
