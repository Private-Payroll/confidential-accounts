#!/usr/bin/env bash
# Prints a working path to compactc, or exits 1. The ~/.compact/bin symlink breaks the launcher,
# so real paths come first and each candidate is run to verify it.
set -uo pipefail

PIN="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.github/checks/toolchain.mjs"

# Where the pinned release is fetched to on this machine; nothing when none is published for it.
pinned() {
  node -e 'import(process.argv[1]).then((t) => console.log(t.installDir(require("node:os").homedir(), process.platform, process.arch) + "/compactc"))' "file://$PIN" 2>/dev/null
}

# Works, and reports a version. A launcher that runs but prints nothing is the
# broken symlink case and must not be accepted.
works() {
  [ -x "$1" ] || return 1
  local v
  v="$("$1" --version 2>/dev/null)" || return 1
  [ -n "$v" ]
}

candidates() {
  # Explicit override wins.
  [ -n "${COMPACT_HOME:-}" ] && echo "$COMPACT_HOME/compactc"
  # The release this repository pins, ahead of any newer one installed beside it.
  pinned
  # Other installed versions, newest first. -V so 0.31.1 sorts above 0.9.0.
  ls -d "$HOME"/.compact/versions/*/*/compactc 2>/dev/null | sort -Vr
  # PATH last, because that is where the broken symlink lives.
  command -v compactc 2>/dev/null
}

while IFS= read -r c; do
  [ -n "$c" ] || continue
  if works "$c"; then echo "$c"; exit 0; fi
done < <(candidates)

exit 1
