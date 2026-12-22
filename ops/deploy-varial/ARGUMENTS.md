# Constructor arguments for the new deployment

Status: the contract code is the same as the old deployment. The hashes become final when the release tag exists.

"Fixed forever" means no function can change it after deploy. The contracts cannot be upgraded, so a wrong value means deploying again. `prepare.sh` and `verify.sh` carry the token, platform wallet, fee, dispute window, minimum stake and cooldown themselves and refuse a config with other values.

## Escrow, `contracts/escrow/src/lib.rs`, `__constructor`

| Argument | Value | Fixed forever | Where the value comes from |
|---|---|---|---|
| `admin` | `<new Varial admin G…>` | No. `set_config`, signed by the old and the new admin | New account, created in Varial |
| `usdc_token` | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | **Yes** (`TokenImmutable`) | Derived from Circle's testnet issuer `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` with `stellar contract id asset`. The live old escrow and staking return the same address. It is not the old TUSDC |
| `resolver` | `<new Varial resolver G…>` | No. `set_config` by the admin | New account, created in Varial |
| `default_platform_fee_bps` | `30` (0.30%) | No. At most 500 | Live old `get_config` |
| `default_platform_wallet` | `GDCPLKM7CKTQZVKJY4UXBNFLF6N3MT3ENKPTUG4FUGPIUTOQLXZISC6X` | **Yes** (`WalletImmutable`) | Live old `get_config`. See "Platform wallet" |
| `dispute_window` | `86400` (24 hours) | No. Allowed range 3600 to 86400 | Live old `get_config`, and the SOW promises 24 hours |
| `fiat_attestor` | `<NEW attestor G…, generated for this deployment>` | **Yes** (`InvalidConfig`) | The contract fixes this address for ever, so each deployment gets its own new key |

The escrow also starts with `paused = false` and an empty `early_release_providers`. Neither is an argument.

## Staking, `contracts/staking/src/lib.rs`, `__constructor`

| Argument | Value | Fixed forever | Where the value comes from |
|---|---|---|---|
| `admin` | Same admin as the escrow | No. `set_config`, signed by the old and the new admin | |
| `usdc_token` | Same token as the escrow | **Yes** (`TokenImmutable`) | `prepare.sh` refuses if the live escrow holds another token |
| `resolver` | Same resolver as the escrow | No. `set_config` by the admin | The contract does **not** check that admin and resolver differ. `prepare.sh` and `verify.sh` do |
| `escrow_contract` | The new escrow id, printed by `prepare.sh check` | **Yes** (returns `TokenImmutable`) | Derived from the admin address and `ESCROW_SALT` |
| `min_stake` | `100000000` (10 USDC, 7 decimals) | No. Must be above 0 | Live old `get_config` |
| `cooldown_secs` | `432000` (5 days) | No. Allowed range 345601 to 7776000 | Live old `get_config` |

## Order

Escrow first, then staking. There is no circular dependency: staking needs the escrow id, and the escrow has no reference to staking. The August deployment used the same order.

## Platform wallet

Every release pays the platform fee to this address, so a release fails if the account is missing or has no USDC trustline. This was rehearsed: the release was refused with token error 13, and it worked once the trustline was back.

On 2026-12-18 the proposed address existed on testnet with an authorized USDC trustline. **Confirm that its holder still has the key before deploy**, because the address cannot be changed later.

## Attestor

Generate a new key for this deployment and give only its public address to the config. The account must exist on testnet before deploy, because it signs its own transactions. `prepare.sh` checks this.

The refund fee payer and the SEP-10 signing key are also replaced for this deployment. The new SEP-10 key changes `SIGNING_KEY` in `stellar.toml`. Neither is a contract argument.

## Signers

| Account | Signers and weights | Low / medium / high | Effect |
|---|---|---|---|
| Admin, until A has signed | device 1, offline key A 2 | 0 / 1 / 2 | `check` and every deploy step refuse this shape until `prove-backup` has run. The proof that A can sign is the `prove-backup` transaction on Horizon, with A's account as source. The thresholds alone prove nothing |
| Admin, at deploy | device 1, offline key A 2 | 1 / 1 / 2 | The device alone can deploy and call the contracts. It cannot change the signers |
| Admin, before the cutover | device 1, offline keys A 2 and B 2 | 2 / 2 / 2 | The device alone can do nothing, not even use up the account's sequence number. A or B alone can do everything |
| Resolver | one key 1 | 1 / 1 / 2 | Contract calls work. No key reaches 2, so the signers can **never** be changed again. This is by choice: a lost resolver is replaced with `set_config` |

