export const DEFAULT_POSITION = { ledger: 100, transactionIndex: 0, operationIndex: 0 };

export function withDefaultPosition<T extends { applyEvent: (ev: any) => Promise<number> }>(svc: T): T {
  const apply = svc.applyEvent.bind(svc);
  svc.applyEvent = (ev: any) => apply({ ...DEFAULT_POSITION, ...ev });
  return svc;
}
