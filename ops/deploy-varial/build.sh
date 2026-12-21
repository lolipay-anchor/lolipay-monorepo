#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
cd "$root"
die() { echo "REFUSED: $*" >&2; exit 1; }
for name in RUSTFLAGS CARGO_ENCODED_RUSTFLAGS RUSTC_WRAPPER $(compgen -v CARGO_PROFILE_ || true); do
  [[ -z "${!name+set}" ]] || die "$name is set, so the build would not come from the committed sources alone"
done
[[ "$(rustc --version)" == "rustc 1.96.0 (ac68faa20 2026-05-25)" ]] || die "wrong rustc: $(rustc --version)"
[[ "$(stellar --version | sed -n 1p)" == "stellar 27.0.0 (5a7c5fe76530bf4248477ac812fc757146b98cc4)" ]] || die "wrong stellar-cli: $(stellar --version | sed -n 1p)"
sources=(contracts Cargo.toml Cargo.lock rust-toolchain.toml)
[[ -z "$(git status --porcelain -- "${sources[@]}")" ]] || die "contract sources differ from the commit"
git ls-files --error-unmatch rust-toolchain.toml >/dev/null 2>&1 || die "rust-toolchain.toml is not in the commit"
mkdir -p "$here/out"
rm -f "$here/out/WASM.sha256" "$here/out/"*.wasm
target=$(mktemp -d)
trap 'rm -rf "$target"' EXIT
CARGO_TARGET_DIR="$target" stellar contract build --locked --optimize=true --out-dir "$here/out"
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
