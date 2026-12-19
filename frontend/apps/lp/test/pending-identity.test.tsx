import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, REFUSED, AT_DIDIT, provider } from './identity-fixtures'

vi.mock('@/lib/wallet-kit', () => ({ getDefaultKit: vi.fn(() => ({})) }))
vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/'),
  useRouter: vi.fn(() => ({ back: vi.fn(), push: vi.fn() })),
}))
const mockRequest = vi.hoisted(() => vi.fn())
vi.mock('@/lib/client', () => ({ client: { request: mockRequest } }))

const { AppGate } = await import('@/components/AppGate')

describe('a provider who has applied but is not yet approved can start the identity check', () => {
  beforeEach(() => {
    queryClient.clear()
    sessionStorage.clear()
    sessionStorage.setItem('lp_jwt', 'jwt')
    vi.clearAllMocks()
  })

  it('shows the identity row and its form on the pending screen, reading GET /customer', async () => {
    mockRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/lp/me' ? provider({ status: 'PENDING', identityAccepted: false }) : NOT_STARTED,
    )
    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div>SHELL</div>
        </AppGate>
      </TestProviders>,
    )
    await screen.findByText('Application under review')
    await screen.findByTestId('identity-form')
    expect(screen.getByTestId('identity-badge').textContent).toBe('To do')
    await waitFor(() => expect(mockRequest).toHaveBeenCalledWith('GET', '/customer'))
    expect(screen.queryByText('SHELL')).toBeNull()
  })

  async function open(customer: unknown) {
    mockRequest.mockImplementation(async (_m: string, path: string) =>
      path === '/lp/me' ? provider({ status: 'PENDING', identityAccepted: false }) : customer,
    )
    render(
      <TestProviders kit={fakeKit}>
        <AppGate>
          <div>SHELL</div>
        </AppGate>
      </TestProviders>,
    )
    await screen.findByText('Application under review')
  }

  it('lists the five steps, with the second sentence of step 1 only while the badge is To do', async () => {
    await open(NOT_STARTED)
    await screen.findByTestId('identity-form')
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1. Pass the identity check. You can start it below while you wait for the review.',
      '2. The lolipay team reviews your application.',
      '3. Once approved, stake at least the minimum USDC on the Stake tab.',
      '4. Add a bank payment method on the Rails tab.',
      '5. Go online on the Dashboard and keep this app open in a browser tab.',
    ])
  })

  it('drops the second sentence of step 1 once the check is open at Didit', async () => {
    await open(AT_DIDIT)
    await screen.findByTestId('identity-message')
    expect(screen.getAllByRole('listitem')[0].textContent).toBe('1. Pass the identity check.')
  })

  it('replaces the list with the refusal sentence for a refused provider', async () => {
    await open(REFUSED)
    await screen.findByTestId('identity-message')
    expect(screen.getByTestId('pending-refused').textContent).toBe(
      'Your identity check was refused, so orders are not sent to this provider wallet. Do not stake USDC for it.',
    )
    expect(screen.queryByText(/Add a bank payment method/)).toBeNull()
  })
})
