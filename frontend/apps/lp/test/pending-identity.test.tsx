import * as React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { TestProviders, fakeKit } from './helpers'
import { queryClient } from '@/app/providers'
import { NOT_STARTED, provider } from './identity-fixtures'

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
})
