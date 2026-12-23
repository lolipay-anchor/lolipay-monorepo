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
horizon=https://horizon-testnet.stellar.org
net=(--rpc-url https://soroban-testnet.stellar.org --network-passphrase "Test SDF Network ; September 2015")
names='ADMIN ADMIN_BACKUP ADMIN_BACKUP_2 RESOLVER ATTESTOR ESCROW_SALT STAKING_SALT RELEASE_TAG'
fixed='PLATFORM_WALLET=GDCPLKM7CKTQZVKJY4UXBNFLF6N3MT3ENKPTUG4FUGPIUTOQLXZISC6X
PAYMENT_ASSET=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
PLATFORM_FEE_BPS=30
DISPUTE_WINDOW=86400
MIN_STAKE=100000000
COOLDOWN_SECS=432000'
fixed_token=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
old_keys='GBCUZOOJ6W3BWPDW53QL3UDSXTGZNITUS32ZK7GE5ZQSLN7YUVOBHKJT
GBDAT5C6MBMHCFEHERC6KRDTZUORG6W55D47HIPFVQS5DKMZKJPAFC3R
GD2XB6Q3SQYGTCUPA5W357H4NNKQ2F4XGTILDM6EJH2F37YQOLOPTPP2
GAANO56LEGTZMZQLOLHYDJRY6CXUEYXDFT753MCSJMFROG5CLPLNS2TA
GA3HXXEEV5SSEIVYNV662BXFVWRGPFRUFV6BAEZ34DVBHINOQ233JPC7
GBS7GJRD4NXT6GNEP7ODBMK63P72NRML6NQMJSG7ZNHIUYJW2XJCM64C'
steps="steps: admin-signers prove-backup resolver-signers check upload-escrow deploy-escrow upload-staking deploy-staking final-admin-signers
  prove-key <new key>
  add-offline-key <signer> <new key>
  remove-offline-key <signer> <old key>
  signed-by [transaction hash]
  repair-admin <signer>
  remove-device <signer>
  admin-call <signer> <escrow|staking> <function> [--argument value ...]
  set-resolver <signer> <escrow|staking> <new resolver>
  restore-settings <signer> <escrow|staking>"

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
  [[ -s "$hashes" ]] || die "no $hashes; run build.sh on the tagged commit first"
  message=$(git -C "$here" cat-file tag "$release_id") || die "git cannot read tag $tag"
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ $shape ]] || die "$hashes has a line that is not a build hash: $line"
    grep -qxF -e "$line" <<<"$message" || die "the message of tag $tag does not contain: $line"
  done <"$hashes"
}

refuse_secret() {
  [[ ! "$2" =~ (^|[^A-Z2-7])S[A-Z2-7]{20,} ]] || die "$1 holds a secret key. That key is burned: replace it and never use it again"
}

require_address() {
  [[ "$2" =~ ^G[A-Z2-7]{55}$ ]] && return
  [[ -n "$2" ]] || die "$1 is empty"
  [[ "$2" != S* ]] || die "$1 holds a secret key. That key is burned: replace it and never use it again"
  die "$1 is not a public address"
}

load_config() {
  local allowed=" $names " line name number=0
  [[ -f "$1" ]] || die "there is no such config file"
  while read -r line; do allowed+="${line%%=*} "; done <<<"$fixed"
  [[ -z "$rehearsal" ]] || allowed+="OUT_DIR WASM_DIR HASHES "
  unset $allowed OUT_DIR WASM_DIR HASHES
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    refuse_secret "config line $number" "$line"
    [[ -z "$line" ]] && continue
    [[ "$line" =~ ^[A-Z0-9_]+=[A-Za-z0-9:./_-]*$ && "$allowed" == *" ${line%%=*} "* ]] || die "config line $number is not an allowed NAME=value"
    name=${line%%=*}
    [[ -z "${!name+set}" ]] || die "config line $number names $name a second time"
    printf -v "${line%%=*}" '%s' "${line#*=}"
  done <"$1"
  for name in $names; do
    printf -v "$name" '%s' "${!name:-}"
    [[ -n "${!name}" || "$name" == ADMIN_BACKUP_2 || ( "$name" == RELEASE_TAG && -n "$rehearsal" ) ]] || die "$name is empty"
  done
  while read -r line; do
    name=${line%%=*}
    [[ -n "$rehearsal" || "${!name:-${line#*=}}" == "${line#*=}" ]] || die "$name must be ${line#*=}"
    printf -v "$name" '%s' "${!name:-${line#*=}}"
  done <<<"$fixed"
}