Contract authorization checks the medium threshold (`soroban-env-host` 26.1.3, `account_contract.rs:242`).

**Until the final admin row is set, a stolen admin device can move the admin role to the thief's own account.** The rehearsal did this on both contracts with the device key as the only admin signature (`207599190c55874cac0715bfe9b47c80f9b5b2938fd211ed1b3f72e1df52fc7f`, `e574bc048e09b79820e743df28072ba2c447e26f4a93526d40a200ba6b427deb`). In the final shape the same device is refused.

A and B each pay for their own transactions. The transaction source is the offline key's account and the operation source is the admin account, so one signature is enough and the admin account's sequence number does not matter. Both accounts need testnet XLM.

After key A, no key is added before it has signed `prove-key`, a transaction on its own account that sets its master weight to the 1 it already has. So a key that cannot sign never becomes an admin signer. The order is in README, sections 7 and 8.

## Checks that `prepare.sh` makes

- Admin, offline keys A and B, resolver, attestor and platform wallet are six different addresses, and none is one of six old keys.
- The fixed values above are used, and the USDC contract id is the one in the table.
- Nothing that looks like a secret key is accepted, and a refused value is never printed.
- An answer from Horizon about an account is used only if its thresholds and weights are whole numbers from 0 to 255 and every signer name is a whole key with a correct check sum. Otherwise the step refuses.
- The signers and thresholds on chain are the ones the step needs. It refuses to raise low and medium without key B.
- The signer of an admin step has weight 2 on the admin account **on chain**. The config is not asked for that, so a new offline key can sign before the config changes.
- A new offline key holds no other role and is not the live resolver of either contract. Its account has only its own key, and Horizon shows the exact `prove-key` transaction as successful, sent from that account. Both are checked again right before the key is added. The hash is kept in `out/prove-key.<address>.hash`, so both steps must run on the same computer.
- A key that was ever a signer of the admin account is never added again, by `final-admin-signers` or by `add-offline-key`. `prepare.sh` reads up to 10,000 entries of the account's history on Horizon, oldest first. If the history is longer or does not start at the account's creation, it prints a warning instead of refusing, so that small payments from a stranger cannot block the step.
- `add-offline-key` and `remove-offline-key` work only at 2 / 2 / 2 with weight 2 for the signer. Otherwise they refuse and name `repair-admin`. `prove-key`, `add-offline-key` and `remove-offline-key` refuse first of all when the admin account lists a signer or a weight that does not belong to the config. Only the key named as new or old in the command may be missing from the config. So after `add-offline-key` the new key must be in the config before the old one can be removed. `remove-offline-key` also refuses unless both offline keys of the config are on the account with weight 2, and it refuses a key that is still in the config. So at least two offline keys stay. It always prints that the old key is not in the config, and what to do if you do not know that key.
- `repair-admin` signs only with `ADMIN_BACKUP` or `ADMIN_BACKUP_2` from the config, and only if that key alone reaches the high threshold on chain. In one transaction it sets that key to weight 2, every other signer of any type to 0, the thresholds to 2 / 2 / 2, and a raised device back to 1. A removed device stays removed. It refuses only when the account already has exactly that shape, and then leaves no file. A thief can put the account back into the shape before README section 7, so there it repairs and prints a warning.
- `remove-device` refuses when the high threshold is above 2, and `admin-call`, `set-resolver` and `restore-settings` when the medium threshold is above 2, because one offline key would not be enough.
- `set-resolver` writes every setting back. It refuses when a setting on chain, other than the resolver and `paused`, differs from the config or the fixed values. It prints the admin, `paused`, the fee and the early-release list.
- `restore-settings` writes the same values of one contract back, with `RESOLVER` from the config. It refuses no value because it differs, but prints each one before and after. `paused` keeps the value it has on chain. It refuses when the contract names another admin, because no offline key can change it then, and when `RESOLVER` has not signed `resolver-signers`. It works only at 2 / 2 / 2 without signers outside the config. It cannot tell whether `repair-admin` was run: a stolen key that is still in the config does not stop it.
- The settings read from a contract are used only if each has the form it must have. Otherwise the step refuses.
- So if you choose to change the fee, the dispute window, the early-release list, the minimum stake or the cooldown on chain, change `prepare.sh` and `verify.sh` in the same step, on every computer that uses them. The early-release list is the fixed `[]` in both scripts. Until then `verify.sh` fails, `restore-settings` would undo the change, and `set-resolver` refuses, also when the resolver key is stolen.
- A new resolver is not a signer of the admin account, and has already signed `resolver-signers`.
- The platform wallet has a working USDC trustline.
- `signed-by` changes nothing. `who-signed.py` computes the hash of each transaction itself, refuses when Horizon names another one, reads the signatures from the transaction itself, stops when the history repeats, and checks every signature with the full public key, so a key that only shares the last four bytes does not count. An authorization entry counts only if it acts for the admin account, belongs to this call, had not expired in the ledger of the transaction, and its signature is valid. An entry that names the admin account in a form the script cannot judge ends in `REFUSED … Do not guess`, whatever else is signed, and in `UNCLEAR` in the list. Expired entries and entries for another call or another account are ignored. So a change that was sent through another contract shows `no` for every key: do not guess then either. With a hash it also says whether the transaction succeeded. Without a hash it lists every transaction with an operation that acts as the admin account, oldest first, also those that no known key signed. A page that cannot be read ends in `REFUSED`. It trusts Horizon for which transactions are in that history, for their ledger and time, and for whether they succeeded.
- The code matches the hashes of the tagged build.
- The live escrow matches before staking is prepared.

