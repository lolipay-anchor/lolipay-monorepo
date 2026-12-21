#!/usr/bin/env bash
set -euo pipefail
PATH="$HOME/.cargo/bin:/usr/bin:/bin"
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
cd "$root"
die() { echo "REFUSED: $*" >&2; exit 1; }
dir=$root
while :; do
  for file in "$dir/.cargo/config" "$dir/.cargo/config.toml"; do
    [[ ! -e "$file" ]] || die "a Cargo config file exists at $file, and cargo would read it"
  done
  [[ "$dir" != / ]] || break
  dir=$(dirname "$dir")
done
for file in "$HOME/.cargo/config" "$HOME/.cargo/config.toml"; do
  [[ ! -e "$file" ]] || die "a Cargo config file exists at $file, and cargo would read it"
done
clean=(env -i HOME="$HOME" PATH="$HOME/.cargo/bin:/usr/bin:/bin" CARGO_BUILD_JOBS=4)
git() { "${clean[@]}" git "$@"; }
shasum() { "${clean[@]}" shasum "$@"; }
[[ "$("${clean[@]}" rustc --version)" == "rustc 1.96.0 (ac68faa20 2026-05-25)" ]] || die "wrong rustc: $("${clean[@]}" rustc --version)"
[[ "$("${clean[@]}" stellar --version | sed -n 1p)" == "stellar 27.0.0 (5a7c5fe76530bf4248477ac812fc757146b98cc4)" ]] || die "wrong stellar-cli: $("${clean[@]}" stellar --version | sed -n 1p)"
sources=(contracts Cargo.toml Cargo.lock rust-toolchain.toml)
[[ -z "$(git status --porcelain --untracked-files=all -- "${sources[@]}")" ]] || die "contract sources differ from the commit"
hidden=$(git ls-files -v | grep '^[a-zS] ' || true)
[[ -z "$hidden" ]] || die "git is told to ignore changes to $(wc -l <<<"$hidden") tracked files (assume-unchanged or skip-worktree), first: ${hidden%%$'\n'*}"
ignored=$(git status --porcelain --ignored --untracked-files=all -- contracts | grep '^!! ' || true)
[[ -z "$ignored" ]] || die "ignored files under contracts, which cargo can still read, first: ${ignored%%$'\n'*}"
git ls-files --error-unmatch rust-toolchain.toml >/dev/null 2>&1 || die "rust-toolchain.toml is not in the commit"
mkdir -p "$here/out"
rm -f "$here/out/WASM.sha256" "$here/out/"*.wasm
target=$(mktemp -d)
trap 'rm -rf "$target"' EXIT
"${clean[@]}" CARGO_TARGET_DIR="$target" stellar contract build --locked --optimize=true --out-dir "$here/out" 2>&1 | tee "$target/build.log"
! grep -qF "Optimization skipped" "$target/build.log" || { rm -f "$here/out/"*.wasm; die "the CLI skipped wasm optimization, so these files are not the deploy build"; }
shopt -s nullglob
wasm=("$here/out/"*.wasm)
shopt -u nullglob
optimized=$(grep -cE 'Wasm File: .* bytes optimized \(original size was' "$target/build.log" || true)
(( ${#wasm[@]} > 0 )) && [[ "$optimized" == "${#wasm[@]}" ]] || { rm -f "$here/out/"*.wasm; die "the CLI reported $optimized optimized of ${#wasm[@]} built wasm files, so these files are not the deploy build"; }
cd "$here/out"
hashes=$(shasum -a 256 lolipay_escrow.wasm lolipay_staking.wasm)
echo "$hashes"
tag=$(git describe --exact-match HEAD 2>/dev/null) || die "HEAD has no annotated tag, so these hashes are provisional and prepare.sh will not use them"
message=$(git for-each-ref --format='%(contents)' "refs/tags/$tag")
while read -r line; do
  grep -qxF "$line" <<<"$message" || die "the message of tag $tag does not contain: $line"
done <<<"$hashes"
echo "$hashes" >WASM.sha256
echo "tag $tag: both hashes match the tag message"