require_distinct() {
  local all=("$ADMIN" "$ADMIN_BACKUP" "$RESOLVER" "$ATTESTOR" "$PLATFORM_WALLET") name
  for name in ADMIN ADMIN_BACKUP RESOLVER ATTESTOR PLATFORM_WALLET ADMIN_BACKUP_2; do
    [[ "$name" == ADMIN_BACKUP_2 && -z "$ADMIN_BACKUP_2" ]] && continue
    require_address "$name" "${!name}"
    [[ $'\n'"$old_keys"$'\n' != *$'\n'"${!name}"$'\n'* ]] || die "$name belongs to the old deployment"
  done
  [[ -z "$ADMIN_BACKUP_2" ]] || all+=("$ADMIN_BACKUP_2")
  [[ -z "$(printf '%s\n' "${all[@]}" | sort | uniq -d)" ]] || die "two roles share one key"
  [[ "$ESCROW_SALT" =~ ^[0-9a-f]{64}$ && "$STAKING_SALT" =~ ^[0-9a-f]{64}$ && "$ESCROW_SALT" != "$STAKING_SALT" ]] || die "salts must be two different 64-digit hex values"
}

account_json() {
  local account
  account=$(curl -fsS --max-time 30 "$horizon/accounts/$1") || die "cannot read account $1 on testnet"
  python3 -I -c '
import base64, binascii, json, re, sys
account = json.load(sys.stdin)
def whole(key):
    raw = base64.b32decode(key + "=" * (-len(key) % 8))
    size = 39 + (int.from_bytes(raw[33:37], "big") + 3) // 4 * 4 if key[0] == "P" else 35
    return re.fullmatch("[GTXP][A-Z2-7]{55,164}", key) and raw[0] % 8 == 0 and len(raw) == size and binascii.crc_hqx(raw[:-2], 0) == int.from_bytes(raw[-2:], "little")
small = lambda number: type(number) is int and 0 <= number <= 255
sys.exit(not (all(small(account["thresholds"][name + "_threshold"]) for name in ("low", "med", "high"))
              and all(small(signer["weight"]) and whole(signer["key"]) for signer in account["signers"])))' <<<"$account" 2>/dev/null \
    || die "cannot read account $1: the answer from Horizon does not have the form of an account. Run this step again. If it stays, do not sign anything"
  echo "$account"
}

account_state() {
  local account
  account=$(account_json "$1") || exit 1
  python3 -I -c '
import json, sys
account = json.load(sys.stdin)
print("/".join(str(int(account["thresholds"][name + "_threshold"])) for name in ("low", "med", "high")))
print("\n".join(sorted("%s=%s" % (s["key"], s["weight"]) for s in account["signers"])))' <<<"$account"
}

has_signers() {
  local thresholds=$1 account=$2 state
  shift 2
  state=$(account_state "$account") || exit 1
  [[ "$state" == "$thresholds"$'\n'"$(printf '%s\n' "$@" | LC_ALL=C sort)" ]]
}

wrong_state() { die "signers or thresholds of $1 are not what this step needs"; }

require_final_state() {
  admin_state=$(account_state "$ADMIN")
  require_known_signers "${1:-}"
  [[ "${admin_state%%$'\n'*}" == 2/2/2 ]] || die "this step needs thresholds 2/2/2 on the admin account. After section 7 that means somebody changed them: run repair-admin with the offline key you still trust"
}

require_known_signers() {
  local line
  while read -r line; do
    case "$line" in
      "$ADMIN=0" | "$ADMIN=1" | "$ADMIN_BACKUP=2" | "$ADMIN_BACKUP_2=2" | "${1:-}=2") ;;
      *) die "the admin account lists $line (key and weight), which does not belong to the config. If you added that key yourself, write it into the config first. Otherwise somebody changed the account: run repair-admin with the offline key you still trust" ;;
    esac
  done <<<"${admin_state#*$'\n'}"
}

