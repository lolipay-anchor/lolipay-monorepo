import * as React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('@lolipay/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@lolipay/api-client')>()),
  getSlashTx: vi.fn(),
  getSlashState: vi.fn(),
}))

import * as api from '@lolipay/api-client'
import { SlashAction, OutcomeUnknown } from '@/app/orders/page'
import type { Order } from '@lolipay/api-client'

type SlashState = Awaited<ReturnType<typeof api.getSlashState>>

const B = {
  id: 'o1', trade_id: 't1', user_address: 'GUSER', lp_wallet: 'GLP', rail: 'BANK', flow: 'TOP_UP',
  usdc_amount: '50000000', fiat_amount: '82500', fiat_currency: 'IDR', rate_snapshot: '16500',
  pay_deadline: 1, confirm_deadline: 2, dispute_deadline: 3, created_at: '2026-12-19T07:00:00Z',
  expires_at: '2026-12-19T07:00:00Z', settled_at: '2026-12-19T08:00:00Z', settled_status: 'REFUNDED',
  status: 'REFUNDED', resolution: 'released', dispute_at: '2026-12-19T09:00:00Z', dispute_by: null,
} as unknown as Order
const st = (recovered = '0', est: boolean | null = true) => ({
  trade_amount: '50000000', recovered, remaining: String(50000000 - Number(recovered)),
  slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: est,
}) as unknown as SlashState
const wrap = (o: Order, submit = vi.fn().mockResolvedValue({ status: 'SUCCESS' })) => (
  <TestProviders kit={fakeKit}>
    <SlashAction order={o} onSlashed={vi.fn()} submitFn={submit} />
  </TestProviders>
)
const amt = () => (screen.getByTestId('slash-amount') as HTMLInputElement).value
const submitBtn = () => screen.getByTestId('slash-submit') as HTMLButtonElement
const type = (v: string) => fireEvent.change(screen.getByTestId('slash-amount'), { target: { value: v } })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getSlashTx).mockResolvedValue({ xdr: 'X', networkPassphrase: 'N' })
})

it('keeps a typed amount when the verdict lands', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st('0', false)).mockResolvedValue(st())
  const r = render(wrap({ ...B, status: 'DISPUTED', dispute_by: 'user', resolution: null }))
  await settle()
  type('10000000')
  r.rerender(wrap(B))
  await settle()
  expect(amt()).toBe('10000000')
})

it('keeps a typed amount when a second round opens', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  const r = render(wrap(B))
  await settle()
  type('10000000')
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' }))
  await settle()
  expect(amt()).toBe('10000000')
})

it('keeps a typed amount when a slow first read returns', async () => {
  let go: (v: SlashState) => void = () => {}
  vi.mocked(api.getSlashState).mockReturnValue(new Promise((r) => { go = r }))
  render(wrap(B))
  await settle()
  type('10000000')
  await act(async () => { go(st()) })
  await settle()
  expect(amt()).toBe('10000000')
})

it('keeps a typed amount when an attempt is refused', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  vi.mocked(api.getSlashTx).mockRejectedValueOnce(new Error('Stellar RPC unavailable, retry later'))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('10000000')
})

it('leaves the field empty after a successful submission, even when the reload still answers nothing recovered', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('')
  expect(submitBtn().disabled).toBe(true)
  expect(screen.getByTestId('slash-confirmed').textContent).toBe(
    "The network confirmed it. The user was paid 1 USDC from the provider's stake. If the recovered figure below has not gone up yet, reload this page. Any further recovery is paid on top of this one.",
  )
})

it('starts with an empty field and Recover disabled', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  render(wrap(B))
  await settle()
  expect(amt()).toBe('')
  expect(submitBtn().disabled).toBe(true)
})

it('puts the full remainder in the field only when the button is pressed', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('10000000'))
  render(wrap(B))
  await settle()
  expect(amt()).toBe('')
  fireEvent.click(screen.getByTestId('slash-fill'))
  expect(amt()).toBe('40000000')
  expect(submitBtn().disabled).toBe(false)
})

it('keeps Recover enabled when the typed amount is exactly what remains', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('10000000'))
  render(wrap(B))
  await settle()
  type('40000000')
  expect(submitBtn().disabled).toBe(false)
  expect(screen.queryByTestId('slash-over')).toBeNull()
})

