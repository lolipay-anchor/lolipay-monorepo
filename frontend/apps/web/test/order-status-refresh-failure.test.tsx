import * as React from 'react'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { makeFakeSocket } from './realtime-helpers'
import { queryClient } from '@/app/providers'
import { formatIDR } from '@/lib/money'
import type { Order } from '@lolipay/api-client'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

let lastSocket: ReturnType<typeof makeFakeSocket>
const mockIo = vi.hoisted(() => vi.fn())
vi.mock('socket.io-client', () => ({ io: mockIo }))
const mockGetOrder = vi.hoisted(() => vi.fn())

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, getOrder: mockGetOrder }
})

const { OrderStatus } = await import('@/components/OrderStatus')
const { ApiError } = await import('@lolipay/api-client')

const ORDER: Order = {
  id: 'ord-rf-1',
  trade_id: 'tr-1',
  user_address: 'GDXXX',
  lp_wallet: 'GDYYY',
  flow: 'WITHDRAW',
  rail: 'BANK',
  usdc_amount: '1000000000',
  fiat_amount: '1600000',
  fiat_currency: 'IDR',
  rate_snapshot: '16000',
  platform_fee_bps: 30,
  lp_fee_bps: 120,
  status: 'FIAT_PAID',
  pay_deadline: Math.floor(Date.now() / 1000) + 3600,
  confirm_deadline: Math.floor(Date.now() / 1000) + 7200,
  refund_opens_at: Math.floor(Date.now() / 1000) + 7200,
  dispute_deadline: Math.floor(Date.now() / 1000) + 86400,
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  created_at: new Date().toISOString(),
}

const NOW = Math.floor(Date.now() / 1000)
const REFRESH_NOTICE = /could not refresh this order/i

function mount() {
  render(
    <TestProviders kit={fakeKit}>
      <OrderStatus id="ord-rf-1" />
    </TestProviders>,
  )
}

function pollAgain() {
  lastSocket.__trigger('order:update', { id: 'ord-rf-1', status: 'FIAT_PAID', flow: 'WITHDRAW', updated_at: new Date().toISOString() })
}