require_reach() {
  local limits=()
  IFS=/ read -ra limits <<<"${admin_state%%$'\n'*}"
  [[ "${limits[$1]:-}" =~ ^[0-9]+$ ]] || die "the limits of the admin account are not numbers. Do not sign anything"
  [[ "${limits[$1]}" -le 2 ]] || die "the admin account now needs weight ${limits[$1]} for this step and an offline key has 2. Somebody changed the account: run repair-admin with the offline key you still trust"
}

is_offline_key() {
  [[ $'\n'"$admin_state"$'\n' == *$'\n'"$1=2"$'\n'* ]]
}

is_admin_signer() {
  [[ "$admin_state" == *"$1="* ]]
}

require_configured() {
  [[ "$1" == "$ADMIN_BACKUP" || "$1" == "$ADMIN_BACKUP_2" ]] || die "$1 is not ADMIN_BACKUP or ADMIN_BACKUP_2 in the config. Check the address. If it is a key you added yourself, write it into the config first"
}

require_offline_key() {
  require_address "the signer" "$1"
  admin_state=${admin_state:-$(account_state "$ADMIN")}
  is_offline_key "$1" || {
    require_configured "$1"
    die "$1 does not have weight 2 on the admin account. If it had weight 2 before, somebody changed the account: run repair-admin with the offline key you still trust"
  }
  account_json "$1" >/dev/null
}

require_trustline() {
  local account
  account=$(account_json "$PLATFORM_WALLET") || exit 1
  python3 -I -c '
import json, sys
code, issuer = sys.argv[1].split(":")
ok = any(b.get("asset_code") == code and b.get("asset_issuer") == issuer and b.get("is_authorized") and float(b["limit"]) > float(b["balance"]) for b in json.load(sys.stdin)["balances"])
sys.exit(0 if ok else 1)' "$PAYMENT_ASSET" <<<"$account" || die "platform wallet has no usable trustline for $PAYMENT_ASSET"
}

require_gate() {
  has_signers 1/1/2 "$ADMIN" "$ADMIN=1" "$ADMIN_BACKUP=2" || wrong_state "$ADMIN"
  has_signers 1/1/2 "$RESOLVER" "$RESOLVER=1" || wrong_state "$RESOLVER"
  account_json "$ATTESTOR" >/dev/null
  require_trustline
}

require_unused() {
  local key
  for key in "${@:2}" "$ATTESTOR" "$PLATFORM_WALLET" $old_keys; do
    [[ "$1" != "$key" ]] || die "$1 already has another role"
  done
  ! is_admin_signer "$1" || die "$1 is already a signer of the admin account. If you did not add it yourself, somebody changed the account: run repair-admin with the offline key you still trust"
  account_json "$1" >/dev/null
}

wasm_hash() {
  shasum -a 256 "$wasm_dir/$1.wasm" | cut -d' ' -f1
}

require_built_hash() {
  local actual
  [[ -s "$hashes" ]] || die "no $hashes; run build.sh on the tagged commit first"
  actual=$(wasm_hash "$1")
  grep -qxF -e "$actual  $1.wasm" "$hashes" || die "$1.wasm hashes to $actual, which is not the tagged build"
}

require_fresh() {
  has_signers 0/0/0 "$1" "$1=1" || die "$1 is not a fresh account with only its own key"
}

