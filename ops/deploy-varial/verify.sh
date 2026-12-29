#!/bin/bash -p
set -euo pipefail
PATH=/usr/bin:/bin
export LC_ALL=C
die() { echo "REFUSED: $*" >&2; exit 1; }
[[ "${HOME:-}" == /* ]] || die "HOME is not set to an absolute path"
bin=$HOME/.cargo/bin
[[ -x "$bin/stellar" ]] || die "there is no stellar at $bin/stellar"
unset STELLAR_RPC_URL STELLAR_NETWORK_PASSPHRASE
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd -P)
net=(--rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015")
names='ADMIN ADMIN_BACKUP ADMIN_BACKUP_2 RESOLVER ATTESTOR ESCROW_SALT STAKING_SALT RELEASE_TAG'
fixed='PLATFORM_WALLET=GDCPLKM7CKTQZVKJY4UXBNFLF6N3MT3ENKPTUG4FUGPIUTOQLXZISC6X
PAYMENT_ASSET=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
PLATFORM_FEE_BPS=30
DISPUTE_WINDOW=86400
MIN_STAKE=100000000
COOLDOWN_SECS=432000'
fixed_token=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA

stellar() { no_dotenv; "${clean[@]}" "$bin/stellar" "$@"; }
curl() { "${clean[@]}" curl -q "$@"; }
python3() { "${clean[@]}" python3 "$@"; }
git() { "${clean[@]}" GIT_NO_REPLACE_OBJECTS=1 GIT_CONFIG_NOSYSTEM=1 GIT_ATTR_NOSYSTEM=1 git --work-tree="$root" -c core.fsmonitor= "$@"; }
shasum() { env -i PATH=/usr/bin:/bin shasum "$@"; }

no_dotenv() {
  local dir=$work
  while :; do
    [[ ! -e "$dir/.env" && ! -L "$dir/.env" ]] || die "a .env file exists at $dir/.env, and stellar would load it"
    [[ "$dir" != / ]] || return 0
    dir=${dir%/*}
    dir=${dir:-/}
  done
}

same_as_commit() {
  local what=$1 rc=0 listed mode type blob path paths=() blobs=() bytes i
  shift
  git -C "$root" diff --cached --quiet --ita-visible-in-index HEAD -- "$@" || rc=$?
  (( rc != 1 )) || die "$what differ from the commit"
  (( rc == 0 )) || die "git cannot read the commit, exit code $rc"
  listed=$(git -C "$root" ls-tree -r HEAD -- "$@") || die "git cannot read the commit, exit code $?"
  [[ -n "$listed" ]] || die "$what are not in the commit"
  while read -r mode type blob path; do
    [[ "$mode" == 100644 || "$mode" == 100755 ]] || die "$path is not a plain file in the commit"
    blobs+=("$blob")
    paths+=("$path")
  done <<<"$listed"
  bytes=$(printf '%s\n' "${paths[@]}" | git -C "$root" hash-object --no-filters --stdin-paths) || die "$what differ from the commit"
  mapfile -t bytes <<<"$bytes"
  for i in "${!blobs[@]}"; do
    [[ "${bytes[i]}" == "${blobs[i]}" ]] || die "$what differ from the commit, first: ${paths[i]}"
  done
}
require_kit() {
  local extra
  extra=$(git -C "$root" ls-files --others --exclude-standard -- ops/deploy-varial) || die "git cannot list the files that are not in the commit"
  [[ -z "$extra" ]] || die "the files of the kit differ from the commit, first: ${extra%%$'\n'*}"
  same_as_commit "the files of the kit" ops/deploy-varial
}

require_release() {
  local refs type id name tags=()
  refs=$(git -C "$here" for-each-ref --points-at HEAD --format='%(objecttype) %(objectname) %(refname:strip=2)' refs/tags) || die "git cannot list the tags on HEAD"
  while read -r type id name; do
    [[ "$type" != tag ]] || tags+=("$name $id")
  done <<<"$refs"
  (( ${#tags[@]} > 0 )) || die "HEAD has no annotated tag, so $hashes is not anchored to a release. Check out the release tag and run build.sh again"
  (( ${#tags[@]} == 1 )) || die "${#tags[@]} annotated tags point at HEAD, so it is not clear which one is the release: ${tags[*]}"
  read -r tag release_id <<<"${tags[0]}"
  echo "tag: $tag $release_id"
  [[ "$tag" == "$RELEASE_TAG" ]] || die "the release tag on HEAD is $tag, but RELEASE_TAG in the config is $RELEASE_TAG"
  [[ "$(git -C "$here" cat-file tag "$release_id" | git -C "$here" hash-object -t tag --literally --stdin)" == "$release_id" ]] || die "tag $tag does not hash to its id $release_id"
}

require_tagged() {
  local message line shape='^[0-9a-f]{64}  lolipay_(escrow|staking)\.wasm$'
  message=$(git -C "$here" cat-file tag "$release_id") || die "git cannot read tag $tag"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ $shape ]] || die "$hashes has a line that is not a build hash: $line"
    grep -qxF -e "$line" <<<"$message" || die "the message of tag $tag does not contain: $line"
  done <"$hashes"
}

load_config() {
  local allowed=" $names " line name number=0
  [[ -f "$1" ]] || die "there is no such config file"
  while read -r line; do allowed+="${line%%=*} "; done <<<"$fixed"
  [[ -z "$rehearsal" ]] || allowed+="OUT_DIR WASM_DIR HASHES "
  unset $allowed OUT_DIR WASM_DIR HASHES
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    [[ ! "$line" =~ (^|[^A-Z2-7])S[A-Z2-7]{20,} ]] || die "config line $number holds a secret key. That key is burned: replace it and never use it again"
    [[ -z "$line" ]] && continue
    [[ "$line" =~ ^[A-Z0-9_]+=[A-Za-z0-9:./_-]*$ && "$allowed" == *" ${line%%=*} "* ]] || die "config line $number is not an allowed NAME=value"
    name=${line%%=*}
    [[ -z "${!name+set}" ]] || die "config line $number names $name a second time"
    printf -v "${line%%=*}" '%s' "${line#*=}"
  done <"$1"
  for name in $names; do
    printf -v "$name" '%s' "${!name:-}"
    [[ -n "${!name}" || ( "$name" == ADMIN_BACKUP_2 && "$phase" == deploy ) || ( "$name" == RELEASE_TAG && -n "$rehearsal" ) ]] || die "$name is empty"
  done
  while read -r line; do
    name=${line%%=*}
    [[ -n "$rehearsal" || "${!name:-${line#*=}}" == "${line#*=}" ]] || die "$name must be ${line#*=}"
    printf -v "$name" '%s' "${!name:-${line#*=}}"
  done <<<"$fixed"
}

[[ -z "${REHEARSAL+set}" ]] || die "REHEARSAL is set in the environment. Unset it. A rehearsal is chosen only with --rehearsal as the first argument"
rehearsal=
mode=real
[[ "${1:-}" != --rehearsal ]] || { rehearsal=1; mode=REHEARSAL; shift; }
[[ $# -eq 2 && "$2" =~ ^(deploy|final|no-device)$ ]] || die "usage: verify.sh [--rehearsal] <config.env> <deploy|final|no-device>"
phase=$2
load_config "$1"
roles=("$ADMIN" "$ADMIN_BACKUP" "$RESOLVER" "$ATTESTOR" "$PLATFORM_WALLET")
[[ -z "$ADMIN_BACKUP_2" ]] || roles+=("$ADMIN_BACKUP_2")
[[ -z "$(printf '%s\n' "${roles[@]}" | sort | uniq -d)" ]] || die "two roles share one key"
echo "mode: $mode"
[[ -z "$rehearsal" ]] || echo "REHEARSAL: fixed values and build hashes come from the config. This proves nothing about the real deployment." >&2
hashes=${HASHES:-$here/out/WASM.sha256}
[[ -s "$hashes" ]] || die "no $hashes; run build.sh on the tagged commit first"
tmp=$(mktemp -d)
tmp=$(cd "$tmp" && pwd -P)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/home" "$tmp/work"
work=$(cd "$tmp/work" && pwd -P)
clean=(env -i -C "$work" HOME="$tmp/home" PATH=/usr/bin:/bin STELLAR_NO_UPDATE_CHECK=1)
[[ -n "$rehearsal" ]] || { require_kit; require_release; require_tagged; }
token=$(stellar contract id asset --asset "$PAYMENT_ASSET" "${net[@]}")
[[ -n "$rehearsal" || "$token" == "$fixed_token" ]] || die "the USDC contract is not $fixed_token"
escrow=$(stellar contract id wasm --salt "$ESCROW_SALT" --source-account "$ADMIN" "${net[@]}")
staking=$(stellar contract id wasm --salt "$STAKING_SALT" --source-account "$ADMIN" "${net[@]}")
for pair in "lolipay_escrow $escrow" "lolipay_staking $staking"; do
  read -r name id <<<"$pair"
  stellar contract fetch --id "$id" "${net[@]}" --out-file "$tmp/$name.wasm" >/dev/null || die "cannot read the code of $name"
  stellar contract invoke --id "$id" --source-account "$ADMIN" --send=no "${net[@]}" -- get_config >"$tmp/$name.json" || die "cannot read the settings of $name"
  code=$(shasum -a 256 "$tmp/$name.wasm" | cut -d' ' -f1)
  grep -qxF -e "$code  $name.wasm" "$hashes" || die "the code of $name on chain is $code, which is not the tagged build"
  echo "ok   $name $id runs the tagged build $code"
done
for who in ADMIN RESOLVER PLATFORM_WALLET ATTESTOR; do
  curl -fsS --max-time 30 "https://horizon-testnet.stellar.org/accounts/${!who}" >"$tmp/$who.json" || die "cannot read account $who"
done
for who in ADMIN RESOLVER; do
  stellar ledger entry fetch account --account "${!who}" "${net[@]}" --output json >"$tmp/$who.rpc.json" || die "cannot read account $who through RPC"
done
python3 -I - "$tmp" "$token" "$escrow" "$ADMIN" "$RESOLVER" "$ATTESTOR" "$PLATFORM_WALLET" "$PLATFORM_FEE_BPS" "$DISPUTE_WINDOW" "$MIN_STAKE" "$COOLDOWN_SECS" "$ADMIN_BACKUP" "$ADMIN_BACKUP_2" "$phase" "$mode" <<'PY'
import json, sys
tmp, token, escrow, admin, resolver, attestor, wallet, fee, window, stake, cooldown, backup, backup_2, phase, mode = sys.argv[1:]
load = lambda n: json.load(open(f"{tmp}/{n}.json"))
e, s = load("lolipay_escrow"), load("lolipay_staking")
def horizon_shape(n):
    a = load(n)
    t = a["thresholds"]
    return {x["key"]: x["weight"] for x in a["signers"]}, (t["low_threshold"], t["med_threshold"], t["high_threshold"])
def rpc_shape(n):
    entries = load(f"{n}.rpc")["entries"]
    if not entries:
        return "no account"
    a = entries[0]["val"]["account"]
    master, *limits = bytes.fromhex(a["thresholds"])
    return {a["account_id"]: master, **{x["key"]: x["weight"] for x in a["signers"]}}, tuple(limits)
def shape(n):
    horizon, rpc = horizon_shape(n), rpc_shape(n)
    return horizon if horizon == rpc else {"Horizon": horizon, "RPC": rpc}
admin_shape = {
    "deploy": ({admin: 1, backup: 2}, (1, 1, 2)),
    "final": ({admin: 1, backup: 2, backup_2: 2}, (2, 2, 2)),
    "no-device": ({admin: 0, backup: 2, backup_2: 2}, (2, 2, 2)),
}[phase]
rows = [
    ("escrow.admin", e["admin"], admin), ("escrow.resolver", e["resolver"], resolver),
    ("escrow.usdc_token", e["usdc_token"], token), ("escrow.fiat_attestor", e["fiat_attestor"], attestor),
    ("escrow.default_platform_wallet", e["default_platform_wallet"], wallet),
    ("escrow.default_platform_fee_bps", e["default_platform_fee_bps"], int(fee)),
    ("escrow.dispute_window", e["dispute_window"], int(window)), ("escrow.paused", e["paused"], False),
    ("escrow.early_release_providers", e["early_release_providers"], []),
    ("staking.admin", s["admin"], admin), ("staking.resolver", s["resolver"], resolver),
    ("staking.admin != resolver", s["admin"] != s["resolver"], True),
    ("staking.usdc_token", s["usdc_token"], token), ("staking.escrow_contract", s["escrow_contract"], escrow),
    ("staking.min_stake", int(s["min_stake"]), int(stake)), ("staking.cooldown_secs", s["cooldown_secs"], int(cooldown)),
    ("staking.paused", s["paused"], False),
    (f"admin signers and thresholds, {phase}", shape("ADMIN"), admin_shape),
    ("resolver signers and thresholds", shape("RESOLVER"), ({resolver: 1}, (1, 1, 2))),
]
bad = 0
for name, got, want in rows:
    ok = got == want
    bad += not ok
    print("ok  " if ok else "FAIL", name, got if ok else f"got {got} want {want}")
print(f"mode {mode}: {len(rows) - bad}/{len(rows)} match")
sys.exit(1 if bad else 0)
PY
