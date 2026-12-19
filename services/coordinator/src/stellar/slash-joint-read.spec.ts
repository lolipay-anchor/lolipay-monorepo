import { Keypair, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { RecoveredFigureMovedError, StellarReadService, slashedLedgerKey } from './stellar-read.service';

const STAKING = 'CD2OHPGEJPZGV5JQJUV6C3HTU274HPIFR2SCV4TKMJM3J3YXEIB4GFOO';
const ESCROW = StrKey.encodeContract(Buffer.alloc(32, 7));
const TRADE_ID = 'ab'.repeat(32);
const CALLER = Keypair.random().publicKey();
const LP = Keypair.random().publicKey();

const CONTRACT_OWN_ENCODING_OF_SLASHED_KEY =
  '0000001000000001000000020000000f00000007536c6173686564000000000d00000020' + 'ab'.repeat(32);

const accountEntry = (seq: bigint) => ({ val: { type: 'account', value: { seqNum: seq } } });
const slashedEntry = (figure: bigint) => ({
  val: { type: 'contractData', value: { val: nativeToScVal(figure, { type: 'i128' }) } },
});

function build(reads: any[][]) {
  const svc = new StellarReadService({
    rpcUrl: 'x',
    networkPassphrase: 'Test SDF Network ; September 2015',
    stakingContractId: STAKING,
    escrowContractId: ESCROW,
  } as any);
  const getLedgerEntries = jest.fn();
  for (const entries of reads) getLedgerEntries.mockResolvedValueOnce({ entries });
  const getAccount = jest.fn();
  const sequences: string[] = [];
  (svc as any).createRpcServer = () => ({
    getLedgerEntries,
    getAccount,
    prepareTransaction: jest.fn(async (tx: any) => {
      sequences.push(tx.sequence);
      return { toXdr: () => 'prepared' };
    }),
  });
  return { svc, getLedgerEntries, getAccount, sequences };
}

describe('the slash envelope is built from one ledger read that carries both the sequence and the recovered figure', () => {
  it('asks for the account and the Slashed entry in ONE request and never reads the account on its own', async () => {
    const { svc, getLedgerEntries, getAccount } = build([[accountEntry(100n), slashedEntry(40n)]]);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n);
    expect(getLedgerEntries).toHaveBeenCalledTimes(1);
    expect(getLedgerEntries.mock.calls[0]).toHaveLength(2);
    expect(getAccount).not.toHaveBeenCalled();
  });

  it('asks for exactly the caller\'s account key and the staking contract\'s Slashed key for this trade', async () => {
    const { svc, getLedgerEntries } = build([[accountEntry(100n), slashedEntry(40n)]]);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n);
    const asked = getLedgerEntries.mock.calls[0].map((k: xdr.LedgerKey) => k.toXdr('hex'));
    const account = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(CALLER).xdrPublicKey() }));
    expect(asked).toEqual([account.toXdr('hex'), slashedLedgerKey(STAKING, TRADE_ID).toXdr('hex')]);
    expect(asked[1]).not.toBe(slashedLedgerKey(ESCROW, TRADE_ID).toXdr('hex'));
    expect(asked[1]).not.toBe(slashedLedgerKey(STAKING, 'cd'.repeat(32)).toXdr('hex'));
    expect(asked[0]).not.toBe(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(LP).xdrPublicKey() })).toXdr('hex'));
  });

  it('builds with the sequence of that same read, plus one', async () => {
    const { svc, sequences } = build([[slashedEntry(40n), accountEntry(100n)]]);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n);
    expect(sequences).toEqual(['101']);
  });

  it('refuses when the figure in that read is not the one the caller saw, and builds nothing', async () => {
    const { svc, sequences } = build([[accountEntry(100n), slashedEntry(60n)]]);
    const err = await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n).catch((e) => e);
    expect(err).toBeInstanceOf(RecoveredFigureMovedError);
    expect(err.recovered).toBe(60n);
    expect(sequences).toEqual([]);
  });

  it('an older read of the same state gives an envelope with the same sequence as the first, so only one of the two can land', async () => {
    const { svc, sequences } = build([
      [accountEntry(100n), slashedEntry(40n)],
      [accountEntry(100n), slashedEntry(40n)],
    ]);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 40n);
    expect(sequences).toEqual(['101', '101']);
  });

  it('an absent Slashed entry means nothing recovered: it passes with 0 and is refused with any other figure', async () => {
    const ok = build([[accountEntry(100n)]]);
    await expect(ok.svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 0n)).resolves.toBeDefined();
    const moved = build([[accountEntry(100n)]]);
    await expect(moved.svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 1n)).rejects.toBeInstanceOf(RecoveredFigureMovedError);
  });

  it('an answer with no account entry is an error and not a build', async () => {
    const { svc, sequences } = build([[slashedEntry(0n)]]);
    await expect(svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 0n)).rejects.toThrow(/could not load account/);
    expect(sequences).toEqual([]);
  });

  it('matches the entries by their type, not by their position', async () => {
    const { svc, sequences } = build([[slashedEntry(7n), accountEntry(9n)]]);
    await svc.buildSlashTx(CALLER, LP, TRADE_ID, 5n, 7n);
    expect(sequences).toEqual(['10']);
  });
});

describe('the Slashed ledger key is the contract\'s own encoding', () => {
  it('has the bytes the staking contract itself produces for DataKey::Slashed(trade id), taken from a soroban test run', () => {
    const key = slashedLedgerKey(STAKING, TRADE_ID);
    expect((key as any).value.key.toXdr('hex')).toBe(CONTRACT_OWN_ENCODING_OF_SLASHED_KEY);
  });

  it('is a persistent entry of the staking contract, and not of any other', () => {
    const key = (slashedLedgerKey(STAKING, TRADE_ID) as any).value;
    expect(xdr.ContractDataDurability.persistent.toXdr('hex')).toBe(key.durability.toXdr('hex'));
    expect(key.contract.value.toString('hex')).toBe(
      Buffer.from(StrKey.decodeContract(STAKING)).toString('hex'),
    );
  });
});
