import { describe, it, expect } from 'vitest'
import { disputePhase, disputeFormKey } from '../dispute-phase'

describe('dispute phase', () => {
  it('maps statuses to three phases', () => {
    expect(disputePhase('FUNDED')).toBe('open')
    expect(disputePhase('FIAT_PAID')).toBe('open')
    expect(disputePhase('DISPUTED')).toBe('disputed')
    expect(disputePhase('RELEASED')).toBe('settled')
    expect(disputePhase('REFUNDED')).toBe('settled')
  })

  it('the key changes with the phase and with dispute_at', () => {
    expect(disputeFormKey({ status: 'RELEASED', dispute_at: null })).toBe('settled:')
    expect(disputeFormKey({ status: 'RELEASED', dispute_at: '2026-12-20T00:00:00Z' })).toBe('settled:2026-12-20T00:00:00Z')
    expect(disputeFormKey({ status: 'FIAT_PAID', dispute_at: null })).not.toBe(disputeFormKey({ status: 'DISPUTED', dispute_at: null }))
  })
})
