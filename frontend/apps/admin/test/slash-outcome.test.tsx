import * as React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('@lolipay/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lolipay/api-client')>()),
  getSlashTx: vi.fn(),
  getSlashState: vi.fn(),
  getResolveTx: vi.fn(),
}))

import * as api from '@lolipay/api-client'
import { SlashAction, ResolveActions, OutcomeUnknown } from '@/app/orders/page'
import type { Order } from '@lolipay/api-client'

type SlashState = Awaited<ReturnType<typeof api.getSlashState>>

const B = {
  id: 'o1', trade_id: 't1', user_address: 'GUSER', lp_wallet: 'GLP', rail: 'BANK', flow: 'TOP_UP',
  usdc_amount: '50000000', fiat_amount: '82500', fiat_currency: 'IDR', rate_snapshot: '16500',
  pay_deadline: 1, confirm_deadline: 2, dispute_deadline: 3, created_at: '2026-12-19T07:00:00Z',
  expires_at: '2026-12-19T07:00:00Z', settled_at: '2026-12-19T08:00:00Z', settled_status: 'REFUNDED',
  status: 'REFUNDED', resolution: 'released', dispute_at: '2026-12-19T09:00:00Z', dispute_by: null,
} as unknown as Order
const st = (recovered = '0') => ({
  trade_amount: '50000000', recovered, remaining: String(50000000 - Number(recovered)),
  slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: true,
}) as unknown as SlashState
const nowS = () => Math.floor(Date.now() / 1000)
const UNCONFIRMED_NOTE =
  'Sent, but not confirmed yet. It can still go through for up to 5 minutes. Do not send it again now. Wait 5 minutes, reload this page and check how much has been recovered.'
const amt = () => (screen.getByTestId('slash-amount') as HTMLInputElement).value
const btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement
const type = (v: string) => fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: v } })
const settle = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const mountSlash = (submit: () => Promise<unknown>) =>
  render(<TestProviders kit={fakeKit}><SlashAction order={B} onSlashed={vi.fn()} submitFn={submit} pollMs={20} /></TestProviders>)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
})

it('an unknown outcome clears the amount and blocks Recover while the figure has not moved', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.reject(new OutcomeUnknown(nowS() + 300)))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await settle()
  const reads = vi.mocked(api.getSlashState).mock.calls.length
  await settle(120)
  expect(amt()).toBe('')
  expect(screen.getByTestId('slash-unconfirmed').textContent).toBe(UNCONFIRMED_NOTE)
  expect(btn('slash-submit').disabled).toBe(true)
  expect(btn('slash-fill').disabled).toBe(true)
  type('20000000')
  expect(btn('slash-submit').disabled).toBe(true)
  expect(vi.mocked(api.getSlashState).mock.calls.length).toBeGreaterThan(reads)
})

it('an UNCONFIRMED result gets the same lock and the same sentence', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.resolve({ status: 'UNCONFIRMED', maxTime: nowS() + 300 }))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await settle()
  expect(screen.getByTestId('slash-unconfirmed').textContent).toBe(UNCONFIRMED_NOTE)
  expect(screen.queryByTestId('slash-confirmed')).toBeNull()
  expect(btn('slash-submit').disabled).toBe(true)
})

it('the lock lifts into the confirmed note when the recovered figure moves', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('20000000'))
  mountSlash(() => Promise.reject(new OutcomeUnknown(nowS() + 300)))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.queryByTestId('slash-confirmed')).toBeTruthy())
  expect(screen.queryByTestId('slash-unconfirmed')).toBeNull()
  expect(screen.getByTestId('slash-confirmed').textContent).toContain('The user was paid 2 USDC')
})

it('the lock lifts when a read after the transaction expiry shows no change', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.reject(new OutcomeUnknown(nowS() - 100)))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.queryByTestId('slash-busy')).toBeNull())
  await waitFor(() => expect(screen.queryByTestId('slash-unconfirmed')).toBeNull())
  type('20000000')
  expect(btn('slash-submit').disabled).toBe(false)
})

it('the lock stays when the figure cannot be read, even after the expiry', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockRejectedValue(new Error('rpc down'))
  mountSlash(() => Promise.reject(new OutcomeUnknown(nowS() - 100)))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.queryByTestId('slash-unconfirmed')).toBeTruthy())
  await settle(200)
  expect(screen.getByTestId('slash-unconfirmed')).toBeTruthy()
  expect(btn('slash-submit').disabled).toBe(true)
})

it('a plain failure keeps the amount, shows the error and takes no lock', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  const failed = 'The transaction failed on the network. It moved no USDC and changed nothing on this trade.'
  mountSlash(() => Promise.reject(new Error(failed)))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await settle()
  expect(screen.getByRole('alert').textContent).toBe(failed)
  expect(amt()).toBe('20000000')
  expect(screen.queryByTestId('slash-unconfirmed')).toBeNull()
})

it('the recovered figure shows a recovery under one cent', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('5'))
  mountSlash(() => Promise.resolve({ status: 'SUCCESS' }))
  await settle()
  expect(screen.getByTestId('slash-state').textContent).toContain('0.0000005 of 5.00 USDC already recovered')
})

const resolveOrder = { ...B, status: 'DISPUTED', settled_at: null, settled_status: null, resolution: null, dispute_by: 'user' } as unknown as Order
const RESOLVE_NOTE =
  'Sent, but not confirmed yet. It can still go through for up to 5 minutes. Do not decide again now. Wait 5 minutes and reload this page to see whether the decision was recorded.'

it.each([
  ['an unknown outcome', () => Promise.reject(new OutcomeUnknown(nowS() + 300))],
  ['an UNCONFIRMED result', () => Promise.resolve({ status: 'UNCONFIRMED' })],
])('a verdict with %s shows its own message, disables both buttons and does not call onResolved', async (_n, submit) => {
  vi.mocked(api.getResolveTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
  const onResolved = vi.fn()
  render(<TestProviders kit={fakeKit}><ResolveActions order={resolveOrder} onResolved={onResolved} submitFn={submit} /></TestProviders>)
  fireEvent.click(btn('resolve-release'))
  await settle()
  expect(screen.getByTestId('resolve-unconfirmed').textContent).toBe(RESOLVE_NOTE)
  expect(btn('resolve-release').disabled).toBe(true)
  expect(btn('resolve-refund').disabled).toBe(true)
  expect(onResolved).not.toHaveBeenCalled()
})

it('a confirmed verdict calls onResolved and shows no message', async () => {
  vi.mocked(api.getResolveTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
  const onResolved = vi.fn()
  render(<TestProviders kit={fakeKit}><ResolveActions order={resolveOrder} onResolved={onResolved} submitFn={() => Promise.resolve({ status: 'SUCCESS' })} /></TestProviders>)
  fireEvent.click(btn('resolve-release'))
  await settle()
  expect(onResolved).toHaveBeenCalledTimes(1)
  expect(screen.queryByTestId('resolve-unconfirmed')).toBeNull()
})