require_never_signer() {
  local cursor= complete=yes page found first count
  for _ in {1..50}; do
    page=$(curl -fsS --max-time 30 "$horizon/accounts/$ADMIN/effects?order=asc&limit=200&cursor=$cursor") || die "cannot read the history of the admin account. Run this step again"
    page=$(python3 -I -c '
import json, sys
records = json.load(sys.stdin)["_embedded"]["records"]
found = any(sys.argv[1] in (r.get("public_key"), r.get("key")) for r in records)
first = ("account_created" if records[0]["type"] == "account_created" else "other") if records else "none"
print("yes" if found else "no", first, len(records), records[-1]["paging_token"] if records else "none")' "$1" <<<"$page") || die "cannot read the history of the admin account. Run this step again"
    [[ "$page" != *$'\n'* ]] || die "cannot read the history of the admin account. Run this step again"
    read -r found first count page <<<"$page"
    [[ "$count" =~ ^[0-9]+$ ]] || die "cannot read the history of the admin account. Run this step again"
    [[ "$found" == no ]] || die "$1 was already a signer of the admin account, so it is never installed again. If section 7 was ever finished, somebody changed the account: run repair-admin with the offline key you still trust. Otherwise use a new key"
    [[ -n "$cursor" || "$first" == account_created ]] || complete=
    [[ "$count" -eq 200 ]] || { [[ -z "$complete" ]] || return 0; break; }
    [[ "$page" =~ ^[0-9]+(-[0-9]+)?$ ]] || die "cannot read the history of the admin account. Run this step again"
    cursor=$page
  done
  echo "WARNING: the history of the admin account could not be read completely, so nobody checked whether $1 was a signer before. Do not sign this if that key was ever removed or stolen" >&2
}

require_proof() {
  local file="$out/prove-key.$1.hash"
  [[ -s "$file" ]] || die "$1 has not signed prove-key"
  curl -fsS --max-time 30 "$horizon/transactions/$(<"$file")" | python3 -I -c '
import json, sys
proof = json.load(sys.stdin)
sys.exit(0 if (proof["hash"], proof["successful"], proof["source_account"]) == (sys.argv[1], True, sys.argv[2]) else 1)' "$(<"$file")" "$1" 2>/dev/null || die "Horizon does not show a successful prove-key transaction from $1"
  require_fresh "$1"
  require_never_signer "$1"
}

contract_id() {
  stellar contract id wasm --salt "$1" --source-account "$ADMIN" "${net[@]}"
}

read_config() {
  local id live
  id=$(contract_of "$1")
  live=$(stellar contract invoke --id "$id" --source-account "$ADMIN" --send=no "${net[@]}" -- get_config 2>/dev/null) || die "cannot read the settings of $1"
  python3 -I -c '
import json, re, sys
address = lambda value: type(value) is str and re.fullmatch("[CG][A-Z2-7]{55}", value)
number = lambda value: type(value) is int or type(value) is str and re.fullmatch("[0-9]+", value)
forms = {"admin": address, "resolver": address, "usdc_token": address, "paused": lambda value: type(value) is bool}
forms |= {"escrow": {"default_platform_fee_bps": number, "default_platform_wallet": address, "dispute_window": number, "fiat_attestor": address,
                     "early_release_providers": lambda value: type(value) is list and all(map(address, value))},
          "staking": {"escrow_contract": address, "min_stake": number, "cooldown_secs": number}}[sys.argv[1]]
live = json.load(sys.stdin)
sys.exit(not all(form(live[name]) for name, form in forms.items()))' "$1" <<<"$live" 2>/dev/null || die "cannot read the settings of $1: the answer does not have the form of its settings. Run this step again. If it stays, do not sign anything"
  echo "$live"
}

require_new_key() {
  local live live_staking
  require_address "the new key" "$1"
  live=$(read_config escrow)
  live_staking=$(read_config staking)
  require_unused "$1" "$ADMIN" "$ADMIN_BACKUP" "$RESOLVER" "$(field resolver <<<"$live")" "$(field resolver <<<"$live_staking")" "${@:2}"
}

field() {
  python3 -I -c 'import json, sys; print(json.load(sys.stdin)[sys.argv[1]])' "$1"
}

add_time_bounds() {
  local bounded op_source=${1:-}
  bounded=$(stellar tx decode <"$out/$step.xdr" | python3 -I -c '
import json, sys, time
e = json.load(sys.stdin)
e["tx"]["tx"]["cond"] = {"time": {"min_time": "0", "max_time": str(int(time.time()) + 3600)}}
if sys.argv[1]:
    e["tx"]["tx"]["operations"][0]["source_account"] = sys.argv[1]
json.dump(e, sys.stdout)' "$op_source" | stellar tx encode)
  echo "$bounded" >"$out/$step.xdr"
}

preflight() {
  add_time_bounds "${1:-}"
  stellar tx simulate --source-account "${2:-$ADMIN}" "${net[@]}" <"$out/$step.xdr" >/dev/null || die "the network would reject $step"
}

own_options() {
  stellar tx new set-options --source-account "$1" "${@:2}" --build-only "${net[@]}" >"$out/$step.xdr"
  add_time_bounds
  echo "from:  $1"
}

admin_options() {
  stellar tx new set-options --source-account "$1" "${@:2}" --build-only "${net[@]}" >"$out/$step.xdr"
  add_time_bounds "$ADMIN"
  echo "from:  $1"
}

repair_plan() {
  python3 -I -c '
import json, sys
account, admin, keep = json.load(sys.stdin), sys.argv[1], sys.argv[2]
weights = {signer["key"]: signer["weight"] for signer in account["signers"]}
limits = tuple(account["thresholds"][name + "_threshold"] for name in ("low", "med", "high"))
weight, device = weights.get(keep, 0), weights[admin]
if weight < max(1, limits[2]):
    sys.exit(f"REFUSED: {keep} has weight {weight} and the account needs {max(1, limits[2])}, so the network would refuse its signature alone. Try your other offline key only if it is not stolen. If that does not work, the admin role is lost: pause the platform in the admin console and redeploy")
others = sorted(set(weights) - {admin, keep})
if not others and weight == 2 and device <= 1:
    if limits == (2, 2, 2):
        sys.exit("REFUSED: there is nothing to repair on the admin account. Now check the contracts with verify.sh")
    if limits in ((0, 1, 2), (1, 1, 2)):
        print("WARNING: the account also looks like this before section 7. If section 7 was ever finished, somebody changed the account: sign this, and never run final-admin-signers again. Only if section 7 was never finished, do not sign this", file=sys.stderr)
print(f"keeps:   {keep} weight 2")
for key in others:
    print(f"removes: {key}")
if device > 1:
    print("device:  back to weight 1")' "$1" "$2"
}

repair_envelope() {
  python3 -I -c '
import json, sys, time
envelope, admin = json.load(sys.stdin), sys.argv[1]
tx = envelope["tx"]["tx"]
limits = tx["operations"][0]["body"]["set_options"]
empty = dict.fromkeys(limits)
changes = []
for line in sys.argv[2].splitlines():
    what, key = line.split()[:2]
    if what == "device:":
        limits["master_weight"] = 1
    else:
        changes.append({**empty, "signer": {"key": key, "weight": 2 if what == "keeps:" else 0}})
tx["operations"] = [{"source_account": admin, "body": {"set_options": options}} for options in [*changes, limits]]
tx["fee"] = 1000 * len(tx["operations"])
tx["cond"] = {"time": {"min_time": "0", "max_time": str(int(time.time()) + 3600)}}
json.dump(envelope, sys.stdout)' "$1" "$2"
}

contract_of() {
  case "$1" in
    escrow) echo "$escrow" ;;
    staking) echo "$staking" ;;
    *) die "name escrow or staking" ;;
  esac
}

