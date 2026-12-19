const MAX_LEDGER = 2n ** 31n - 1n;
const MAX_INDEX = 65_535n;
const EVENT_ID = /^(\d{19})-(\d{10})$/;

export function eventPosOf(ev: { id?: unknown }): bigint {
  const match = typeof ev.id === 'string' ? EVENT_ID.exec(ev.id) : null;
  if (!match) throw new Error(`event position: id is ${String(ev.id)}, expected 19 digits, a dash and 10 digits`);
  const toid = BigInt(match[1]);
  const index = BigInt(match[2]);
  const ledger = toid >> 32n;
  const transaction = (toid >> 12n) & 1048575n;
  if (ledger > MAX_LEDGER) throw new Error(`event position: ledger ${ledger} is above ${MAX_LEDGER}`);
  if (transaction > MAX_INDEX) throw new Error(`event position: transaction index ${transaction} is above ${MAX_INDEX}`);
  if (index > MAX_INDEX) throw new Error(`event position: event index ${index} is above ${MAX_INDEX}`);
  return (ledger << 32n) + (transaction << 16n) + index;
}
