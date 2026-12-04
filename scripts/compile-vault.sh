#!/usr/bin/env bash
# Compiles the vault through scripts/compile-contracts.sh, which links the account's generated module,
# so compile the account first. Usage: compile-vault.sh [--full]; without it no proving keys are built.
set -euo pipefail
FLAG=()
if [ "${1:-}" = "--full" ]; then FLAG=(--full); fi
exec "$(dirname "${BASH_SOURCE[0]}")/compile-contracts.sh" ${FLAG[@]+"${FLAG[@]}"} vault
