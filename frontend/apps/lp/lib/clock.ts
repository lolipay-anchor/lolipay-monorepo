const ONE_MINUTE_MS = 60_000

let offsetMs = 0

export const deviceNow = () => Date.now()

export const clock = () => deviceNow() + offsetMs

export const clockOffsetMs = () => offsetMs

export const resetClock = () => {
  offsetMs = 0
}

const LONGEST_TRIP_MS = 10_000

export function noteServerTime(date: string | null, sentAt: number, receivedAt: number) {
  if (receivedAt < sentAt) return
  const slow = receivedAt - sentAt > LONGEST_TRIP_MS
  const parsed = date ? Date.parse(date) : NaN
  if (!Number.isFinite(parsed)) {
    if (!slow) offsetMs = 0
    return
  }
  const next = slow
    ? Math.min(Math.max(offsetMs, parsed - receivedAt), parsed + 1000 - sentAt)
    : parsed + 500 - (sentAt + receivedAt) / 2
  offsetMs = Math.abs(next) < ONE_MINUTE_MS ? 0 : next
}
