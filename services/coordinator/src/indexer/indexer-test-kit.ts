export function eventAt(ledger: number, transactionIndex = 0, eventIndex = 0) {
  const toid = (BigInt(ledger) << 32n) | (BigInt(transactionIndex) << 12n);
  return {
    id: `${toid.toString().padStart(19, '0')}-${String(eventIndex).padStart(10, '0')}`,
  };
}

export const DEFAULT_POSITION = { ...eventAt(100, 0, 0), ledgerClosedAt: '2026-01-01T00:00:00.000Z' };

export function withDefaultPosition<T extends { applyEvent: (ev: any) => Promise<number> }>(svc: T): T {
  const apply = svc.applyEvent.bind(svc);
  svc.applyEvent = (ev: any) => apply({ ...DEFAULT_POSITION, ...ev });
  return svc;
}
