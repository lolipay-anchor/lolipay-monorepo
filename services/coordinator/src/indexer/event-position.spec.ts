import { eventAt } from './indexer-test-kit';
import { eventPosOf } from './event-position';

const at = (ledger: number, transactionIndex: number, eventIndex: number) => eventPosOf(eventAt(ledger, transactionIndex, eventIndex));

describe('eventPosOf takes the whole position from the event id (ADR 0045 §1)', () => {
  it('puts the ledger in the high 32 bits, the transaction in the next 16 and the event index after the dash in the low 16', () => {
    expect(at(4_571_800, 3, 2)).toBe((4_571_800n << 32n) + (3n << 16n) + 2n);
  });

  it('reads a real RPC id: ledger 6335939, transaction 0, event 2', () => {
    expect(eventPosOf({ id: '0027212650794450944-0000000002' })).toBe((6_335_939n << 32n) + 2n);
  });

  it('orders a later event, a later transaction and a later ledger strictly after an earlier one', () => {
    expect(at(10, 3, 0) < at(10, 3, 1)).toBe(true);
    expect(at(10, 3, 65535) < at(10, 4, 0)).toBe(true);
    expect(at(10, 65535, 65535) < at(11, 0, 0)).toBe(true);
  });

  it('gives the refund and the raise of one wrapper operation different, rising positions', () => {
    expect(at(10, 3, 0) < at(10, 3, 1)).toBe(true);
  });

  it.each([
    ['a missing id', undefined],
    ['a number', 27212650794450944],
    ['an id with no event index', '0027212650794450944'],
    ['a word', 'verdict-1'],
    ['an event index of the wrong width', '0027212650794450944-3'],
    ['an eleven digit event index', '0027212650794450944-00000000003'],
    ['an event index above 16 bits', '0027212650794450944-0000065536'],
    ['a transaction index above 16 bits', `${((6_335_939n << 32n) | (65_536n << 12n)).toString().padStart(19, '0')}-0000000000`],
    ['a ledger above 31 bits', `${(2n ** 31n << 32n).toString().padStart(19, '0')}-0000000000`],
    ['a sign', '-027212650794450944-0000000000'],
  ])('throws on %s rather than computing from it', (_label, id) => {
    expect(() => eventPosOf({ id })).toThrow(/position/);
  });
});