it('warns and blocks Recover when the typed amount exceeds what remains', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('40000000'))
  render(wrap(B))
  await settle()
  type('30000000')
  expect(screen.getByTestId('slash-over').textContent).toBe(
    "The amount is more than is left to recover on this trade. Type 10000000 or less. That is 1 USDC, because this field counts 1 USDC as 10000000. If the provider's stake holds less than the amount you type, Recover is refused and no USDC moves.",
  )
  expect(submitBtn().disabled).toBe(true)
})

it('empties the field when the recovered figure changes under a typed amount', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('40000000'))
  const r = render(wrap(B))
  await settle()
  type('30000000')
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' }))
  await settle()
  expect(amt()).toBe('')
  expect(screen.queryByTestId('slash-over')).toBeNull()
  expect(submitBtn().disabled).toBe(true)
})

it('keeps a typed amount when a reload returns the same figure', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('40000000'))
  const r = render(wrap(B))
  await settle()
  type('5000000')
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' }))
  await settle()
  expect(amt()).toBe('5000000')
})

it('shows the exact USDC figure, not a rounded one, when the remainder has more than two decimals', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue({ ...st(), remaining: '12345678' })
  render(wrap(B))
  await settle()
  type('20000000')
  expect(screen.getByTestId('slash-over').textContent).toContain('Type 12345678 or less. That is 1.2345678 USDC,')
})

it('says nothing is left when the trade is already recovered in full', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('50000000'))
  render(wrap(B))
  await settle()
  type('10000000')
  expect(screen.getByTestId('slash-over').textContent).toBe('This trade has already been recovered in full. There is nothing left to take.')
  expect(submitBtn().disabled).toBe(true)
})

it('gives no warning and keeps Recover enabled for 9000000 when 10000000 is left', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('40000000'))
  render(wrap(B))
  await settle()
  type('9000000')
  expect(screen.queryByTestId('slash-over')).toBeNull()
  expect(submitBtn().disabled).toBe(false)
})

it('keeps the leading zeros of the fraction: 10000001 reads 1.0000001', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue({ ...st(), remaining: '10000001' })
  render(wrap(B))
  await settle()
  type('20000000')
  expect(screen.getByTestId('slash-over').textContent).toContain('That is 1.0000001 USDC,')
})

it('keeps the amount, resets nothing and reads nothing again while the submission has no result yet', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  let done: () => void = () => {}
  const submit = vi.fn().mockReturnValue(new Promise<void>((r) => { done = r }))
  render(wrap(B, submit))
  await settle()
  const reads = vi.mocked(api.getSlashState).mock.calls.length
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('10000000')
  expect(screen.queryByTestId('slash-confirmed')).toBeNull()
  expect(screen.getByTestId('slash-busy').textContent).toBe('Sign in your wallet, then wait here. Do not reload this page. This can take a minute.')
  expect(vi.mocked(api.getSlashState).mock.calls.length).toBe(reads)
  await act(async () => { done() })
  await settle()
  expect(amt()).toBe('')
  expect(vi.mocked(api.getSlashState).mock.calls.length).toBeGreaterThan(reads)
})

it.each([['1.5', ['1', '1.', '1.5']], ['2.00000000', ['2', '2.', '2.0', '2.00', '2.000', '2.0000', '2.00000', '2.000000', '2.0000000', '2.00000000']], ['1e7', ['1', '1e', '1e7']]])('typing %s key by key never turns it into a plain number', async (full, steps) => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  render(wrap(B))
  await settle()
  for (const v of steps) type(v)
  expect(amt()).toBe(full)
  expect(screen.getByTestId('slash-amount').getAttribute('aria-invalid')).toBe('true')
  expect(submitBtn().disabled).toBe(true)
})

it('keeps the unit note on its own line, outside the row with the field and the button', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  render(wrap(B))
  await settle()
  expect(screen.getByTestId('slash-unit').parentElement).not.toBe(screen.getByTestId('slash-amount').parentElement)
})

it('shows the new figure after the server refuses because the figure moved', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('20000000'))
  vi.mocked(api.getSlashTx).mockRejectedValue(new Error('Nothing was sent this time, because the recovered figure on the chain was not the one this page showed. This is usually because an earlier recovery went through. If the amount field is empty now, the figure below is the new one. Check it before you type again. If your amount is still there, this page has not read the new figure yet. Reload it before you try again.'))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(screen.getByRole('alert').textContent).toContain('Nothing was sent this time, because the recovered figure on the chain was not the one this page showed')
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00 USDC already recovered')
  expect(amt()).toBe('')
  expect(submitBtn().disabled).toBe(true)
})

