import { isHereNow } from './presence';
import { HEARTBEAT_STALE_MS } from '../matching/matching.service';

describe('a provider is here now by the same limit that matching uses', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');
  const ago = (ms: number) => new Date(now.getTime() - ms);

  it('is here when the last check-in is inside the limit', () => {
    expect(isHereNow(ago(HEARTBEAT_STALE_MS - 1), now)).toBe(true);
  });

  it('is not here at exactly the limit, because matching asks for strictly newer', () => {
    expect(isHereNow(ago(HEARTBEAT_STALE_MS), now)).toBe(false);
  });

  it('is not here after the limit or with no check-in at all', () => {
    expect(isHereNow(ago(HEARTBEAT_STALE_MS + 1), now)).toBe(false);
    expect(isHereNow(null, now)).toBe(false);
  });
});
