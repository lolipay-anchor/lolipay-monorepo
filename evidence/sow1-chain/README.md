# SOW 1 on-chain evidence

This folder holds raw Stellar testnet records for lolipay's 44 orders, saved so they survive a future testnet reset. The 44 orders come from lolipay's order database, read on 2026-12-18. All 44 use one escrow contract, `CDKJ5OX2WY424DXPMYRGI2TCMTI5LFGLSLHSBKA5AODIGTS4R2TIDK3Z`. The content of each saved Horizon, RPC and indexer response is unchanged, but JSON keys are re-sorted.

When each part was fetched, in UTC:

| Part | Fetched |
|---|---|
| `deploy/`, `trades/`, and the RPC answer in `limits/` | 2026-12-18, about 11:14 to 11:15. The simulations ran at ledgers 6313761 to 6313771. |
| `tx/` | 2026-12-18, 16:11 to 16:17 |
| `tx-other/` and the two stellar.expert files in `limits/` | 2026-12-19, 06:36 to 06:37 |

## Files

| Path | Files | What it is |
|---|---|---|
| `orders.json` | 1 | The 44 orders. Kept fields are tradeId, contractId, status, flow, settlementTxHash, createdAt and settledAt. No internal ids, names, emails or payment data. Timestamps are UTC with no zone suffix. |
| `tx/<hash>.json` | 100 | One file per transaction on the escrow contract for these orders. Each holds the Horizon `transaction`, `operations` and `effects` responses. |
| `index.json` | 1 | Lists each transaction in `tx/` with its function, tradeId, ledger and time. |
| `trades/<tradeId>.json` | 44 | The `get_trade` simulation for each order, with the raw RPC response. The 36 trades that exist on chain also have the decoded result; the other 8 have the contract error instead. |
| `deploy/` | 5 | The four deploy transactions for the escrow and staking contracts, plus `derivation.json`. |
| `tx-other/<hash>.json` | 9 | The same format as `tx/`, for the 9 transactions of three trades that are not orders (see Counts). |
| `limits/` | 3 | The raw RPC answer for the escrow creation transaction, and two stellar.expert responses for the escrow contract: its summary and its list of 109 events. |

## Counts

Orders: 44. Orders with a settlementTxHash: 35, all distinct.

Transactions in `tx/` by function: create_trade 36, mark_fiat_paid 28, confirm_and_release 28, refund 8. Total 100. They span ledgers 4347336 to 4965887.

The 36 trades are those with an order in status RELEASED (28) or REFUNDED (8). The 8 other orders (5 EXPIRED, 3 CANCELLED) have no stored trade, and one REFUNDED order has no settlementTxHash in the database. Its refund is `114fcb1c7c2144e013fd10725694013195362780c4423fe9fcb786c02fe33f52` and is in `tx/`.

The escrow contract `CDKJ5OX2WY424DXPMYRGI2TCMTI5LFGLSLHSBKA5AODIGTS4R2TIDK3Z` has 39 create_trade transactions in total. Three trades on the contract are not among the 44 orders, so they are not in `tx/`. Their 9 transactions are saved in `tx-other/` and are all successful on Horizon:

| Trade | Transaction | Function | Time (UTC) |
|---|---|---|---|
| `3e57b62d3f7c...` | `0fe69ab687984b8a2d8e6b5eaf139be65940e1443c3007cd90fa8b54077ac4b6` | create_trade | 2026-08-31 17:09 |
| `3e57b62d3f7c...` | `fc589c4a83665958f6c7bae7ce49d53e3ca590335807b243d5073862ccb33bb1` | refund | 2026-12-18 11:36 |
| `6c722afa3ad6...` | `6f3d5d74b7bba22d06e9a6e402186d23d7cfdfdea50e08824f7afbc615b4c12d` | create_trade | 2026-09-01 19:40 |
| `6c722afa3ad6...` | `ab8daf15506a9739fccbb4d900333b290538c2ba1240f25d1d59375e0ffe977b` | mark_fiat_paid | 2026-09-01 19:40 |
| `6c722afa3ad6...` | `a7d4bdd55afe4133f95ebdb3d99d796172c3f0aa2d62842d12925ee008cd6998` | raise_dispute | 2026-09-01 19:46 |
| `6c722afa3ad6...` | `bb00d9a10af2c393395444e7311019c810f9ebbc57944b93186d088a26976edc` | resolve | 2026-09-01 19:46 |
| `a2e386f23367...` | `5c9ba575bad8bb31efaf036ff42c5ee1be257fbe6cf069e8e177058e7b9468cc` | create_trade | 2026-09-02 03:24 |
| `a2e386f23367...` | `27aaf851ac56d1650964058d5847368b42881961a40e0888b562cd602d85eb4a` | mark_fiat_paid | 2026-09-02 03:25 |
| `a2e386f23367...` | `7fa5ae7e1e531c53d89d28abf287f0f12aadd3963aabe62ade2f1c5e21d6da2f` | confirm_and_release | 2026-09-02 03:26 |

That is 3 creates, 2 marks, 1 release, 1 dispute, 1 resolve and 1 refund. The only dispute and resolve on this contract are on trade `6c722afa...`. No order trade has a dispute or resolve transaction.

