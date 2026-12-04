#!/usr/bin/env bash
# Compiles the account and the registry through scripts/compile-contracts.sh.
# Usage: compile-contract.sh [--full]; without --full no proving keys are built.
set -euo pipefail
FLAG=()
if [ "${1:-}" = "--full" ]; then FLAG=(--full); fi
exec "$(dirname "${BASH_SOURCE[0]}")/compile-contracts.sh" ${FLAG[@]+"${FLAG[@]}"} account registry
