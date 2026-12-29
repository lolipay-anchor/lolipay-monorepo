#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
verify=$here/../deploy-varial/verify.sh
horizon=https://horizon-testnet.stellar.org
rpc=https://soroban-testnet.stellar.org
attempts=3
enough_refusals=2
silence_allowed=129600
result_expires=172800
repeat_after=82800
mark=$'\n\nNEVER DELIVERED: '
steps='"If a key may be stolen" in ops/admin-check/README.md'

say() { printf '%s admin-check: %s\n' "$(date -u +%FT%TZ)" "${1//[[:cntrl:]]/ }"; }
put() { printf '%s\n' "$2" >"$state/$1.new" && mv "$state/$1.new" "$state/$1"; }
last_result() { cut -s -d' ' -f2- "$state/last" 2>/dev/null | grep . || echo never; }

age() {
  local then
  then=$(cut -d' ' -f1 "$state/$1" 2>/dev/null)
  [[ "$then" =~ ^[0-9]{1,12}$ ]] && ((10#$then <= now)) && echo $((now - 10#$then)) || echo 999999999
}

post() {
  if timeout 60 "$alert" "${ALERT_PREFIX:-}${1:0:1900}" >&2; then say "ALERT DELIVERED: ${1:0:120}"; return 0; fi
  say "ALERT NOT DELIVERED, nobody has been told: ${1:0:120}"
  return 1
}

undelivered() {
  local text
  text=$(cat "$state/pending" 2>/dev/null)
  [[ "$text" != *"$mark"* && ! -e "$state/alerted" ]] || echo "${text##*"$mark"}"
}

keep() {
  local text=$2 old checked
  old=$(undelivered)
  checked=" Checked $(date -u +%FT%TZ)."
  if [[ $1 == finding || -z "$old" ]]; then text+=$checked; else text=${text:0:600}$checked$mark$old; fi
  if ! put pending "$text"; then
    unsaved=$text
    [[ -e "$state/alerted" ]] || printf '%s' "${old:+$mark$old}" >"$state/pending"
  elif [[ $1 == all-clear ]]; then rm -f "$state/alerted"; fi
  [[ $1 == all-clear ]] || put alerted "$now"
}

earlier() {
  local gone
  gone=$(grep -vxF -- "$names" "$state/owed" 2>/dev/null)
  put owed "$names${gone:+$'\n'$gone}"
  gone=${gone:0:600}
  [[ -z "$gone" ]] || echo " $1: ${gone//[[:cntrl:]]/ }."
}

warn() { [[ -s "$state/pending" && -e "$state/alerted" ]] || keep warning "$1"; }

deliver() {
  local text file
  text=${unsaved:-$(cat "$state/pending" 2>/dev/null)}
  [[ -n "$text" ]] || return 0
  post "$text" || return 1
  for file in "$state/pending" "$state/owed"; do
    [[ ! -e "$file" ]] || : >"$file"
    rm -f "$file"
  done
  return 0
}

account() {
  local code status
  code=$(curl -q -sS --max-time 30 --max-filesize 2000000 -o "$tmp/account" -w '%{http_code}' "$horizon/accounts/$admin" 2>"$tmp/curl")
  status=$?
  if [[ $status == 23 ]]; then echo full
  elif [[ "$code" == 200 ]] && grep -qF "$admin" "$tmp/account"; then echo exists
  elif [[ "$code" == 404 ]] && grep -qF 'stellar.org/horizon-errors/not_found' "$tmp/account"; then echo missing
  else echo "unknown: Horizon code ${code:-none} $(head -c 200 "$tmp/curl")"; fi
}

look() {
  answer=$(account)
  if [[ "$answer" == missing && $gone == 0 ]]; then gone=1; sleep 30; answer=$(account); fi
  [[ "$answer" != exists ]] || gone=0
  case $answer in
    missing) result=missing detail='' ;;
    full) result=refused detail="cannot write to the temporary folder" ;;
  esac
}

rpc_answers() {
  curl -q -sS --max-time 30 --max-filesize 2000000 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' "$rpc" 2>/dev/null | grep '"status":"healthy"' >/dev/null
}

