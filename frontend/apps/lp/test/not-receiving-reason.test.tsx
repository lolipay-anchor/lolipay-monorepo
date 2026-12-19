import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, AT_DIDIT, WAITING, REFUSED, ACCEPTED, provider } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const { NotReceivingReason, OnlineLabel } = await import('@/components/NotReceivingReason')

const HEAD = 'Orders are not sent to you until your identity check passes.'
const FINISH = 'Finish it in the list below.'
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'

const READY = { staked: '500000000', unbonding: '0', unbond_available_at: 0, min_stake: '100000000', eligible: true }
const LOW = { staked: '0', unbonding: '0', unbond_available_at: 0, min_stake: '5000000000', eligible: false }
const BANK = { id: 'pm-1', lpId: 'lp-1', rail: 'BANK' as const, label: 'BCA', details: '1234567890', currency: 'IDR', active: true }

function mount(extra: Parameters<typeof provider>[0] = {}, eligibility: unknown = READY, eligibilityFailed = false) {
  return render(
    <TestProviders>
      <NotReceivingReason me={provider({ paymentMethods: [BANK], ...extra })} eligibility={(eligibility ?? undefined) as never} eligibilityFailed={eligibilityFailed} />
    </TestProviders>,
  )
}

const reason = () => screen.queryByTestId('not-receiving-reason')?.textContent ?? null

describe('the line under "Online, not receiving orders" names the real reason', () => {
  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    mockRequest.mockImplementation(async () => NOT_STARTED)
  })

  it('identity not passed and not started: the sentence with the pointer to the list', async () => {
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(`${HEAD} ${FINISH}`))
  })

  it('identity not passed and open at Didit: the sentence with the pointer', async () => {
    mockRequest.mockImplementation(async () => AT_DIDIT)
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(`${HEAD} ${FINISH}`))
  })

  it('identity refused: the refusal sentence, with no pointer to a list that offers nothing', async () => {
    mockRequest.mockImplementation(async () => REFUSED)
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe('Orders are not sent to you because your identity check was refused. An order that was not confirmed as locked yet is cancelled. For your open orders, see the Assign tab. An order in a dispute is not listed there.'))
  })

  it('waiting for a result with no link: the sentence without the pointer', async () => {
    mockRequest.mockImplementation(async () => WAITING)
    mount({ identityAccepted: false })
    await waitFor(() => expect(mockRequest).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(reason()).toBe(HEAD)
  })

  it('identity not passed while the status is not known: the sentence without the pointer, never a pointer to nothing', async () => {
    mockRequest.mockImplementation(async () => {
      throw new Error('down')
    })
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(HEAD))
  })

  it('accepted at /customer while not accepted by the server: the waiting sentence, not an instruction to finish', async () => {
    mockRequest.mockImplementation(async () => ACCEPTED)
    mount({ identityAccepted: false })
    await waitFor(() =>
      expect(reason()).toBe(
        'This page is waiting for the server to confirm that your identity check counts for this provider wallet. See the list below.',
      ),
    )
  })

  it('stake under the minimum: names the minimum and the Stake tab', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString() }, LOW)
    await waitFor(() =>
      expect(reason()).toBe('Orders are not sent to you while less than 500.00 USDC is staked. Stake more on the Stake tab.'),
    )
  })

  it('no active bank method: names the Rails tab', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString(), paymentMethods: [] })
    await waitFor(() =>
      expect(reason()).toBe(
        'Orders are not sent to you while you have no active bank payment method. Add one, or switch one back on, on the Rails tab.',
      ),
    )
  })

  it('stake and bank both missing: the stake line first', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString(), paymentMethods: [] }, LOW)
    await waitFor(() => expect(reason()).toContain('less than 500.00 USDC'))
  })

  it('stake not readable: the cannot-tell line; while still loading: nothing', async () => {
    const view = mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString() }, null, true)
    await waitFor(() =>
      expect(reason()).toBe(
        'Your stake could not be read, so this page cannot tell whether orders are sent to you. Reload this page to try again.',
      ),
    )
    view.unmount()
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString() }, null, false)
    await new Promise((r) => setTimeout(r, 20))
    expect(reason()).toBeNull()
  })

  it('a stale heartbeat comes before the stake line', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date(Date.now() - 600_000).toISOString() }, LOW)
    await waitFor(() => expect(reason()).toBe(STALE))
  })

  it('field missing: never blames identity', async () => {
    mount()
    await new Promise((r) => setTimeout(r, 20))
    expect(reason()).not.toContain('identity')
  })

  it('identity passed and the heartbeat stale: the heartbeat sentence', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date(Date.now() - 600_000).toISOString() })
    await waitFor(() => expect(reason()).toBe(STALE))
  })

  it('identity not passed wins over a stale heartbeat', async () => {
    mount({ identityAccepted: false, lastHeartbeatAt: new Date(Date.now() - 600_000).toISOString() })
    await waitFor(() => expect(reason()).toContain(HEAD))
    expect(reason()).not.toContain('checked in')
  })

  it('identity passed and the heartbeat fresh: no sentence of its own', async () => {
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString() })
    await new Promise((r) => setTimeout(r, 20))
    expect(reason()).toBeNull()
  })

  it('does not say the app has not checked in when check-ins are landing and only the status read is old', async () => {
    queryClient.setQueryData(['lpMe'], provider({ identityAccepted: true }), { updatedAt: Date.now() - 300_000 })
    mount({ identityAccepted: true, lastHeartbeatAt: new Date().toISOString() })
    await new Promise((r) => setTimeout(r, 30))
    expect(reason() ?? '').not.toContain('checked in recently')
  })
})