const declineKit = () => ({ ...fakeKit, signTransaction: vi.fn(async () => { throw new Error('The user rejected this request.') }) })
const wrapKit = (o: Order, kit: typeof fakeKit) => (
  <TestProviders kit={kit as typeof fakeKit}>
    <SlashAction order={o} onSlashed={vi.fn()} submitFn={vi.fn()} />
  </TestProviders>
)
const DISPUTED_LATER = { ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' } as Order

it('a declined popup with an unchanged figure keeps the amount, and the next press sends the same figure', async () => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('20000000'))
  render(wrapKit(B, declineKit()))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(vi.mocked(api.getSlashTx).mock.calls.map((c) => c[3])).toEqual(['20000000', '20000000'])
})

it('a declined popup while another recovery landed empties the amount', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('20000000'))
  render(wrapKit(B, declineKit()))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('')
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00 USDC already recovered')
})

it('a refusal followed by a failed read, then a reload that finds a new figure, empties the amount', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockRejectedValueOnce(new Error('x')).mockResolvedValue(st('20000000'))
  vi.mocked(api.getSlashTx).mockRejectedValue(new Error('Stellar RPC unavailable, retry later'))
  const r = render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('10000000')
  r.rerender(wrap(DISPUTED_LATER))
  await settle()
  expect(amt()).toBe('')
})

it('the amount field is disabled while no figure is shown', async () => {
  vi.mocked(api.getSlashState).mockRejectedValue(new Error('rpc down'))
  render(wrap(B))
  await settle()
  expect((screen.getByTestId('slash-amount') as HTMLInputElement).disabled).toBe(true)
})

it('sends the recovered figure the page showed, not a fresh read', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st('20000000')).mockResolvedValue(st('30000000'))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(vi.mocked(api.getSlashTx).mock.calls[0].slice(2)).toEqual(['10000000', '20000000'])
})

it('sends nothing while no figure is on screen', async () => {
  vi.mocked(api.getSlashState).mockRejectedValue(new Error('rpc down'))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(api.getSlashTx).not.toHaveBeenCalled()
})

it('lets Recover be used again when the read after an outcome never answers', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockReturnValue(new Promise(() => {}))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(screen.queryByTestId('slash-busy')).toBeNull()
  expect(screen.getByTestId('slash-confirmed')).toBeTruthy()
  expect(screen.getByTestId('slash-amount').hasAttribute('disabled')).toBe(false)
})

it.each(['typing', 'fill'])('the confirmed note goes away when the operator starts again by %s', async (how) => {
  vi.mocked(api.getSlashState).mockResolvedValue(st())
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(screen.getByTestId('slash-confirmed')).toBeTruthy()
  if (how === 'typing') type('5')
  else fireEvent.click(screen.getByTestId('slash-fill'))
  expect(screen.queryByTestId('slash-confirmed')).toBeNull()
})

const chainState = (get: () => number) => async () => {
  const r = get()
  return { trade_amount: '50000000', recovered: String(r), remaining: String(50000000 - r), slash_deadline: Math.floor(Date.now() / 1000) + 7200, liability_established: true } as unknown as SlashState
}

it('one tab: unknown outcome, 2 typed again, the first lands while the popup is open, popup declined: the amount is gone and nothing more is sent', async () => {
  let rec = 0
  let decline: (e: Error) => void = () => {}
  let signs = 0
  const kit = { ...fakeKit, signTransaction: vi.fn(() => (signs++ === 0 ? Promise.resolve({ signedTxXdr: 'S' }) : new Promise((_, rej) => { decline = rej }))) }
  vi.mocked(api.getSlashState).mockImplementation(chainState(() => rec))
  const submit = vi.fn().mockRejectedValue(new OutcomeUnknown())
  render(<TestProviders kit={kit as typeof fakeKit}><SlashAction order={B} onSlashed={vi.fn()} submitFn={submit} /></TestProviders>)
  await settle()
  type('20000000')
  fireEvent.click(submitBtn())
  await settle()
  type('20000000')
  fireEvent.click(submitBtn())
  await settle()
  rec = 20000000
  await act(async () => { decline(new Error('The user rejected this request.')) })
  await settle()
  expect(amt()).toBe('')
  expect(submitBtn().disabled).toBe(true)
  expect(vi.mocked(api.getSlashTx).mock.calls.map((c) => c[3])).toEqual(['0', '0'])
})