admin_call() {
  local signer=$1 id=$2
  shift 2
  stellar contract invoke --id "$id" --source-account "$signer" --build-only "${net[@]}" -- "$@" >"$out/$step.xdr"
  preflight "$ADMIN" "$signer"
  echo "from:  $signer"
  echo "call:  $id $*"
}

[[ -z "${REHEARSAL+set}" ]] || die "REHEARSAL is set in the environment. Unset it. A rehearsal is chosen only with --rehearsal as the first argument"
rehearsal=
mode=real
[[ "${1:-}" != --rehearsal ]] || { rehearsal=1; mode=REHEARSAL; shift; }
[[ $# -ge 2 ]] || die "usage: prepare.sh [--rehearsal] <config.env> <step> [arguments]
$steps"
for argument in "$@"; do refuse_secret "an argument" "$argument"; done
load_config "$1"
config=$(realpath -m -- "$1")
step=$2
shift 2
case "$step" in
  prove-key | repair-admin | remove-device) expected=1 ;;
  signed-by) [[ $# -eq 0 ]] && expected=0 || expected=1 ;;
  add-offline-key | remove-offline-key) expected=2 ;;
  set-resolver) expected=3 ;;
  restore-settings) expected=2 ;;
  admin-call) [[ $# -ge 3 ]] && expected=$# || expected=3 ;;
  admin-signers | prove-backup | resolver-signers | check | upload-escrow | deploy-escrow | upload-staking | deploy-staking | final-admin-signers) expected=0 ;;
  *) die "unknown step