The contract-wide totals come from stellar.expert, a third-party indexer. Its event list for the escrow, fetched 2026-12-19 06:36 UTC from `https://api.stellar.expert/explorer/testnet/contract/CDKJ5OX2WY424DXPMYRGI2TCMTI5LFGLSLHSBKA5AODIGTS4R2TIDK3Z/events?order=asc&limit=200`, has 109 events: trade_created 39, fiat_paid 30, released 29, refunded 9, disputed 1, resolved 1. Each event id starts with the id of the Horizon operation that emitted it. The 109 operation ids in `tx/` and `tx-other/` (100 plus 9) are exactly those 109 event ids.

## Simulation results

`get_trade` was simulated for all 44 trades. 36 returned the stored trade (28 RELEASED, 8 REFUNDED). 8 returned `Error(Contract, #5)`, which is TradeNotFound (5 EXPIRED, 3 CANCELLED).

The simulations ran on 2026-12-18 at about 11:14 UTC. At that time all 36 stored simulations of order trades listed one entry under `archived_soroban_entries` in their transaction data, which means the stored trade entries were archived then.

## Check one trade

1. Pick a `tradeId` in `orders.json`, for example `a3dedd51ccc08e32958457260fb3e895c8df1dd2017645c472d57799efed3190`.
2. Find its rows in `index.json`. This one has three: create_trade, mark_fiat_paid and confirm_and_release, each with a hash.
3. Open `https://horizon-testnet.stellar.org/transactions/<hash>` for each hash and compare it with `tx/<hash>.json`.
4. Compare the trade with `trades/<tradeId>.json`, which holds the contract's own record of it.

In that record, `status` is a code from `contracts/escrow/src/types.rs`: 0 Funded, 1 FiatPaid, 2 Released, 3 Refunded, 4 Disputed. `flow` is 0 for a top-up and 1 for a withdrawal. Order status RELEASED should show status 2, and REFUNDED should show 3.

## Deploy transactions

The admin account `GBCUZOOJ6W3BWPDW53QL3UDSXTGZNITUS32ZK7GE5ZQSLN7YUVOBHKJT` made four transactions on 2026-08-26 at about 15:40 UTC that created the escrow and staking contracts. The orders use the escrow only: none of the 109 escrow transactions mentions the staking contract. The staking contract was deployed by the same account at the same time. Earlier creates from June and July belong to older deployments and are not included.

| Role | Transaction |
|---|---|
| Escrow wasm upload | `b210072f6df2a89ac1b76ef37243735a25e7d0eaab2d1b252f694d43cc03f8f5` |
| Escrow create | `c9a13daad397415b59d07cbfe71719a55097fe5aae749a54d9be1ba49516ef85` |
| Staking wasm upload | `679a8a622cde8757ea60e39ee470c78436a2048197da20bb7ffe5c90d14a76fc` |
| Staking create | `237d28420b67bdea4633c512c10802805eaa7617ef4565ba7141f508953b6791` |

`derivation.json` shows that the creation salts derive `CDKJ5OX2...` (escrow) and `CAVJAMGCNBJQIDE6U7DHGYIWUREBOYH6PI2GWERLCF2DV6AGRAZOUBG2` (staking), and that the sha256 of each uploaded wasm equals the hash used in the matching create.

## Not captured

Horizon returns no `result_meta_xdr` for these transactions. The Soroban RPC no longer has them: `getTransaction` returns NOT_FOUND, because its oldest ledger was 6192801. The saved answer in `limits/` is for the escrow creation transaction at ledger 4347082, and the order transactions are in ledgers 4347336 to 4965887. Horizon and RPC contract events and ledger meta are therefore not captured. The only copy of the contract's events here is the indexer's list in `limits/`.

## Public data in these files

`tx/`, `tx-other/`, `trades/` and the events file in `limits/` contain public Stellar addresses as recorded on chain: users, liquidity providers, and the admin, fiat attestor, resolver and platform fee accounts. They also contain amounts. They contain no internal order ids or personal data from the database.

## How it was fetched

Orders came from a read-only query of the `Order` table. For each transaction hash H:

    GET https://horizon-testnet.stellar.org/transactions/H
    GET https://horizon-testnet.stellar.org/transactions/H/operations?limit=200
    GET https://horizon-testnet.stellar.org/transactions/H/effects?limit=200

Each fetch checks that the hash matches, the transaction succeeded, fewer than 200 records came back, and an operation carries that hash. Transactions were found with `GET /accounts/<account>/operations?order=asc&limit=200` and filtered to calls on the escrow contract, then checked against the indexer's event list.

Simulations, in two steps. First build the call, which writes the unsigned transaction to `tx.xdr`:

    TRADE_ID=<paste a tradeId here>
    stellar contract invoke --id CDKJ5OX2WY424DXPMYRGI2TCMTI5LFGLSLHSBKA5AODIGTS4R2TIDK3Z --source-account GBCUZOOJ6W3BWPDW53QL3UDSXTGZNITUS32ZK7GE5ZQSLN7YUVOBHKJT --network testnet --build-only -- get_trade --trade_id "$TRADE_ID" > tx.xdr

Then send it to the RPC:

    curl -s https://soroban-testnet.stellar.org -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"simulateTransaction\",\"params\":{\"transaction\":\"$(cat tx.xdr)\"}}"
