/** The vaults' secrets a wallet keeps, and the runs of them, in memory: a row for each, as the wallet's own store has. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';

import type { RunKept, SecretKeptHere } from './vault-doors.js';

export const secretsKeptInMemory = () => {
  const kept = new Map<string, SealedPool>();
  const runs = new Map<string, readonly RunKept[]>();
  const at = (...of: readonly string[]): string => of.join(':').toLowerCase();
  return {
    kept,
    runs,
    keep: async (vault: Hex, secret: Hex, filed: SealedPool) => {
      kept.set(at(vault, secret), filed);
    },
    held: async (vault: Hex) => ({
      records: [...kept].filter(([k]) => k.startsWith(at(vault, ''))).map(([, filed]) => filed),
      unread: 0
    }),
    drop: async (vault: Hex, secret: Hex, commitment: Hex) => {
      kept.delete(at(vault, secret));
      runs.delete(at(vault, commitment));
    },
    keepRun: async (vault: Hex, run: RunKept) => {
      const key = at(vault, run.commitment);
      runs.set(key, [...(runs.get(key) ?? []), run]);
    },
    runsHeld: async (vault: Hex, commitment: Hex) => runs.get(at(vault, commitment)) ?? []
  } satisfies SecretKeptHere & Record<'kept' | 'runs', unknown>;
};