describe('OrderStatus: a failed refresh', () => {
  beforeEach(() => {
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    sessionStorage.setItem('lp_addr', 'GDXXX')
    queryClient.clear()
    mockIo.mockReset()
    mockGetOrder.mockReset()
    lastSocket = makeFakeSocket()
    mockIo.mockImplementation(() => lastSocket)
  })

  it('keeps the page and the typed dispute reason when one refresh fails, and says so', async () => {
    mockGetOrder.mockResolvedValueOnce(ORDER)
    mount()
    fireEvent.click(await screen.findByTestId('open-dispute'))
    const reason = await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED')
    fireEvent.click(reason)
    fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'I paid at 09:12' } })
    expect(reason.getAttribute('aria-pressed')).toBe('true')

    mockGetOrder.mockRejectedValueOnce(new Error('network down'))
    pollAgain()

    await waitFor(() => expect(screen.getByText(REFRESH_NOTICE)).toBeTruthy())
    expect(screen.getByTestId('refresh-failed').textContent).toBe('We could not refresh this order. What you see may be out of date.')
    expect(screen.queryByText('network down')).toBeNull()
    expect(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED').getAttribute('aria-pressed')).toBe('true')
    expect((screen.getByTestId('dispute-note') as HTMLTextAreaElement).value).toBe('I paid at 09:12')
  })

  it('drops the notice when the next refresh succeeds', async () => {
    mockGetOrder.mockResolvedValueOnce(ORDER)
    mount()
    await screen.findByTestId('open-dispute')
    mockGetOrder.mockRejectedValueOnce(new Error('network down'))
    pollAgain()
    await screen.findByText(REFRESH_NOTICE)
    mockGetOrder.mockResolvedValueOnce(ORDER)
    pollAgain()
    await waitFor(() => expect(screen.queryByText(REFRESH_NOTICE)).toBeNull())
  })

  it('shows the error screen when the first load fails', async () => {
    mockGetOrder.mockRejectedValueOnce(new Error('network down'))
    mount()
    expect(await screen.findByText('network down')).toBeTruthy()
    expect(screen.queryByText(REFRESH_NOTICE)).toBeNull()
  })

  it.each([401, 403])('a %i on a later refresh is not a failed refresh: the page is replaced by the error', async (status) => {
    mockGetOrder.mockResolvedValueOnce(ORDER)
    mount()
    await screen.findByTestId('open-dispute')
    mockGetOrder.mockRejectedValueOnce(new ApiError(status, 'not allowed'))
    pollAgain()
    expect(await screen.findByText('not allowed')).toBeTruthy()
    expect(screen.queryByTestId('open-dispute')).toBeNull()
    expect(screen.queryByText(REFRESH_NOTICE)).toBeNull()
  })

  describe('on a FUNDED top-up with the account shown', () => {
    const TOP_UP = {
      ...ORDER,
      flow: 'TOP_UP',
      status: 'FUNDED',
      payment_instructions: '1234567890',
      payment_institution: 'BCA',
    } as Order
    const DANGER = /do not send the rupiah yet/i

    const pollTopUp = () =>
      lastSocket.__trigger('order:update', { id: 'ord-rf-1', status: 'FUNDED', flow: 'TOP_UP', updated_at: new Date().toISOString() })

    it('shows the stronger text instead of the general line, and keeps the account', async () => {
      mockGetOrder.mockResolvedValueOnce(TOP_UP)
      mount()
      await screen.findByText('1234567890')
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollTopUp()
      const danger = await screen.findByText(DANGER)
      expect(danger.parentElement?.textContent).toContain('We could not refresh this order, so it may have changed.')
      expect(danger.parentElement?.textContent).toContain('keep your receipt')
      expect(screen.queryByTestId('refresh-failed')).toBeNull()
      expect(screen.getByText('1234567890')).toBeTruthy()
      expect(screen.getByText(/Send exactly/)).toBeTruthy()
    })

    it('shows it while the browser is offline and no error is set, and drops it when back online', async () => {
      mockGetOrder.mockResolvedValue(TOP_UP)
      mount()
      await screen.findByText('1234567890')
      act(() => onlineManager.setOnline(false))
      try {
        pollTopUp()
        await screen.findByText(DANGER)
        expect(screen.getByText('1234567890')).toBeTruthy()
      } finally {
        act(() => onlineManager.setOnline(true))
      }
      await waitFor(() => expect(screen.queryByText(DANGER)).toBeNull())
    })

    it('with no account shown there is no card to hold it, so the general line stays', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...TOP_UP, payment_instructions: undefined, payment_instructions_withheld: 'kyc_required' })
      mount()
      await screen.findByText(/identity check is complete/)
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollTopUp()
      await screen.findByTestId('refresh-failed')
      expect(screen.queryByText(DANGER)).toBeNull()
    })

    it.each([
      ['before the refund opens', 7200],
      ['after the refund opens', -60],
    ])('after the payment window, %s, the card tells what the page does not know', async (_name, refundIn) => {
      const nowS = Math.floor(Date.now() / 1000)
      mockGetOrder.mockResolvedValueOnce({
        ...TOP_UP,
        pay_deadline: nowS - 120,
        refund_opens_at: nowS + refundIn,
        confirm_deadline: nowS + refundIn,
      })
      mount()
      await screen.findByText(/Payment window closed/)
      expect(screen.getByText(/Funds locked in escrow/)).toBeTruthy()
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollTopUp()
      await screen.findByTestId('refresh-failed')
      expect(screen.getByText('When this page last refreshed, this order was not marked as paid. This page tries again by itself while it is open.')).toBeTruthy()
      expect(screen.getByText(/Do not send it again, and keep your receipt\. Once this page refreshes, it shows what happened to the order\. If the USDC went back to the provider, you can open a dispute from this page, but only for a limited time\. If the page still does not refresh, try another connection or write to support@lolipay\.app\./)).toBeTruthy()
      expect(screen.queryByText(/Your USDC has not moved/)).toBeNull()
      expect(screen.queryByText(/stay on this page/)).toBeNull()
      expect(screen.queryByText(/Can still be confirmed for/)).toBeNull()
      expect(screen.queryByText(/Funds locked in escrow/)).toBeNull()
      expect(screen.getByText('1234567890')).toBeTruthy()
      expect(screen.getByText('Do not start a transfer now.')).toBeTruthy()
    })

    it('hides the escrow card while the page cannot refresh, for a withdrawal too, and shows it again after a good refresh', async () => {
      mockGetOrder.mockResolvedValueOnce(ORDER)
      mount()
      await screen.findByText(/Funds locked in escrow/)
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollAgain()
      await screen.findByTestId('refresh-failed')
      expect(screen.queryByText(/Funds locked in escrow/)).toBeNull()
      mockGetOrder.mockResolvedValueOnce(ORDER)
      pollAgain()
      await screen.findByText(/Funds locked in escrow/)
    })

    it('does not say funds are locked on a dispute decided after settlement, but does before', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...ORDER, status: 'DISPUTED', settled_at: new Date().toISOString() } as Order)
      mount()
      await screen.findByText(/Dispute open/)
      expect(screen.queryByText(/Funds locked in escrow/)).toBeNull()
    })

    it('says funds are locked on a dispute that was not settled', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...ORDER, status: 'DISPUTED' } as Order)
      mount()
      await screen.findByText(/Dispute open/)
      expect(screen.getByText(/Funds locked in escrow/)).toBeTruthy()
    })

    it('another state shows only the general line', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...TOP_UP, status: 'FIAT_PAID' })
      mount()
      await screen.findByTestId('open-dispute')
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollAgain()
      await screen.findByTestId('refresh-failed')
      expect(screen.queryByText(DANGER)).toBeNull()
    })
  })

  describe('what the page can and cannot know', () => {
    const TOP = {
      ...ORDER,
      flow: 'TOP_UP',
      status: 'FUNDED',
      payment_instructions: '1234567890',
      payment_institution: 'BCA',
    } as Order
    const DANGER = /do not send the rupiah yet/i
    const hang = () => mockGetOrder.mockReturnValue(new Promise(() => {}))
    const seed = (o: Order, ageMs: number) =>
      queryClient.setQueryData(['order', 'ord-rf-1'], o, { updatedAt: Date.now() - ageMs })

    it('keeps the escrow card on a finished order when one refresh fails', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...TOP, status: 'RELEASED' } as Order)
      mount()
      await screen.findByText(/USDC released from escrow/)
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      queryClient.invalidateQueries({ queryKey: ['order', 'ord-rf-1'] })
      await screen.findByTestId('refresh-failed')
      expect(screen.getByText(/USDC released from escrow/)).toBeTruthy()
    })

    it('the amber box is an alert and carries the whole instruction', async () => {
      seed(TOP, 30_000)
      hang()
      mount()
      const box = await screen.findByTestId('stale-do-not-send')
      expect(box.getAttribute('role')).toBe('alert')
      expect(box.textContent).toBe(
        'Do not send the rupiah yet. We could not refresh this order, so it may have changed. This page tries again by itself while it is open. Send only after this message is gone. Already sent it? Do not send it again, and keep your receipt.',
      )
    })

    it('warns when the data is older than 20 seconds and the request has no answer yet', async () => {
      seed(TOP, 30_000)
      hang()
      mount()
      expect(await screen.findByText(DANGER)).toBeTruthy()
      expect(screen.getByText('1234567890')).toBeTruthy()
    })

    it('does not warn while a refresh is in flight on fresh data', async () => {
      seed(TOP, 1_000)
      hang()
      mount()
      await screen.findByText('1234567890')
      await waitFor(() => expect(mockGetOrder).toHaveBeenCalled())
      expect(screen.queryByText(DANGER)).toBeNull()
      expect(screen.queryByTestId('refresh-failed')).toBeNull()
    })

    it('does not warn about a finished order only because it is old', async () => {
      seed({ ...TOP, status: 'RELEASED' } as Order, 600_000)
      hang()
      mount()
      await screen.findByTestId('terminal-panel')
      expect(screen.queryByText(DANGER)).toBeNull()
      expect(screen.queryByTestId('refresh-failed')).toBeNull()
    })

    it('starts warning when the data turns 20 seconds old while the page is open', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      try {
        seed(TOP, 19_000)
        hang()
        mount()
        await act(async () => {})
        expect(screen.queryByText(DANGER)).toBeNull()
        await act(async () => {
          vi.advanceTimersByTime(1_500)
        })
        expect(screen.getByText(DANGER)).toBeTruthy()
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([429, 503])('a %i keeps the page and the typed dispute', async (status) => {
      mockGetOrder.mockResolvedValueOnce(ORDER)
      mount()
      fireEvent.click(await screen.findByTestId('open-dispute'))
      fireEvent.click(await screen.findByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
      fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'typed' } })
      mockGetOrder.mockRejectedValueOnce(new ApiError(status, 'busy'))
      pollAgain()
      await screen.findByText(REFRESH_NOTICE)
      expect(screen.queryByText('busy')).toBeNull()
      expect((screen.getByTestId('dispute-note') as HTMLTextAreaElement).value).toBe('typed')
    })

    it('a withdrawal does not claim the merchant ran out of time while the page cannot refresh', async () => {
      const W = { ...ORDER, status: 'FUNDED', refund_opens_at: NOW - 60, confirm_deadline: NOW - 60 } as Order
      mockGetOrder.mockResolvedValueOnce(W)
      mount()
      await screen.findByText('The merchant did not confirm your payout in time.')
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollAgain()
      await screen.findByTestId('refresh-failed')
      expect(screen.queryByText('The merchant did not confirm your payout in time.')).toBeNull()
      expect(screen.queryByText("Merchant's time is up")).toBeNull()
      expect(screen.queryByText('Refund open')).toBeNull()
      const until = new Date((NOW - 60 + 1) * 1000).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
      })
      expect(
        screen.getByText(
          `When this page last refreshed, the provider had not marked ${formatIDR(1600000)} as sent to your bank. They had until ${until}. If they marked it in time, this page asks you to confirm once it refreshes. Do that only after the rupiah has arrived. If they did not, your USDC can go back to your wallet, or may already be there.`,
        ),
      ).toBeTruthy()
    })

    it('a withdrawal whose time is not over keeps today sentence and card when the page cannot refresh', async () => {
      mockGetOrder.mockResolvedValueOnce({ ...ORDER, status: 'FUNDED' } as Order)
      mount()
      await screen.findByText(/Your USDC is locked\. The provider has not marked/)
      mockGetOrder.mockRejectedValueOnce(new Error('network down'))
      pollAgain()
      await screen.findByTestId('refresh-failed')
      expect(screen.getByText(/Your USDC is locked\. The provider has not marked/)).toBeTruthy()
      expect(screen.queryByText(/When this page last refreshed/)).toBeNull()
      expect(screen.getByText('Merchant pays within')).toBeTruthy()
    })
  })
})

