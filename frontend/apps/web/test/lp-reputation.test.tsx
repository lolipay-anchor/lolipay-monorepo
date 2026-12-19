import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { LpReputationCard } from '@/components/LpReputationCard'

const HERE = 'The provider’s app checked in within the last 2 minutes.'
const NOT_HERE = 'The provider’s app has not checked in within the last 2 minutes. Your order can still go on.'

const rep = (extra: Record<string, unknown>) => ({
  completed_trades: 42,
  completion_rate: 0.977,
  member_since: '2026-01-15T00:00:00Z',
  online: false,
  ...extra,
})

describe('LpReputationCard', () => {
  it('shows rounded completion % and trade count', () => {
    render(<LpReputationCard rep={rep({ here_now: true })} />)
    expect(screen.getByTestId('lp-completion').textContent).toBe('98%')
    expect(screen.getByText(/42 trades/)).toBeTruthy()
  })

  it('says Here now with its sentence when the provider app checked in recently', () => {
    render(<LpReputationCard rep={rep({ here_now: true })} />)
    expect(screen.getByText('Here now')).toBeTruthy()
    expect(screen.getByLabelText(HERE)).toBeTruthy()
    expect(screen.getByLabelText(HERE).getAttribute('title')).toBe(HERE)
    expect(screen.queryByText('No recent check-in')).toBeNull()
  })

  it('colours the dot from the check-in alone: green when here, muted when not, whatever the switch says', () => {
    const { rerender } = render(<LpReputationCard rep={rep({ here_now: true, online: false })} />)
    expect(screen.getByRole('img').className).toContain('bg-lp-green')
    expect(screen.getByRole('img').className).not.toContain('bg-lp-muted')
    rerender(<LpReputationCard rep={rep({ here_now: false, online: true })} />)
    expect(screen.getByRole('img').className).toContain('bg-lp-muted')
    expect(screen.getByRole('img').className).not.toContain('bg-lp-green')
  })

  it('says No recent check-in and that the order can still go on, whatever the provider switch says', () => {
    render(<LpReputationCard rep={rep({ here_now: false, online: true })} />)
    expect(screen.getByText('No recent check-in')).toBeTruthy()
    expect(screen.getByLabelText(NOT_HERE).getAttribute('title')).toBe(NOT_HERE)
    expect(screen.queryByText('Here now')).toBeNull()
  })

  it('says neither when the server did not serve the answer, and never the word Online', () => {
    render(<LpReputationCard rep={rep({ online: true })} />)
    expect(screen.queryByText('Here now')).toBeNull()
    expect(screen.queryByText('No recent check-in')).toBeNull()
    expect(screen.queryByLabelText(/Online|Offline/)).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('shows "New LP" and singular "trade" appropriately', () => {
    render(<LpReputationCard rep={rep({ completed_trades: 1, completion_rate: null, here_now: false })} />)
    expect(screen.getByTestId('lp-completion').textContent).toBe('New LP')
    expect(screen.getByText(/1 trade$/)).toBeTruthy()
  })
})
