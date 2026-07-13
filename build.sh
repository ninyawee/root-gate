#!/usr/bin/env bash
# Rebuild sudo-confirm (bun binary) and sudo-dialog-bin (native wry/tao dialog).
# Run after editing sudo-confirm.js, lib/*.js, or sudo-dialog/src/main.rs.
set -euo pipefail
cd "$(dirname "$0")"

bun build --compile --minify --bytecode --target=bun-linux-x64 \
  ./sudo-confirm.js --outfile ./sudo-confirm
echo "Built $(du -h sudo-confirm | cut -f1)"

RUSTUP_TOOLCHAIN_BIN="$(rustup which cargo 2>/dev/null | xargs dirname)"
(
  cd sudo-dialog
  PATH="${RUSTUP_TOOLCHAIN_BIN}:$PATH" cargo build --release
)
cp sudo-dialog/target/release/sudo-dialog ./sudo-dialog-bin
echo "Built $(du -h sudo-dialog-bin | cut -f1)"