describe('OrderStatus: how often it reads the order', () => {
  beforeEach(() => {
    sessionStorage.setItem('lp_jwt', 'fake-jwt-token')
    queryClient.clear()
    mockIo.mockReset()
    mockGetOrder.mockReset()
    mockIo.mockImplementation(() => makeFakeSocket())
  })

  const intervalFor = async (status: string, settled_at?: string) => {
    mockGetOrder.mockResolvedValue({ ...ORDER, status, settled_at } as Order)
    mount()
    await waitFor(() => expect(mockGetOrder).toHaveBeenCalled())
    const query = queryClient.getQueryCache().find({ queryKey: ['order', 'ord-rf-1'] })!
    const fn = query.observers[0].options.refetchInterval as (q: unknown) => number | false
    return fn({ state: { data: { status } } })
  }

  it('keeps reading an open dispute, slower than a live order', async () => {
    expect(await intervalFor('DISPUTED')).toBe(30_000)
  })

  it('keeps reading a dispute opened after settlement', async () => {
    expect(await intervalFor('DISPUTED', new Date().toISOString())).toBe(30_000)
  })

  it('reads a live order every 5 seconds', async () => {
    expect(await intervalFor('FUNDED')).toBe(5000)
  })

  it.each(['RELEASED', 'REFUNDED', 'CANCELLED', 'EXPIRED'])('stops reading a %s order', async (status) => {
    expect(await intervalFor(status)).toBe(false)
  })

  it.each([
    [60_000, false],
    [120_000, true],
  ])('an open dispute read %i ms ago warns: %s', async (ageMs, warns) => {
    queryClient.setQueryData(['order', 'ord-rf-1'], { ...ORDER, status: 'DISPUTED' }, { updatedAt: Date.now() - ageMs })
    mockGetOrder.mockReturnValue(new Promise(() => {}))
    mount()
    await screen.findByText(/Dispute open/)
    expect(screen.queryByTestId('refresh-failed') !== null).toBe(warns)
  })

  it('reads an open dispute again after 30 seconds and shows the verdict by itself', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      mockGetOrder.mockResolvedValueOnce({ ...ORDER, status: 'DISPUTED' } as Order)
      mockGetOrder.mockResolvedValue({ ...ORDER, status: 'REFUNDED' } as Order)
      mount()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50)
      })
      expect(mockGetOrder).toHaveBeenCalledTimes(1)
      expect(screen.getByText(/Dispute open/)).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(28_900)
      })
      expect(mockGetOrder).toHaveBeenCalledTimes(1)
      expect(screen.queryByText(/Refunded — escrow returned/)).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000)
      })
      expect(mockGetOrder).toHaveBeenCalledTimes(2)
      expect(screen.getByText(/Refunded — escrow returned/)).toBeTruthy()
      expect(screen.queryByText(/Dispute open/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a live order again after 5 seconds on the clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    try {
      mockGetOrder.mockResolvedValue({ ...ORDER, status: 'FUNDED' } as Order)
      mount()
      await act(async () => {})
      expect(mockGetOrder).toHaveBeenCalledTimes(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_500)
      })
      expect(mockGetOrder).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
