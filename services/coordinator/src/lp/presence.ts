import { HEARTBEAT_STALE_MS } from '../matching/matching.service';

export function isHereNow(lastHeartbeatAt: Date | null, now: Date = new Date()): boolean {
  return lastHeartbeatAt != null && lastHeartbeatAt.getTime() > now.getTime() - HEARTBEAT_STALE_MS;
}
