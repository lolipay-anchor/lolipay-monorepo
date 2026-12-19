import * as React from 'react'
import { render, screen, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { TestProviders } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, AT_DIDIT, REFUSED, ACCEPTED, provider, T0 } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const { NotReceivingReason } = await import('@/components/NotReceivingReason')

const HEAD = 'Orders are not sent to you until your identity check passes.'
const FINISH = 'Finish it in the list below.'
const STALE =
  'Orders are paused because this app has not checked in recently. Keep it open in a browser tab with a working connection.'

function mount(extra: Parameters<typeof provider>[0] = {}) {
  return render(
    <TestProviders>
      <NotReceivingReason me={provider(extra)} />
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

  it('identity refused: the sentence without the pointer', async () => {
    mockRequest.mockImplementation(async () => REFUSED)
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(HEAD))
  })

  it('identity not passed while the status is not known: the sentence without the pointer, never a pointer to nothing', async () => {
    mockRequest.mockImplementation(async () => {
      throw new Error('down')
    })
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(HEAD))
  })

  it('accepted at /customer while not accepted by the server: still the identity sentence, with the pointer', async () => {
    mockRequest.mockImplementation(async () => ACCEPTED)
    mount({ identityAccepted: false })
    await waitFor(() => expect(reason()).toBe(`${HEAD} ${FINISH}`))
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
})
