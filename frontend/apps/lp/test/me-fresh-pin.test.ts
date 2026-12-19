import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ME_FRESH_MS } from '@/lib/identity'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..')

describe('the age after which the app stops trusting a cached match state is the age after which the server stops matching', () => {
  it('equals the server heartbeat window in the matching service', () => {
    const source = readFileSync(join(repoRoot, 'services/coordinator/src/matching/matching.service.ts'), 'utf8')
    const asConstant = source.match(/export const HEARTBEAT_STALE_MS = ([\d_]+)/)
    const asFunction = source.match(/export function heartbeatStaleMs\(\)\s*\{\s*return Number\(process\.env\.HEARTBEAT_STALE_SECONDS \?\? (\d+)\) \* 1000/)
    const ms = asConstant ? Number(asConstant[1].replace(/_/g, '')) : asFunction ? Number(asFunction[1]) * 1000 : null
    expect(ms, 'the heartbeat window changed shape in matching.service.ts: re-point this pin, do not loosen it').not.toBeNull()
    expect(ME_FRESH_MS).toBe(ms)
  })
})
