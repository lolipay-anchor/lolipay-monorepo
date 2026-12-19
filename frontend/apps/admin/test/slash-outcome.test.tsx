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
const UNCONFIRMED_NOTE =
  "2 USDC sent, but not confirmed yet. It can still go through for up to 5 minutes. Before it, 0.00 USDC had been recovered. Note that figure, because reloading removes this message. After 5 minutes, reload this page. If the recovered figure is higher, a recovery went through, and any amount you type is paid on top of it. If it is the same, this page has seen no new recovery."
const T2 =
  'The network did not take this transaction yet. This can happen while an earlier one from this wallet is still being processed. Wait 5 minutes, reload this page and check what has changed before you try again.'
const T3 =
  'The network rejected this transaction, so it moved no USDC and changed nothing on this trade. Reload this page and check what has changed before you try once more. If it is rejected again, do not press again until you have checked two things: your wallet signs with the address you signed in with, and that address has enough XLM for the fee. If both are right, report this message.'
const amt = () => (screen.getByTestId('slash-amount') as HTMLInputElement).value
const btn = (id: string) => screen.getByTestId(id) as HTMLButtonElement
const type = (v: string) => fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: v } })
const settle = (ms = 80) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const mountSlash = (submit: () => Promise<unknown>) =>
  render(<TestProviders kit={fakeKit}><SlashAction order={B} onSlashed={vi.fn()} submitFn={submit} /></TestProviders>)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' } as never)
})

it('an unknown outcome clears the amount, shows the note and does not lock Recover', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.reject(new OutcomeUnknown()))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByTestId('slash-unconfirmed').textContent).toBe(UNCONFIRMED_NOTE))
  expect(amt()).toBe('')
  type('20000000')
  expect(btn('slash-submit').disabled).toBe(false)
  expect(screen.getByTestId('slash-unconfirmed')).toBeTruthy()
})

it.each([
  ['an UNCONFIRMED result', { status: 'UNCONFIRMED' }],
  ['an empty result', {}],
  ['a result that is only PENDING', { status: 'PENDING' }],
])('%s is unknown: the note shows and nothing says confirmed', async (_n, result) => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.resolve(result))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByTestId('slash-unconfirmed').textContent).toBe(UNCONFIRMED_NOTE))
  expect(screen.queryByTestId('slash-confirmed')).toBeNull()
})

it('a moved figure without SUCCESS never says confirmed', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('20000000'))
  mountSlash(() => Promise.reject(new OutcomeUnknown()))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByTestId('slash-unconfirmed')).toBeTruthy())
  await settle(150)
  expect(screen.queryByTestId('slash-confirmed')).toBeNull()
})

it('SUCCESS is the only result that says confirmed', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  mountSlash(() => Promise.resolve({ status: 'SUCCESS' }))
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByTestId('slash-confirmed').textContent).toContain('The user was paid 2 USDC'))
  expect(screen.queryByTestId('slash-unconfirmed')).toBeNull()
})

it.each([
  ['text 1, the server refusing a changed figure', 'Nothing was sent this time, because the recovered figure on the chain was not the one this page showed. This is usually because an earlier recovery went through. If the amount field is empty now, the figure below is the new one. Check it before you type again. If your amount is still there, this page has not read the new figure yet. Reload it before you try again.', 'build'],
  ['text 2, TRY_AGAIN_LATER', T2, 'submit'],
  ['text 3, ERROR', T3, 'submit'],
])('a second press that ends in %s keeps the unconfirmed note on screen and prints the message', async (_n, message, where) => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('10000000'))
  const submit = vi.fn()
  submit.mockRejectedValueOnce(new OutcomeUnknown())
  if (where === 'submit') submit.mockRejectedValueOnce(new Error(message))
  else vi.mocked(api.getSlashTx).mockResolvedValueOnce({ xdr: 'X', networkPassphrase: 'N' } as never).mockRejectedValueOnce(new Error(message))
  mountSlash(submit)
  await settle()
  type('20000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByTestId('slash-unconfirmed')).toBeTruthy())
  type('10000000')
  fireEvent.click(btn('slash-submit'))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message))
  expect(screen.getByTestId('slash-unconfirmed').textContent).toBe(UNCONFIRMED_NOTE)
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
  ['an unknown outcome', () => Promise.reject(new OutcomeUnknown())],
  ['an UNCONFIRMED result', () => Promise.resolve({ status: 'UNCONFIRMED' })],
  ['an empty result', () => Promise.resolve({})],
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
