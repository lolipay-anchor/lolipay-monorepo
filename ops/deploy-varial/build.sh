#!/bin/bash -p
set -euo pipefail
PATH=/usr/bin:/bin
die() { echo "REFUSED: $*" >&2; exit 1; }
[[ "${HOME:-}" == /* ]] || die "HOME is not set to an absolute path"
bin=$HOME/.cargo/bin
[[ -x "$bin/stellar" ]] || die "there is no stellar at $bin/stellar"
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
cd "$root"
dir=$root
while :; do
  for file in "$dir/.cargo/config" "$dir/.cargo/config.toml"; do
    [[ ! -e "$file" ]] || die "a Cargo config file exists at $file, and cargo would read it"
  done
  [[ ! -e "$dir/.env" && ! -L "$dir/.env" ]] || die "a .env file exists at $dir/.env, and stellar would load it"
  [[ "$dir" != / ]] || break
  dir=$(dirname "$dir")
done
for file in "$HOME/.cargo/config" "$HOME/.cargo/config.toml"; do
  [[ ! -e "$file" ]] || die "a Cargo config file exists at $file, and cargo would read it"
done
tools=(env -i HOME="$HOME" PATH="$bin:/usr/bin:/bin" CARGO_BUILD_JOBS=4 STELLAR_NO_UPDATE_CHECK=1)
target=$(mktemp -d)
target=$(cd "$target" && pwd -P)
trap 'rm -rf "$target"' EXIT
mkdir "$target/home"
git() { env -i HOME="$target/home" PATH=/usr/bin:/bin GIT_NO_REPLACE_OBJECTS=1 GIT_CONFIG_NOSYSTEM=1 GIT_ATTR_NOSYSTEM=1 git --work-tree="$root" -c core.fsmonitor= "$@"; }
shasum() { env -i PATH=/usr/bin:/bin shasum "$@"; }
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
[[ "$("${tools[@]}" "$bin/rustc" --version)" == "rustc 1.96.0 (ac68faa20 2026-05-25)" ]] || die "wrong rustc: $("${tools[@]}" "$bin/rustc" --version)"
[[ "$("${tools[@]}" "$bin/stellar" --version | sed -n 1p)" == "stellar 27.0.0 (5a7c5fe76530bf4248477ac812fc757146b98cc4)" ]] || die "wrong stellar-cli: $("${tools[@]}" "$bin/stellar" --version | sed -n 1p)"
require_kit
sources=(contracts Cargo.toml Cargo.lock rust-toolchain.toml rust-toolchain)
rc=0
git ls-files --error-unmatch rust-toolchain.toml >/dev/null || rc=$?
(( rc != 1 )) || die "rust-toolchain.toml is not in the commit"
(( rc == 0 )) || die "git cannot read the commit, exit code $rc"
same_as_commit "contract sources" "${sources[@]}"
extra=$(git ls-files --others -- "${sources[@]}") || die "git cannot list the files that are not in the commit"
[[ -z "$extra" ]] || die "files that are not in the commit sit among the contract sources, and cargo can still read them, first: ${extra%%$'\n'*}"
mkdir -p "$here/out"
rm -f "$here/out/WASM.sha256" "$here/out/"*.wasm
"${tools[@]}" CARGO_TARGET_DIR="$target" "$bin/stellar" contract build --locked --optimize=true --out-dir "$here/out" 2>&1 | tee "$target/build.log"
! grep -qF "Optimization skipped" "$target/build.log" || { rm -f "$here/out/"*.wasm; die "the CLI skipped wasm optimization, so these files are not the deploy build"; }
shopt -s nullglob
wasm=("$here/out/"*.wasm)
shopt -u nullglob
optimized=$(grep -cE 'Wasm File: .* bytes optimized \(original size was' "$target/build.log" || true)
(( ${#wasm[@]} > 0 )) && [[ "$optimized" == "${#wasm[@]}" ]] || { rm -f "$here/out/"*.wasm; die "the CLI reported $optimized optimized of ${#wasm[@]} built wasm files, so these files are not the deploy build"; }
cd "$here/out"
hashes=$(shasum -a 256 lolipay_escrow.wasm lolipay_staking.wasm)
echo "$hashes"
refs=$(git -C "$root" for-each-ref --points-at HEAD --format='%(objecttype) %(objectname) %(refname:strip=2)' refs/tags) || die "git cannot list the tags on HEAD"
tags=()
while read -r type id name; do
  [[ "$type" != tag ]] || tags+=("$name $id")
done <<<"$refs"
(( ${#tags[@]} > 0 )) || die "HEAD has no annotated tag, so these hashes are provisional and prepare.sh will not use them"
(( ${#tags[@]} == 1 )) || die "${#tags[@]} annotated tags point at HEAD, so it is not clear which one is the release: ${tags[*]}"
read -r tag id <<<"${tags[0]}"
echo "tag: $tag $id"
message=$(git -C "$root" cat-file tag "$id") || die "git cannot read tag $tag"
[[ "$(git -C "$root" cat-file tag "$id" | git -C "$root" hash-object -t tag --literally --stdin)" == "$id" ]] || die "tag $tag does not hash to its id $id"
while read -r line; do
  grep -qxF -e "$line" <<<"$message" || die "the message of tag $tag does not contain: $line"
done <<<"$hashes"
echo "$hashes" >WASM.sha256
echo "tag $tag: both hashes match the tag message"
