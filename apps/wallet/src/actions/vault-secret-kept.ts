/**
 * A vault's new secret, kept in this wallet's own records from before the company's records are asked to file it until they
 * have, so one the service did not file is filed again from here and never made anew.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import type { RecordsOfOne, RowToKeep } from 'midnight-identity/store';
import { type Hex, toHex, utf8 } from 'vaults-core/core/crypto.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { PayrollKinds } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import type { RunKept, SecretKeptHere } from 'vaults-web-shared/vault-doors.js';

const { vaultSecret, vaultSecretRun } = PayrollKinds;
const lower = (x: string): string => x.toLowerCase();

/** A run's copies as they are kept: when, since the newest is the one asked for. */
interface RunRow {
  readonly at: number;
  readonly run: RunKept;
}

/**
 * The secrets and runs kept for one person's vaults. Each secret, and each run of it, is a row of its own, so two tabs that
 * change one vault's secret both keep theirs.
 */
export function vaultSecretsKeptFor(records: RecordsOfOne, person: string): SecretKeptHere {
  const kept = async (kind: RowToKeep['kind'], under: readonly string[]) => {
    const [rows = []] = await records.read([{ kind, under: [person, ...under.map(lower)] }]);
    return rows;
  };
  const keep = async (row: RowToKeep, why: string): Promise<void> => {
    try {
      await records.change([row], () => ({ put: [row], answer: undefined }));
    } catch (cause) {
      throw new Error(why, { cause });
    }
  };
  return Object.freeze({
    keep: (vault: Hex, secret: Hex, filed: SealedPool) =>
      keep(
        { kind: vaultSecret, sub: [person, lower(vault), lower(secret)], value: filed },
        "this wallet could not keep the vault's secret, so it was not filed."
      ),
    held: async (vault: Hex) => {
      const rows = await kept(vaultSecret, [vault]);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the row is sealed under this wallet's own key, so only what `keep` wrote opens
      const opened = rows.flatMap((row) => (row.whole ? [row.value as SealedPool] : []));
      return { records: opened, unread: rows.length - opened.length };
    },
    keepRun: (vault: Hex, run: RunKept) =>
      keep(
        {
          kind: vaultSecretRun,
          sub: [person, lower(vault), lower(run.commitment), toHex(sha256(utf8(JSON.stringify(run))))],
          value: { at: Date.now(), run } satisfies RunRow
        },
        "this wallet could not keep the run's sealed copies."
      ),
    runsHeld: async (vault: Hex, commitment: Hex) => {
      const rows = await kept(vaultSecretRun, [vault, commitment]);
      // One passed over could be the run that gave the secret to a signer who has left.
      if (rows.some((row) => !row.whole)) return null;
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as above, written by `keepRun` alone
      const runs = rows.flatMap((row) => (row.whole ? [row.value as RunRow] : []));
      return runs.sort((a, b) => a.at - b.at).map(({ run }) => run);
    },
    drop: async (vault: Hex, secret: Hex, commitment: Hex) => {
      const its = { kind: vaultSecret, sub: [person, lower(vault), lower(secret)] };
      const runs = { kind: vaultSecretRun, under: [person, lower(vault), lower(commitment)] };
      try {
        await records.change([its, runs], () => ({ drop: [its, runs], answer: undefined }));
      } catch (cause) {
        // It is filed: one left here is dropped at the next filing that reaches its end.
        console.warn("A vault's secret that is filed was left in this wallet.", cause);
      }
    }
  });
}
