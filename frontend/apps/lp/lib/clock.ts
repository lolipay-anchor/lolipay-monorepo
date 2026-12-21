let offsetMs = 0

export const deviceNow = () => Date.now()

export const clock = () => deviceNow() + offsetMs

export const clockOffsetMs = () => offsetMs

export const resetClock = () => {
  offsetMs = 0
}

export function noteServerTime(date: string | null, sentAt: number, receivedAt: number) {
  const parsed = date ? Date.parse(date) : NaN
  if (!Number.isFinite(parsed) || receivedAt < sentAt) return
  offsetMs = Math.min(Math.max(offsetMs, parsed - receivedAt), parsed + 1000 - sentAt)
}