describe('status not confirmed', () => {
  const OLD = 300_000
  const UNCONFIRMED =
    'This page could not check whether orders can be sent to you. New orders may still arrive, so look at the Assign tab. This page tries again by itself.'
  const STAKE_UNREADABLE =
    'Your stake could not be read, so this page cannot tell whether orders are sent to you. Reload this page to try again.'

  function Both({ extra, eligibility, failed }: { extra: Parameters<typeof provider>[0]; eligibility: unknown; failed: boolean }) {
    const me = provider({ paymentMethods: [BANK], online: true, matchable: false, ...extra })
    return (
      <TestProviders>
        <div data-testid="heading">
          <OnlineLabel me={me} matchable={false} eligibility={(eligibility ?? undefined) as never} eligibilityFailed={failed} />
        </div>
        <NotReceivingReason me={me} eligibility={(eligibility ?? undefined) as never} eligibilityFailed={failed} />
      </TestProviders>
    )
  }
  const heading = () => screen.getByTestId('heading').textContent
  const now = () => new Date().toISOString()

  beforeEach(() => {
    queryClient.clear()
    vi.clearAllMocks()
    mockRequest.mockImplementation(async () => NOT_STARTED)
  })

  function seed(status: 'ok' | 'failed') {
    queryClient.setQueryData(['lpMe'], provider({}), { updatedAt: Date.now() - OLD })
    if (status === 'failed') {
      const q = queryClient.getQueryCache().find({ queryKey: ['lpMe'] })!
      q.setState({ ...q.state, status: 'error', error: new Error('down'), fetchStatus: 'idle' })
    }
  }

  it('check-ins good, status old, last read failed: new heading and the sentence', async () => {
    seed('failed')
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: true }} eligibility={READY} failed={false} />)
    await waitFor(() => expect(heading()).toBe('Online — status not confirmed'))
    expect(reason()).toBe(UNCONFIRMED)
  })

  it('check-ins good, status old, last read did not fail: heading only', async () => {
    seed('ok')
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: true }} eligibility={READY} failed={false} />)
    await waitFor(() => expect(heading()).toBe('Online — status not confirmed'))
    expect(reason()).toBeNull()
  })

  it('a fresh status that says not matchable never shows the new heading', async () => {
    queryClient.setQueryData(['lpMe'], provider({}))
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: true }} eligibility={READY} failed={false} />)
    await new Promise((r) => setTimeout(r, 30))
    expect(heading()).toBe('Online — not receiving orders')
  })

  it('own check-ins failing: old heading and the check-in sentence', async () => {
    seed('failed')
    render(<Both extra={{ lastHeartbeatAt: null, identityAccepted: true }} eligibility={READY} failed={false} />)
    await waitFor(() => expect(reason()).toBe(STALE))
    expect(heading()).toBe('Online — not receiving orders')
  })

  it('identity not passed: old heading even when the status is old', async () => {
    seed('failed')
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: false }} eligibility={READY} failed={false} />)
    await waitFor(() => expect(reason()).toContain(HEAD))
    expect(heading()).toBe('Online — not receiving orders')
  })

  it('stake known to be short: old heading', async () => {
    seed('failed')
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: true }} eligibility={LOW} failed={false} />)
    await waitFor(() => expect(reason()).toContain('less than'))
    expect(heading()).toBe('Online — not receiving orders')
  })

  it('stake unreadable: the new heading with the stake sentence', async () => {
    queryClient.setQueryData(['lpMe'], provider({}))
    render(<Both extra={{ lastHeartbeatAt: now(), identityAccepted: true }} eligibility={null} failed={true} />)
    await waitFor(() => expect(heading()).toBe('Online — status not confirmed'))
    expect(reason()).toBe(STAKE_UNREADABLE)
  })
})
