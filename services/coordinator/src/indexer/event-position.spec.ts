import { eventPosOf } from './event-position';

describe('eventPosOf packs the three declared position fields into one ordered integer (ADR 0045 §1)', () => {
  it('puts the ledger in the high 32 bits, the transaction in the next 16 and the operation in the low 16', () => {
    expect(eventPosOf({ ledger: 4_571_800, transactionIndex: 3, operationIndex: 2 })).toBe(
      (4_571_800n << 32n) + (3n << 16n) + 2n,
    );
  });

  it('orders a later operation, a later transaction and a later ledger strictly after an earlier one', () => {
    const at = (ledger: number, transactionIndex: number, operationIndex: number) =>
      eventPosOf({ ledger, transactionIndex, operationIndex });
    expect(at(10, 3, 0) < at(10, 3, 1)).toBe(true);
    expect(at(10, 3, 65535) < at(10, 4, 0)).toBe(true);
    expect(at(10, 65535, 65535) < at(11, 0, 0)).toBe(true);
  });

  it.each([
    ['a missing transaction index', { ledger: 5, transactionIndex: undefined, operationIndex: 0 }],
    ['a missing operation index', { ledger: 5, transactionIndex: 0, operationIndex: undefined }],
    ['a missing ledger', { ledger: undefined, transactionIndex: 0, operationIndex: 0 }],
    ['a fractional ledger', { ledger: 5.5, transactionIndex: 0, operationIndex: 0 }],
    ['a negative operation index', { ledger: 5, transactionIndex: 0, operationIndex: -1 }],
    ['a transaction index above 16 bits', { ledger: 5, transactionIndex: 65_536, operationIndex: 0 }],
    ['an operation index above 16 bits', { ledger: 5, transactionIndex: 0, operationIndex: 65_536 }],
    ['a ledger above 31 bits', { ledger: 2 ** 31, transactionIndex: 0, operationIndex: 0 }],
    ['a string where a number belongs', { ledger: '5', transactionIndex: 0, operationIndex: 0 }],
    ['NaN', { ledger: Number.NaN, transactionIndex: 0, operationIndex: 0 }],
  ])('throws on %s rather than computing from it', (_label, ev) => {
    expect(() => eventPosOf(ev as any)).toThrow(/position/);
  });
});
