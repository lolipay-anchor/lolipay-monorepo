import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'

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
  usePathname: vi.fn(() => '/orders'),
  useRouter: vi.fn(() => ({ back: vi.fn() })),
  useSearchParams: vi.fn(() => ({ get: () => null })),
}))

vi.mock('@lolipay/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lolipay/api-client')>()
  return {
    ...actual,
    authenticate: vi.fn(async () => {
      sessionStorage.setItem('lp_jwt', 'fake-jwt')
    }),
    getAdminOrders: vi.fn(),
    getAdminConfig: vi.fn(),
    getLps: vi.fn(),
    getAdminOrderRisk: vi.fn(),
    getSlashState: vi.fn(() => new Promise(() => {})),
  }
})

const OrdersPage = (await import('@/app/orders/page')).default
const apiClient = await import('@lolipay/api-client')
const { queryClient } = await import('@/app/providers')

const ORDER_ID = '3f2b8c1e-91a4-4d6f-b7c2-0a5e6d4f8b19'
const TRADE_ID = '9c0d7e552b3a4f108a6e71d4c2b5e0aa3f2b8c1e91a44d6fb7c20a5e6d4f8b19'

const BASE = {
  contract_id: null,
  current_escrow_contract_id: 'CESCROW',
  id: ORDER_ID,
  trade_id: TRADE_ID,
  user_address: 'GUSER111AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  lp_wallet: 'GLPWALLET222AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  flow: 'TOP_UP' as const,
  rail: 'BANK' as const,
  usdc_amount: '50000000',
  fiat_amount: '82500',
  fiat_currency: 'IDR',
  rate_snapshot: '16500',
  platform_fee_bps: 30,
  lp_fee_bps: 20,
  status: 'FUNDED' as const,
  pay_deadline: 1700000000,
  confirm_deadline: 1700003600,
  refund_opens_at: 1700003600,
  dispute_deadline: 1700090000,
  expires_at: '2024-01-16T10:00:00.000Z',
  created_at: '2024-01-15T10:00:00.000Z',
}

const RISK = {
  wallet_age_days: 30,
  user_dispute_velocity_30d: 0,
  lp_dispute_velocity_30d: 0,
  amount_vs_tier_limit: { order_usdc: 5, tier: 'BRONZE' as const, daily_limit_usdc: 100, ratio: 0.05 },
  lp_completion: { completed_trades: 10, completion_rate: 0.9, member_since: '2026-01-01T00:00:00Z', online: true },
}

function expectLine(id: string) {
  const line = screen.getByTestId(id)
  expect(line.textContent).toContain(`Order ${ORDER_ID}`)
  expect(line.textContent).toContain(`Trade ${TRADE_ID}`)
  expect(screen.getByTestId(`${id}-trade`).textContent).toHaveLength(64)
  expect(line.className).not.toContain('select-all')
  expect(screen.getByTestId(`${id}-order`).className).toContain('select-all')
  expect(screen.getByTestId(`${id}-trade`).className).toContain('select-all')
  expect(line.className).toContain('break-all')
}

async function show(order: Record<string, unknown>) {
  vi.mocked(apiClient.getAdminOrders).mockResolvedValue([order] as never)
  render(
    <TestProviders kit={fakeKit}>
      <OrdersPage />
    </TestProviders>,
  )
  await waitFor(() => {
    expect(screen.getByTestId('order-ids')).toBeTruthy()
  })
}

