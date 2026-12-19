import { DiditRefusalsService, OUT_OF_SESSION_CAP } from './didit-refusals.service';

const held = (r: DiditRefusalsService) => ({
  all: (r as any).outOfSessionAt.length as number,
  refused: (r as any).outOfSessionRefused.length as number,
});

describe('the dropped-delivery list stops growing and never under-reports', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('holds no more than the cap however many deliveries arrive', () => {
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP * 5; i++) r.droppedOutOfSession('x', true, `s${i}`);
    expect(held(r)).toEqual({ all: OUT_OF_SESSION_CAP, refused: OUT_OF_SESSION_CAP });
  });

  it('still reports every delivery that came in, so the alert thresholds and magnitude do not shrink', () => {
    const r = new DiditRefusalsService();
    const total = OUT_OF_SESSION_CAP * 5;
    for (let i = 0; i < total; i++) r.droppedOutOfSession('x', true, `s${i}`);
    expect(r.state()).toMatchObject({ outOfSession: total, outOfSessionRefusals: total });
  });

  it('keeps naming the newest sessions first after the cap is passed', () => {
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP + 10; i++) r.droppedOutOfSession('x', true, `s${i}`);
    expect(r.state().outOfSessionRefusalSessions[0]).toBe(`s${OUT_OF_SESSION_CAP + 9}`);
  });

  it('forgets the overflow once a day has passed since the last of it', () => {
    jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z'));
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP + 50; i++) r.droppedOutOfSession('x', true, `s${i}`);
    jest.setSystemTime(Date.parse('2026-12-20T00:00:01Z'));
    expect(r.state()).toMatchObject({ outOfSession: 0, outOfSessionRefusals: 0 });
  });
});
