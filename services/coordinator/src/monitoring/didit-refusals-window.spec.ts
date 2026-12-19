import { DiditRefusalsService } from './didit-refusals.service';

describe('a dropped delivery stops counting after a day', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('ages a dropped refusal out of the count and out of the named sessions', () => {
    jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z'));
    const r = new DiditRefusalsService();
    r.droppedOutOfSession('x', true, 'sess-a');
    jest.setSystemTime(Date.parse('2026-12-19T23:59:59Z'));
    expect(r.state()).toMatchObject({ outOfSession: 1, outOfSessionRefusals: 1, outOfSessionRefusalSessions: ['sess-a'] });
    jest.setSystemTime(Date.parse('2026-12-20T00:00:01Z'));
    expect(r.state()).toMatchObject({ outOfSession: 0, outOfSessionRefusals: 0, outOfSessionRefusalSessions: [] });
  });

  it('names the last five distinct sessions, newest first', () => {
    const r = new DiditRefusalsService();
    for (const id of ['a', 'b', 'c', 'a', 'd', 'e', 'f']) r.droppedOutOfSession('x', true, id);
    expect(r.state().outOfSessionRefusalSessions).toEqual(['f', 'e', 'd', 'a', 'c']);
  });

  it('ages a strengthened refusal out after a day and names the newest sessions first', () => {
    jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z'));
    const r = new DiditRefusalsService();
    r.refusalStrengthened('sess-a');
    jest.setSystemTime(Date.parse('2026-12-19T12:00:00Z'));
    r.refusalStrengthened('sess-b');
    expect(r.state()).toMatchObject({ strengthenedRefusals: 2, strengthenedSessions: ['sess-b', 'sess-a'] });
    jest.setSystemTime(Date.parse('2026-12-20T00:00:01Z'));
    expect(r.state()).toMatchObject({ strengthenedRefusals: 1, strengthenedSessions: ['sess-b'] });
  });
});
