import * as React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))

const mockPostDispute = vi.hoisted(() => vi.fn())
vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return { ...actual, postDispute: mockPostDispute }
})

const { DisputeForm } = await import('@/components/DisputeForm')
const tx = { xdr: 'AAAA', networkPassphrase: 'Test SDF Network ; September 2015' }

const onGone = vi.fn()

function fill(phaseKey: string, submitFn: () => Promise<unknown>, onSubmitted = vi.fn(), currentKey: { current: string | null } = { current: phaseKey }) {
  const view = render(
    <TestProviders>
      <DisputeForm orderId="ord-d1" flow="WITHDRAW" open onClose={vi.fn()} onSubmitted={onSubmitted} phaseKey={phaseKey} currentKey={currentKey} onGone={onGone} submitFn={submitFn} />
    </TestProviders>,
  )
  fireEvent.click(screen.getByTestId('dispute-reason-PAYMENT_NOT_RECEIVED'))
  fireEvent.change(screen.getByTestId('dispute-note'), { target: { value: 'never arrived' } })
  fireEvent.click(screen.getByTestId('dispute-submit'))
  return view
}

describe('DisputeForm: no signature for a dispute the order has moved past', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fakeKit.signTransaction.mockImplementation(async () => ({ signedTxXdr: 'SIGNED_XDR' }))
  })

  it('the reply says the order is already settled: the wallet is not asked and nothing is sent', async () => {
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'RELEASED', dispute_at: '2026-12-20T00:00:00Z' }, dispute_tx: tx })
    const submitFn = vi.fn()
    const onSubmitted = vi.fn()
    fill('open:', submitFn, onSubmitted)
    await waitFor(() => expect(mockPostDispute).toHaveBeenCalledTimes(1))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(fakeKit.signTransaction).not.toHaveBeenCalled()
    expect(submitFn).not.toHaveBeenCalled()
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/^This order has changed since the page last refreshed\. A dispute was opened on it, by an earlier try of yours or by someone else, and it has been decided\. Your wallet was not asked to sign, and this try did not open a dispute\. This form closes when the page shows the new status\. If that takes more than a minute, copy your text and reload the page\.$/)
    expect(screen.getByTestId('dispute-note')).toHaveValue('never arrived')
    expect(onGone).toHaveBeenCalledTimes(1)
  })

  it('the reply is settled without a dispute_at: the first form text', async () => {
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'RELEASED', dispute_at: null }, dispute_tx: tx })
    fill('open:', vi.fn())
    await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('alert')).toHaveTextContent(/^This order has changed since the page last refreshed\. Your wallet was not asked to sign/)
  })

  it('the phase changes while the wallet is open: nothing is sent', async () => {
    let release: (v: { signedTxXdr: string }) => void = () => {}
    fakeKit.signTransaction.mockImplementation(() => new Promise((r) => (release = r)))
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_at: null }, dispute_tx: tx })
    const submitFn = vi.fn()
    const currentKey = { current: 'open:' as string | null }
    fill('open:', submitFn, vi.fn(), currentKey)
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    currentKey.current = 'settled:2026-12-20T00:00:00Z'
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(submitFn).not.toHaveBeenCalled()
    expect(onGone).toHaveBeenCalledTimes(1)
  })

  it('settled to settled with a new dispute_at while the wallet is open: nothing is sent', async () => {
    let release: (v: { signedTxXdr: string }) => void = () => {}
    fakeKit.signTransaction.mockImplementation(() => new Promise((r) => (release = r)))
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'RELEASED', dispute_at: null }, dispute_tx: tx })
    const submitFn = vi.fn()
    const currentKey = { current: 'settled:' as string | null }
    fill('settled:', submitFn, vi.fn(), currentKey)
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    currentKey.current = 'settled:2026-12-20T00:10:00Z'
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(submitFn).not.toHaveBeenCalled()
    expect(onGone).toHaveBeenCalledTimes(1)
  })

  it('the page is removed during the prompt and the phase is the same: it is sent once', async () => {
    let release: (v: { signedTxXdr: string }) => void = () => {}
    fakeKit.signTransaction.mockImplementation(() => new Promise((r) => (release = r)))
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_at: null }, dispute_tx: tx })
    const submitFn = vi.fn(async () => ({ status: 'SUCCESS' }))
    const view = fill('open:', submitFn)
    await waitFor(() => expect(fakeKit.signTransaction).toHaveBeenCalled())
    view.unmount()
    await act(async () => {
      release({ signedTxXdr: 'SIGNED_XDR' })
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(submitFn).toHaveBeenCalledTimes(1)
    expect(onGone).not.toHaveBeenCalled()
  })

  it('a normal dispute goes through, also when postDispute changed dispute_by', async () => {
    mockPostDispute.mockResolvedValue({ order: { id: 'ord-d1', status: 'FIAT_PAID', dispute_by: 'user', dispute_at: null }, dispute_tx: tx })
    const submitFn = vi.fn(async () => ({ status: 'SUCCESS' }))
    const onSubmitted = vi.fn()
    fill('open:', submitFn, onSubmitted)
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1))
    expect(submitFn).toHaveBeenCalledTimes(1)
    expect(onGone).not.toHaveBeenCalled()
  })
})
