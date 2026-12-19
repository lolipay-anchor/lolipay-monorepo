import * as React from 'react'
import { useBeatHealth } from '@/components/HeartbeatKeeper'
import { deviceNow } from '@/lib/clock'

export const LIST_OLD_MS = 20_000

export function useListStale(hasData: boolean, dataUpdatedAt: number, failed: boolean) {
  useBeatHealth()
  const [flaggedAt, setFlaggedAt] = React.useState(0)
  const bad = failed || (hasData && Math.abs(deviceNow() - dataUpdatedAt) > LIST_OLD_MS)
  if (bad && flaggedAt !== dataUpdatedAt) setFlaggedAt(dataUpdatedAt)
  return bad || (flaggedAt !== 0 && dataUpdatedAt === flaggedAt)
}
