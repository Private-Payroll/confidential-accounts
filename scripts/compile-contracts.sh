#!/usr/bin/env bash
# Compiles the contracts named, or every one in CONTRACT_TABLE (scripts/contract-sources.mjs), in table order.
# Usage: compile-contracts.sh [--full] [<contract> ...]; without --full no proving keys are built.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

FULL=""
if [ "${1:-}" = "--full" ]; then FULL=1; shift; fi

TABLE="$(node scripts/contract-sources.mjs --table)"
WANTED=("$@")
if [ ${#WANTED[@]} -eq 0 ]; then
  while IFS=$'\t' read -r name _; do WANTED+=("$name"); done <<< "$TABLE"
fi
for name in "${WANTED[@]}"; do
  if ! grep -q "^$name"$'\t' <<< "$TABLE"; then
    echo "no contract called \"$name\" in the table (scripts/contract-sources.mjs); nothing was compiled." >&2
    exit 2
  fi
done

COMPACTC="$("$ROOT/scripts/find-compactc.sh" || true)"
if [ -z "$COMPACTC" ]; then
  cat >&2 <<'MSG'
compactc not found.

The contract tests run the compiled circuits, so the compiler is required to
run the full suite. Install it with:

    export $(node .github/checks/fetch-compiler.mjs)

Or, to run only the core tests and skip the contracts:

    npx vitest run src

MSG
  exit 1
fi

# zkir lives beside the real compactc and is found through PATH. The devtools'
# ~/.compact/bin entry is a symlink and zkir is not there, so resolve it.
REAL="$(cd "$(dirname "$COMPACTC")" && pwd -P)"
export PATH="$REAL:$PATH"

# The compiler version is read from .github/checks/toolchain.mjs; contracts that call each other must
# come from one compiler. COMPACT_EXPECTED_VERSION= builds with another on purpose.
PIN_FILE="$ROOT/.github/checks/toolchain.mjs"
EXPECTED="${COMPACT_EXPECTED_VERSION-$(node -e "import('file://$PIN_FILE').then(m=>process.stdout.write(m.COMPACTC_REPORTS))" 2>/dev/null)}"
if [ -z "$EXPECTED" ] && [ -z "${COMPACT_EXPECTED_VERSION+x}" ]; then
  echo "  COULD NOT READ THE PINNED COMPILER VERSION from .github/checks/toolchain.mjs. Nothing has been compiled." >&2
  exit 2
fi
ACTUAL="$("$COMPACTC" --version 2>/dev/null)"
if [ -n "$EXPECTED" ] && [ "${ACTUAL#*$EXPECTED}" = "$ACTUAL" ]; then
  cat >&2 <<MSG

  This project targets compactc $EXPECTED and found:

      $ACTUAL
      $COMPACTC

  A contract compiled with another compiler is one the installed runtime
  refuses to load. Install the right one, or set COMPACT_EXPECTED_VERSION=
  to build anyway.

MSG
  exit 1
fi

# Moves a path into _to_delete under a name stamped with the time and this run, so nothing is replaced or deleted.
set_aside () { # <path> <name>
  mkdir -p "$ROOT/_to_delete"; mv "$1" "$ROOT/_to_delete/$2-$(date +%s)-$$"
}

# Links each generated module a contract imports by folder name; relative, so it holds from any path.
# A link already right is kept and anything else at that name is set aside, so this never deletes.
link_modules () { # <table row>
  local row="$1" field folder to target link want
  for field in $(cut -f4- <<< "$row" | tr '\t' ' '); do
    folder="${field%%=*}"; to="${field#*=}"
    target="$(grep "^$to"$'\t' <<< "$TABLE" | cut -f3)"
    link="$ROOT/contracts/$folder"; want="$(basename "$target")"
    if [ -L "$link" ] && [ "$(readlink "$link")" = "$want" ]; then continue; fi
    if [ -e "$link" ] || [ -L "$link" ]; then set_aside "$link" "$folder"; fi
    ln -s "$want" "$link"
  done
}

# A quick compile keeps proving keys still built from this code (per .keys-version) and sets the rest aside.
compile_quick () { # <source> <compiled folder>
  local SRC="$1" REL="$2" OUT="$ROOT/$2" KEPT=""
  echo "compiling $SRC without proving keys ($ACTUAL)"
  if [ -d "$OUT/keys" ] && [ -f "$OUT/.keys-version" ]; then
    KEPT="$ROOT/contracts/.keys-kept-$(basename "$OUT")"
    # A run cut off after this point leaves its kept keys behind; set them aside so the move below cannot nest them.
    for left in "$KEPT" "$KEPT.version"; do
      if [ -e "$left" ] || [ -L "$left" ]; then set_aside "$left" "$(basename "$left")"; fi
    done
    mv "$OUT/keys" "$KEPT"; cp "$OUT/.keys-version" "$KEPT.version"
  fi
  # A failed compile, map step or record puts the kept keys back before it stops.
  { "$COMPACTC" --skip-zk "$ROOT/$SRC" "$OUT" && node scripts/contract-source-map.mjs "$REL" \
      && node scripts/contract-version.mjs --record "$REL"; } \
    || { RC=$?; if [ -n "$KEPT" ]; then mv "$KEPT" "$OUT/keys"; fi; return $RC; }
  if [ -n "$KEPT" ]; then
    cp "$KEPT.version" "$OUT/.keys-version"
    if node scripts/contract-version.mjs --current "$REL" .keys-version; then
      mv "$KEPT" "$OUT/keys"; echo "  the proving keys still match the code and are kept"
    else
      set_aside "$KEPT" "keys-$(basename "$OUT")"
      echo "  the code or the compiler changed: the old proving keys are set aside; run the key build"
    fi
    set_aside "$KEPT.version" "$(basename "$KEPT").version"
  fi
}

compile_full () { # <source> <compiled folder>
  local SRC="$1" REL="$2" OUT="$ROOT/$2"
  echo "compiling $SRC with proving keys ($ACTUAL)"
  "$COMPACTC" "$ROOT/$SRC" "$OUT" || return $?
  node scripts/contract-source-map.mjs "$REL"
  node scripts/contract-version.mjs --record "$REL"; cp "$OUT/.version" "$OUT/.keys-version"
}

for name in "${WANTED[@]}"; do
  ROW="$(grep "^$name"$'\t' <<< "$TABLE")"
  SRC="$(cut -f2 <<< "$ROW")"; REL="$(cut -f3 <<< "$ROW")"
  if [ -n "$FULL" ]; then compile_full "$SRC" "$REL"; else compile_quick "$SRC" "$REL"; fi
  link_modules "$ROW"
done