~~The network is fixed to testnet in three scripts here, so change them together: `horizon`, `net` and the fixed values at the top of `prepare.sh`, `net` and the Horizon address in `verify.sh`, and `HORIZON` and `NETWORK` in `who-signed.py`. The links and the passphrase in README name testnet too. `horizon` and `rpc` in `ops/admin-check/check.sh` must match them.~~

Corrected 2026-12-21: `net` no longer names a network, so a user-defined `testnet` in the stellar config cannot redirect it. The network is fixed to testnet in three scripts here, so change them together: `horizon`, `net` (the testnet RPC URL and passphrase) and the fixed values at the top of `prepare.sh`, `net` (the same two values) and the Horizon address in `verify.sh`, and `HORIZON` and `NETWORK` in `who-signed.py`. The links, the passphrase and the RPC URL in README's manual read commands name testnet too. `horizon` and `rpc` in `ops/admin-check/check.sh` must match them.

`verify.sh` reads the signers and thresholds of the admin and the resolver twice, from Horizon and through RPC. If the two differ, the row fails and shows both.

~~`REHEARSAL=1` turns off the fixed values and lets the config name other build hashes. Both scripts then print a warning. Never use it for the real deployment.~~

Corrected 2026-12-21: a rehearsal is chosen only with `--rehearsal` as the first argument of `prepare.sh` or `verify.sh`. It turns off the fixed values and the release-tag check, lets the config name other build hashes, and makes both scripts print `mode: REHEARSAL` (`prepare.sh` with two spaces, `mode:  REHEARSAL`) and a warning. A `REHEARSAL` variable in the environment, even an empty one, makes both scripts refuse. Never use rehearsal for the real deployment.

~~Added 2026-12-22: all three scripts run under `/bin/bash -p`, so functions and `BASH_ENV` from the environment are ignored. `PATH` is `/usr/bin:/bin`, and `stellar` and `rustc` are called by full path from `$HOME/.cargo/bin`. Only `stellar contract build` in `build.sh` gets `$HOME/.cargo/bin` first in its `PATH`, because it starts `cargo` by name. Every child runs under `env -i`. `verify.sh` and `prepare.sh` run each child in an empty folder of their own, because `stellar` reads a dot-env file from its folder or any folder above it; they refuse if one exists there. `build.sh` must run `stellar contract build` from the repository, so it refuses if one exists there or above. The release tag is the one annotated tag on HEAD, and more than one is refused. `build.sh` compares the raw bytes of every committed source file with the commit, so git filters, fsmonitor and `core.worktree` cannot hide an edit.~~

~~Corrected 2026-12-22, round 3, because "every child runs under `env -i`" was false: `verify.sh` and `prepare.sh` called `shasum` with the full environment. All three scripts run under `/bin/bash -p`, so functions and `BASH_ENV` from the environment are ignored. `PATH` is `/usr/bin:/bin`, and `stellar` and `rustc` are called by full path from `$HOME/.cargo/bin`. Only `stellar contract build` in `build.sh` gets `$HOME/.cargo/bin` first in its `PATH`, because it starts `cargo` by name. `git`, `stellar`, `rustc`, `curl`, `python3` and `shasum` run under `env -i`. `git` also runs with `GIT_NO_REPLACE_OBJECTS=1`, so a replace ref in `.git` cannot swap the commit or the tag object that is checked while the printed ids stay the real ones. The other programs the scripts start, such as `grep`, `cut` and `sort`, are not wrapped and get the environment of the shell. `verify.sh` and `prepare.sh` start `stellar`, `git`, `curl` and `python3` in an empty folder of their own, because `stellar` reads a dot-env file from its folder or any folder above it; they refuse if one exists there. `build.sh` must run `stellar contract build` from the repository, so it refuses if one exists there or above. The release tag is the one annotated tag on HEAD, and more than one is refused. `build.sh` compares the raw bytes of every committed source file with the commit, so git filters, fsmonitor and `core.worktree` cannot hide an edit.~~

