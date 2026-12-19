const MAX_LEDGER = 2 ** 31 - 1;
const MAX_INDEX = 65_535;

function part(name: string, value: unknown, max: number): bigint {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`event position: ${name} is ${String(value)}, expected an integer from 0 to ${max}`);
  }
  return BigInt(value);
}

export function eventPosOf(ev: { ledger?: unknown; transactionIndex?: unknown; operationIndex?: unknown }): bigint {
  return (
    (part('ledger', ev.ledger, MAX_LEDGER) << 32n) +
    (part('transactionIndex', ev.transactionIndex, MAX_INDEX) << 16n) +
    part('operationIndex', ev.operationIndex, MAX_INDEX)
  );
}