examine() {
  local attempt answer code last home gone=0 refused=0
  if [[ -n $rehearsal ]]; then detail="REHEARSAL is set in the environment. This check runs only against the real contracts. Remove REHEARSAL; run a rehearsal by hand with verify.sh --rehearsal" result=refused; return; fi
  tmp=$(mktemp -d)
  if ! echo probe >"${tmp:-/nonexistent}/probe" || ! put probe probe; then detail="cannot write to the temporary folder or to $state" result=refused; return; fi
  admin=$(sed -n 's/^ADMIN=//p' "$config" 2>/dev/null)
  if [[ ! "$admin" =~ ^G[A-Z2-7]{55}$ ]]; then detail="no ADMIN address in the config file" result=refused; return; fi
  home=$(getent passwd "$(id -u)" | cut -d: -f6)
  if [[ "$home" != /* ]]; then detail="no home folder for user $(id -un) in the passwd file" result=refused; return; fi
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    ((attempt == 1)) || sleep 600
    look
    [[ -z "$result" ]] || return
    if [[ "$answer" != exists ]]; then detail=$answer; say "attempt $attempt: $detail"; continue; fi
    HOME=$home timeout 300 "$verify" "$config" "$phase" >"$tmp/out" 2>"$tmp/err"
    code=$?
    names=$(sed -n '/^FAIL/{s/ got .*//;p}' "$tmp/out")
    [[ -z "$names" ]] || { result=changed detail="$names $(grep '^FAIL' "$tmp/out")"; return; }
    last=$(tail -n 1 "$tmp/out")
    if [[ $code == 0 && "$last" =~ ^mode\ real:\ ([1-9][0-9]*)/([0-9]+)\ match$ && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]]; then detail=$last result=ok; return; fi
    detail="verify.sh exit $code: $(tail -n 3 "$tmp/err") $last"
    say "attempt $attempt: $detail"
    look
    [[ -z "$result" ]] || return
    if [[ "$answer" == exists ]] && rpc_answers; then refused=$((refused + 1)); fi
  done
  if ((gone)); then result=missing detail=' The network said so only once and gave no usable answer after that.'
  elif ((refused >= enough_refusals)); then result=refused
  else result=none; fi
}

run() {
  local exit_code result='' detail='' names='' admin='' mode short
  mode=$phase
  trap 'rm -rf "$tmp"' EXIT
  examine
  now=$(date +%s)
  detail=${detail//[[:cntrl:]]/ }
  short=${detail:0:1200}
  case $result in
    ok)
      exit_code=0
      say "OK $detail, admin $admin, $mode"
      [[ ! -e "$state/alerted" ]] || keep all-clear "lolipay: the daily check of the on-chain admin account passes again ($detail, $mode). Result before this one: $(last_result). If nobody on your side can explain the alarm, an admin key may be stolen: follow $steps."
      ;;
    changed)
      exit_code=1
      say "DIFFERENT ($mode) $detail"
      keep finding "lolipay: the on-chain admin settings are not what they should be ($mode). Unless you made exactly this change yourself just now, an admin key may be stolen: pause the platform in the admin console, call the holder of the offline keys, and follow $steps.$(earlier 'No longer failing, but never delivered') $short"
      ;;
    refused)
      exit_code=2
      say "NO VERDICT ($mode) $detail"
      warn "lolipay: the daily check of the on-chain admin account gave no verdict, and the network is not the likely reason ($mode). NOT an all-clear. If it names a contract or an account, pause the platform in the admin console and follow $steps. Otherwise repair the check today. $short"
      ;;
    none)
      exit_code=3
      say "NO ANSWER from the network, last result: $(last_result). $detail"
      (($(age last) <= silence_allowed)) || warn "lolipay: the on-chain admin account could not be checked, the network gave no answer ($mode). NOT an all-clear. Last result: $(last_result). Run the check by hand, or look at the account on stellar.expert. $short"
      ;;
    missing)
      exit_code=4
      names='FAIL admin account missing'
      say "MISSING admin account $admin ($mode)"
      keep finding "URGENT lolipay: the on-chain admin account $admin does not exist any more ($mode).$detail$(earlier 'Failed before that, never delivered') It was probably merged away, and nobody can make an admin call on the contracts. Pause the platform in the admin console now and follow $steps. Do not send XLM to that address: a new account there obeys only the admin device. If every other account is gone too, testnet was reset."
      ;;
  esac
  [[ $result == none || -n $rehearsal ]] || put last "$now $(date -u +%FT%TZ) $result"
  deliver || return 5
  return $exit_code
}

watch() {
  local exit_code=0
  if (($(age last) <= result_expires)); then say "last result $(($(age last) / 3600)) h ago: $(last_result)"
  else
    exit_code=6
    say "STALE, last result: $(last_result)"
    (($(age alerted) < repeat_after)) || warn "lolipay: the daily check of the on-chain admin account has had no result for two days. NOT an all-clear: nobody would notice a changed admin account. Last result: $(last_result). Look at the log of lolipay-admin-check.service on the server."
  fi
  deliver || return 5
  return $exit_code
}

alert=${ALERT_CMD:-}
state=${STATE_DIRECTORY:-/nonexistent}
unsaved='' tmp='' rehearsal=${REHEARSAL+set}
unset REHEARSAL
case "${1:-} $# ${3:-}" in
  'run 3 final' | 'run 3 no-device') config=$2 phase=$3 ;;
  'watch 1 ') ;;
  *) echo "usage: check.sh run <config.env> <final|no-device> | check.sh watch" >&2; exit 64 ;;
esac
[[ -n "$alert" ]] || { say "ALERT_CMD is not set, so nobody can be told anything"; exit 64; }
if ! exec 9>"$state/lock" || ! flock -w 3000 9; then
  post "lolipay: the daily check of the on-chain admin account did not run: it cannot use its state folder, or another run has held the lock there for 50 minutes. NOT an all-clear. Repair it today." || exit 5
  exit 2
fi
now=$(date +%s)
"$1"