it('one tab: unknown outcome, the read after it fails: nothing can be typed until a read shows the new figure, and then the field is empty', async () => {
  let rec = 0
  let failing = false
  vi.mocked(api.getSlashState).mockImplementation(async () => {
    if (failing) throw new Error('x')
    return chainState(() => rec)()
  })
  const submit = vi.fn().mockImplementationOnce(async () => { failing = true; throw new OutcomeUnknown() })
  const r = render(wrap(B, submit))
  await settle()
  type('20000000')
  fireEvent.click(submitBtn())
  await settle()
  expect((screen.getByTestId('slash-amount') as HTMLInputElement).disabled).toBe(true)
  rec = 20000000
  failing = false
  r.rerender(wrap(DISPUTED_LATER, submit))
  await settle()
  expect((screen.getByTestId('slash-amount') as HTMLInputElement).disabled).toBe(false)
  expect(amt()).toBe('')
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00 USDC already recovered')
  expect(submitBtn().disabled).toBe(true)
})

it.each([
  ['an unanswered send', () => vi.fn().mockRejectedValue(new OutcomeUnknown())],
  ['an UNCONFIRMED result', () => vi.fn().mockResolvedValue({ status: 'UNCONFIRMED' })],
])('the unconfirmed note after %s prints the figure that was on screen at the press, not zero', async (_n, make) => {
  vi.mocked(api.getSlashState).mockResolvedValue(st('10000000'))
  render(wrap(B, make()))
  await settle()
  type('20000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(screen.getByTestId('slash-unconfirmed').textContent).toContain('Before it, 1.00 USDC had been recovered.')
})

it('after a refusal the amount is bound to the figure that was shown, so a changed figure empties it', async () => {
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockResolvedValue(st('20000000'))
  vi.mocked(api.getSlashTx).mockRejectedValue(new Error('moved'))
  render(wrap(B))
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  expect(amt()).toBe('')
})

it('a second press while the read after a declined popup is loading keeps the note and the button off during the second popup', async () => {
  let release: (v: SlashState) => void = () => {}
  let signs = 0
  const second = new Promise<never>(() => {})
  const kit = { ...fakeKit, signTransaction: vi.fn(() => (signs++ === 0 ? Promise.reject(new Error('The user rejected this request.')) : second)) }
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockImplementationOnce(() => new Promise<SlashState>((res) => { release = res })).mockResolvedValue(st())
  render(<TestProviders kit={kit as typeof fakeKit}><SlashAction order={B} onSlashed={vi.fn()} submitFn={vi.fn()} /></TestProviders>)
  await settle()
  type('10000000')
  fireEvent.click(submitBtn())
  await settle()
  fireEvent.click(submitBtn())
  await settle()
  expect(screen.getByTestId('slash-busy')).toBeTruthy()
  await act(async () => { release(st()) })
  await settle()
  expect(screen.getByTestId('slash-busy')).toBeTruthy()
  expect(submitBtn().disabled).toBe(true)
})

it('a slow old successful read does not overwrite a newer figure', async () => {
  let releaseOld: (v: SlashState) => void = () => {}
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockImplementationOnce(() => new Promise<SlashState>((res) => { releaseOld = res })).mockResolvedValue(st('20000000'))
  const r = render(wrap(B))
  await settle()
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' } as Order))
  await settle()
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T11:00:00Z' } as Order))
  await settle()
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00')
  await act(async () => { releaseOld(st('0')) })
  await settle()
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00')
})

it('a slow old failed read does not make the panel unreadable after a newer success', async () => {
  let failOld: (e: Error) => void = () => {}
  vi.mocked(api.getSlashState).mockResolvedValueOnce(st()).mockImplementationOnce(() => new Promise<SlashState>((_, rej) => { failOld = rej })).mockResolvedValue(st('20000000'))
  const r = render(wrap(B))
  await settle()
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T10:00:00Z' } as Order))
  await settle()
  r.rerender(wrap({ ...B, status: 'DISPUTED', dispute_by: 'lp', dispute_at: '2026-12-19T11:00:00Z' } as Order))
  await settle()
  await act(async () => { failOld(new Error('x')) })
  await settle()
  expect(screen.getByTestId('slash-state').textContent).toContain('2.00 of 5.00')
  expect((screen.getByTestId('slash-amount') as HTMLInputElement).disabled).toBe(false)
})
