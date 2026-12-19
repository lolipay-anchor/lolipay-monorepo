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

  it('reports the cap itself once more than that came in, which is always true', () => {
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP * 5; i++) r.droppedOutOfSession('x', true, `s${i}`);
    expect(r.state()).toMatchObject({ outOfSession: OUT_OF_SESSION_CAP, outOfSessionRefusals: OUT_OF_SESSION_CAP });
  });

  it('keeps naming the newest sessions first after the cap is passed', () => {
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP + 10; i++) r.droppedOutOfSession('x', true, `s${i}`);
    expect(r.state().outOfSessionRefusalSessions[0]).toBe(`s${OUT_OF_SESSION_CAP + 9}`);
  });

  it('empties by itself a day after a flood, even while other drops keep arriving', () => {
    jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z'));
    const r = new DiditRefusalsService();
    for (let i = 0; i < OUT_OF_SESSION_CAP + 1; i++) r.droppedOutOfSession('x', true, `s${i}`);
    for (let h = 1; h <= 40; h++) {
      jest.setSystemTime(Date.parse('2026-12-19T00:00:00Z') + h * 3_600_000);
      for (let k = 0; k < 60; k++) r.droppedOutOfSession('y');
    }
    expect(r.state()).toMatchObject({ outOfSessionRefusals: 0, outOfSessionRefusalSessions: [] });
  });
});