describe('Order card ids', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    queryClient.clear()
    vi.mocked(apiClient.getAdminOrderRisk).mockResolvedValue(RISK)
  })

  it('shows the full order id and the full trade id, labelled and selectable', async () => {
    await show(BASE)
    const ids = screen.getByTestId('order-ids')
    expect(ids.textContent).toContain(`Order ${ORDER_ID}`)
    expect(ids.textContent).toContain(`Trade ${TRADE_ID}`)
    expect(screen.getByTestId('order-ids-order').textContent).toBe(ORDER_ID)
    expect(screen.getByTestId('order-ids-trade').textContent).toBe(TRADE_ID)
    expect(ids.className).not.toContain('select-all')
    expect(screen.getByTestId('order-ids-order').className).toContain('select-all')
    expect(screen.getByTestId('order-ids-trade').className).toContain('select-all')
    expect(ids.className).toContain('text-lp-ink-soft')
    expect(TRADE_ID).toHaveLength(64)
    expect(screen.getByTestId('order-ids-trade').textContent).toHaveLength(64)
  })

  it('wraps a long id instead of overflowing', async () => {
    await show(BASE)
    expect(screen.getByTestId('order-ids').className).toContain('break-all')
  })

  it('shows the ids on the card of an open dispute, above the dispute panel', async () => {
    await show({ ...BASE, status: 'DISPUTED', dispute_by: 'user', dispute_at: '2024-01-15T11:00:00.000Z' })
    expect(screen.getByTestId('dispute-panel')).toBeTruthy()
    expect(screen.getByTestId('order-ids-order').textContent).toBe(ORDER_ID)
    expect(screen.getByTestId('order-ids-trade').textContent).toBe(TRADE_ID)
    const ids = screen.getByTestId('order-ids')
    const panel = screen.getByTestId('dispute-panel')
    expect(ids.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows the ids on a card that offers the slash', async () => {
    await show({
      ...BASE,
      status: 'REFUNDED',
      settled_status: 'REFUNDED',
      settled_at: '2024-01-15T12:00:00.000Z',
      dispute_at: '2024-01-15T13:00:00.000Z',
      dispute_by: 'user',
    })
    expect(screen.getByTestId('slash-submit')).toBeTruthy()
    expectLine('slash-ids')
    expect(screen.getByTestId('order-ids-order').textContent).toBe(ORDER_ID)
    expect(screen.getByTestId('order-ids-trade').textContent).toBe(TRADE_ID)
  })

  it('shows the ids on a settled card too', async () => {
    await show({ ...BASE, status: 'RELEASED' })
    expect(screen.getByTestId('order-ids-order').textContent).toBe(ORDER_ID)
  })

  it('repeats the ids directly above the resolve buttons', async () => {
    await show({ ...BASE, status: 'DISPUTED', dispute_by: 'user', dispute_at: '2024-01-15T11:00:00.000Z' })
    expectLine('resolve-ids')
  })

  it('repeats the ids directly above the mark-as-paid button', async () => {
    const now = Math.floor(Date.now() / 1000)
    await show({ ...BASE, status: 'FUNDED', pay_deadline: now + 600, confirm_deadline: now + 3000 })
    expectLine('attest-ids')
  })

  it('lets the recover row wrap so the button is not cut off on a narrow phone', async () => {
    await show({
      ...BASE,
      status: 'REFUNDED',
      settled_status: 'REFUNDED',
      settled_at: '2024-01-15T12:00:00.000Z',
      dispute_at: '2024-01-15T13:00:00.000Z',
      dispute_by: 'user',
    })
    expect(screen.getByTestId('slash-submit').parentElement!.className).toContain('flex-wrap')
  })

  it('wraps the address that signed the dispute on chain', async () => {
    await show({
      ...BASE,
      status: 'DISPUTED',
      dispute_by: 'user',
      dispute_at: '2024-01-15T11:00:00.000Z',
      on_chain_disputed_by: 'G' + 'A'.repeat(55),
    })
    expect(screen.getByTestId('dispute-onchain').className).toContain('break-words')
  })

  it('wraps the on-chain filer address when it matches the filing party too', async () => {
    await show({
      ...BASE,
      status: 'DISPUTED',
      dispute_by: 'user',
      dispute_at: '2024-01-15T11:00:00.000Z',
      on_chain_disputed_by: BASE.user_address,
    })
    expect(screen.getByTestId('dispute-onchain').getAttribute('role')).toBeNull()
    expect(screen.getByTestId('dispute-onchain').className).toContain('break-words')
  })
})