Corrected 2026-12-22, round 4, because the paragraph above read as if `GIT_NO_REPLACE_OBJECTS=1` protected all repository data. All three scripts run under `/bin/bash -p`, so functions and `BASH_ENV` from the environment are ignored. `PATH` is `/usr/bin:/bin`, and `stellar` and `rustc` are called by full path from `$HOME/.cargo/bin`. Only `stellar contract build` in `build.sh` gets `$HOME/.cargo/bin` first in its `PATH`, because it starts `cargo` by name. `git`, `stellar`, `rustc`, `curl`, `python3` and `shasum` run under `env -i`. `git` also runs with `GIT_NO_REPLACE_OBJECTS=1`, so a replace ref in `.git` cannot swap the commit or the tag object that is checked while the printed ids stay the real ones. That closes one route, not the class. A tag object rewritten in place under its own id is a second route, so after the release tag is found each script hashes the bytes of the tag object again and refuses with `tag … does not hash to its id …` unless they hash to that id. A commit or tree rewritten in place under its own id is then refused by the message check, because the build from the rewritten sources does not match the hashes in the real tag message. The other programs the scripts start, such as `grep`, `cut` and `sort`, are not wrapped and get the environment of the shell. `verify.sh` and `prepare.sh` start `stellar`, `git`, `curl` and `python3` in an empty folder of their own, because `stellar` reads a dot-env file from its folder or any folder above it; they refuse if one exists there. `build.sh` must run `stellar contract build` from the repository, so it refuses if one exists there or above. The release tag is the one annotated tag on HEAD, and more than one is refused. `build.sh` compares the raw bytes of every committed source file with the commit, so git filters, fsmonitor and `core.worktree` cannot hide an edit.

~~**The limit.** The kit trusts the environment of the shell that starts it. The dynamic loader, and interpreters such as perl, read that environment before the first line of the program they run, and the scripts themselves use `HOME` to find `stellar` and `rustc`. A check inside a script runs after all of that, so the scripts do not check the variables the loader and the interpreters read. Start the kit from a fresh login shell, as README section 2 says.~~

Corrected 2026-12-22, round 4, because its perl example no longer applies (`shasum` now runs under `env -i`), and the limit left out files under `HOME` and the clone itself. **The limit.** The kit trusts the environment of the shell that starts it. The dynamic loader reads that environment before the first line of the program it runs, and the scripts themselves use `HOME` to find `stellar` and `rustc`. A check inside a script runs after all of that, so the scripts do not check the variables the loader reads. Start the kit from a fresh login shell, as README section 2 says.

The kit also trusts the operator account and the clone. Anyone who can write the clone or `HOME` can also edit the kit's own files in `ops/deploy-varial`, such as `build.sh`, `verify.sh`, `prepare.sh` and `who-signed.py`, and no check compares those files with the commit. So the git checks defend against a stale or mistaken tree, not a hostile one. Files under `HOME` that the kit trusts include `~/.gitconfig`, `~/.cargo`, `~/.rustup`, and `~/lolipay-release` with its `.git`. A fresh login removes variables exported by hand; it does not help if those files are hostile.

Known limits, not built:

- ~~`git ls-files` runs without `-z`. A path with a non-ASCII character comes out quoted and is refused as `a contract source in the commit cannot be read from disk`. This fails closed.~~
- Corrected 2026-12-22, round 4: a path with a non-ASCII character is compared correctly; a refusal names it in git's quoted form, for example `contract sources differ from the commit, first: "contracts/escrow/src/\303\251.rs"`.
- The tag lookup does not assert that git found the kit's own repository. If the kit's `.git` is broken and a folder above it is a git repository, git reads the tags of that repository.
- `verify.sh` and `prepare.sh` look for a dot-env file once before each `stellar` call, and `who-signed.py` starts `stellar` many times after one look. On a computer with other users, one of them can create such a file in `/tmp` between the look and the start.

It does **not** check that admin, resolver and attestor are absent from the `Lp` table and from user wallets. That needs a database query. It also cannot tell whether two accounts share a recovery phrase.