$steps" ;;
esac
[[ $# -eq $expected ]] || die "$step got the wrong number of arguments
$steps"
echo "mode:  $mode"
[[ -z "$rehearsal" ]] || echo "REHEARSAL: fixed values and build hashes come from the config. Never sign this with a real role key." >&2
require_distinct
out=$(realpath -m -- "${OUT_DIR:-$here/out}")
wasm_dir=$(realpath -m -- "${WASM_DIR:-$here/out}")
hashes=$(realpath -m -- "${HASHES:-$here/out/WASM.sha256}")
admin_state=
mkdir -p "$out"
home=$(mktemp -d)
home=$(cd "$home" && pwd -P)
mkdir "$home/home" "$home/work"
work=$(cd "$home/work" && pwd -P)
trap 'status=$?; [[ $status -eq 0 ]] || rm -f "$out/$step.xdr"; rm -rf "$home"' EXIT
clean=(env -i -C "$work" HOME="$home/home" PATH=/usr/bin:/bin STELLAR_NO_UPDATE_CHECK=1)
[[ -n "$rehearsal" ]] || { require_kit; require_release; }
case "$step" in
  check | upload-escrow | upload-staking | deploy-escrow | deploy-staking) [[ -n "$rehearsal" ]] || require_tagged ;;
esac
token=$(stellar contract id asset --asset "$PAYMENT_ASSET" "${net[@]}")
[[ -n "$rehearsal" || "$token" == "$fixed_token" ]] || die "the USDC contract is not $fixed_token"
escrow=$(contract_id "$ESCROW_SALT")
staking=$(contract_id "$STAKING_SALT")

case "$step" in
  admin-signers)
    account_json "$ADMIN_BACKUP" >/dev/null
    own_options "$ADMIN" --signer "$ADMIN_BACKUP" --signer-weight 2 --master-weight 1 --low-threshold 0 --med-threshold 1 --high-threshold 2
    ;;
  prove-backup)
    has_signers 0/1/2 "$ADMIN" "$ADMIN=1" "$ADMIN_BACKUP=2" || wrong_state "$ADMIN"
    require_offline_key "$ADMIN_BACKUP"
    admin_options "$ADMIN_BACKUP" --low-threshold 1
    ;;
  resolver-signers)
    own_options "$RESOLVER" --master-weight 1 --low-threshold 1 --med-threshold 1 --high-threshold 2
    ;;
  check)
    require_gate
    require_built_hash lolipay_escrow
    require_built_hash lolipay_staking
    echo "token:   $token"
    echo "escrow:  $escrow"
    echo "staking: $staking"
    echo "ready to upload"
    exit 0
    ;;
  upload-escrow | upload-staking)
    require_gate
    name=lolipay_${step#upload-}
    require_built_hash "$name"
    stellar contract upload --wasm "$wasm_dir/$name.wasm" --source-account "$ADMIN" --build-only "${net[@]}" >"$out/$step.xdr"
    preflight
    echo "code:  $(wasm_hash "$name")"
    ;;
  deploy-escrow)
    require_gate
    require_built_hash lolipay_escrow
    stellar contract deploy --wasm "$wasm_dir/lolipay_escrow.wasm" --salt "$ESCROW_SALT" --source-account "$ADMIN" --build-only "${net[@]}" -- \
      --admin "$ADMIN" --usdc_token "$token" --resolver "$RESOLVER" \
      --default_platform_fee_bps "$PLATFORM_FEE_BPS" --default_platform_wallet "$PLATFORM_WALLET" \
      --dispute_window "$DISPUTE_WINDOW" --fiat_attestor "$ATTESTOR" 2>"$out/$step.log" >"$out/$step.xdr" || die "$(tail -n 2 "$out/$step.log")"
    preflight
    echo "id:    $escrow"
    ;;
  deploy-staking)
    require_gate
    require_built_hash lolipay_staking
    live=$(read_config escrow)
    [[ "$(field usdc_token <<<"$live")" == "$token" ]] || die "escrow holds a different token"
    [[ "$(field admin <<<"$live")" == "$ADMIN" && "$(field resolver <<<"$live")" == "$RESOLVER" ]] || die "escrow names different roles"
    stellar contract deploy --wasm "$wasm_dir/lolipay_staking.wasm" --salt "$STAKING_SALT" --source-account "$ADMIN" --build-only "${net[@]}" -- \
      --admin "$ADMIN" --usdc_token "$token" --resolver "$RESOLVER" --escrow_contract "$escrow" \
      --min_stake "$MIN_STAKE" --cooldown_secs "$COOLDOWN_SECS" 2>"$out/$step.log" >"$out/$step.xdr" || die "$(tail -n 2 "$out/$step.log")"
    preflight
    echo "id:    $staking"
    ;;
  final-admin-signers)
    [[ -n "$ADMIN_BACKUP_2" ]] || die "ADMIN_BACKUP_2 is empty; never raise medium with only one offline key"
    has_signers 1/1/2 "$ADMIN" "$ADMIN=1" "$ADMIN_BACKUP=2" || has_signers 1/1/2 "$ADMIN" "$ADMIN=0" "$ADMIN_BACKUP=2" || wrong_state "$ADMIN"
    require_offline_key "$ADMIN_BACKUP"
    require_proof "$ADMIN_BACKUP_2"
    echo "WARNING: never sign this after a theft. It is only for section 7, before the cutover" >&2
    admin_options "$ADMIN_BACKUP" --signer "$ADMIN_BACKUP_2" --signer-weight 2 --low-threshold 2 --med-threshold 2
    ;;
  prove-key)
    admin_state=$(account_state "$ADMIN")
    require_known_signers "$1"
    case "$admin_state" in
      1/1/2*) require_new_key "$1" ;;
      2/2/2*) require_new_key "$1" "$ADMIN_BACKUP_2" ;;
      *) wrong_state "$ADMIN" ;;
    esac
    require_fresh "$1"
    own_options "$1" --master-weight 1
    stellar tx hash "${net[@]}" <"$out/$step.xdr" >"$out/prove-key.$1.hash"
    ;;
  add-offline-key)
    require_final_state "$2"
    require_offline_key "$1"
    require_new_key "$2" "$ADMIN_BACKUP_2"
    require_proof "$2"
    admin_options "$1" --signer "$2" --signer-weight 2
    ;;
  remove-offline-key)
    require_final_state "$2"
    require_offline_key "$1"
    require_address "the old key" "$2"
    [[ "$1" != "$2" ]] || die "a key cannot remove itself"
    [[ "$2" != "$ADMIN" ]] || die "use remove-device for the admin device"
    is_admin_signer "$2" || die "$2 is not a signer of the admin account"
    for key in "$ADMIN_BACKUP" "$ADMIN_BACKUP_2"; do
      is_offline_key "$key" || die "${key:-ADMIN_BACKUP_2} is in the config but not installed with weight 2 on the admin account. If you changed config.env before add-offline-key succeeded, put back the keys it named before and run add-offline-key again. If you did not, somebody changed the account: run repair-admin with the offline key you still trust"
    done
    [[ "$2" != "$ADMIN_BACKUP" && "$2" != "$ADMIN_BACKUP_2" ]] || die "$2 is still in the config, so removing it would leave only one offline key. If it is lost, install a new key first and write that one into the config instead. If it is stolen, do not use this step: run repair-admin with the offline key you still trust"
    echo "$2: this key is not in your config. If it is your own old key and you already replaced it in the config, this is expected: continue. If you do not know this key, do not sign: run repair-admin with the offline key you still trust" >&2
    admin_options "$1" --signer "$2" --signer-weight 0
    ;;
  signed-by)
    no_dotenv
    "${clean[@]}" WHO_SIGNED_STELLAR="$bin/stellar" python3 -I "$here/who-signed.py" "$config" "$@" || exit 1
    exit 0
    ;;
  repair-admin)
    require_address "the signer" "$1"
    require_configured "$1"
    account_json "$1" >/dev/null
    account=$(account_json "$ADMIN")
    plan=$(repair_plan "$ADMIN" "$1" <<<"$account")
    envelope=$(stellar tx new set-options --source-account "$1" --low-threshold 2 --med-threshold 2 --high-threshold 2 --build-only "${net[@]}" | stellar tx decode | repair_envelope "$ADMIN" "$plan" | stellar tx encode)
    echo "$envelope" >"$out/$step.xdr"
    echo "from:  $1"
    echo "$plan"
    echo "limits:  2 / 2 / 2"
    ;;
  remove-device)
    require_offline_key "$1"
    require_reach 2
    admin_options "$1" --master-weight 0
    ;;
  admin-call)
    case "$2 $3" in
      "escrow set_paused" | "staking set_paused" | "escrow resolve" | "staking slash") ;;
      *) die "admin-call only builds set_paused, resolve on escrow, or slash on staking. Change settings with set-resolver or restore-settings" ;;
    esac
    require_offline_key "$1"
    require_reach 1
    id=$(contract_of "$2")
    admin_call "$1" "$id" "${@:3}"
    ;;
  set-resolver | restore-settings)
    [[ "$step" == set-resolver ]] || require_final_state
    require_offline_key "$1"
    require_reach 1
    id=$(contract_of "$2")
    resolver=${3:-$RESOLVER}
    require_address "the new resolver" "$resolver"
    [[ "$step" == restore-settings ]] || require_unused "$resolver" "$ADMIN" "$ADMIN_BACKUP" "$ADMIN_BACKUP_2"
    has_signers 1/1/2 "$resolver" "$resolver=1" || die "$resolver has not signed resolver-signers"
    live=$(read_config "$2")
    if [[ "$2" == escrow ]]; then
      settings=(default_platform_fee_bps "$PLATFORM_FEE_BPS" default_platform_wallet "$PLATFORM_WALLET" dispute_window "$DISPUTE_WINDOW" fiat_attestor "$ATTESTOR" early_release_providers "[]")
    else
      settings=(escrow_contract "$escrow" min_stake "$MIN_STAKE" cooldown_secs "$COOLDOWN_SECS")
    fi
    new_config=$(python3 -I -c '
import json, sys
step, live, resolver, contract, *rest = sys.argv[1:]
live, trusted = json.loads(live), dict(zip(rest[::2], rest[1::2]))
for name, value in trusted.items():
    if step == "set-resolver" and str(live[name]) != value:
        sys.exit(f"REFUSED: the {contract} contract says another {name} than your config or the fixed values, and this step would write it back. Compare with verify.sh. If nobody on your side changed it, follow section 8")
if live["admin"] != trusted["admin"]:
    sys.exit(f"REFUSED: the {contract} contract names another admin, so your keys cannot change it any more and the admin role is lost. Pause the platform in the admin console and redeploy")
new = {name: value if type(live[name]) is str else json.loads(value) for name, value in {**trusted, "resolver": resolver}.items()}
print(json.dumps({**new, "paused": live["paused"]}))' "$step" "$live" "$resolver" "$2" admin "$ADMIN" usdc_token "$token" "${settings[@]}")
    admin_call "$1" "$id" set_config --new_config "$new_config"
    [[ "$step" == restore-settings ]] || echo "admin:  $(field admin <<<"$live")"
    echo "paused: $(field paused <<<"$live"), and this transaction writes that value back"
    if [[ "$step" == restore-settings ]]; then
      python3 -I -c '
import json, sys
live, new = map(json.loads, sys.argv[1:])
for name in new:
    if name != "paused":
        print(f"{name}:", json.dumps(live[name]) + (", unchanged" if live[name] == new[name] else f" -> {json.dumps(new[name])}"))' "$live" "$new_config"
    elif [[ "$2" == escrow ]]; then
      echo "fee:    $(field default_platform_fee_bps <<<"$live"), in hundredths of a percent"
      echo "early:  $(field early_release_providers <<<"$live"), must be empty"
    fi
    ;;
  *) die "unknown step
$steps" ;;
esac

echo "step:  $step"
echo "file:  $out/$step.xdr"
echo "valid: 1 hour"
h=$(stellar tx hash "${net[@]}" <"$out/$step.xdr") || die "cannot compute the hash of $step"; [[ "$h" =~ ^[0-9a-f]{64}$ ]] || die "cannot compute the hash of $step"; echo "hash:  $h"
