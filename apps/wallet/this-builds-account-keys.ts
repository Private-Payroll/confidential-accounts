import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';

/* Asked for here and not at the top, where a library not built yet stops every configuration with no word on why. */
const { FIRST_STEP_CIRCUITS, LATER_STEP_CIRCUITS, PLUGIN_CIRCUITS } =
  await import('vaults-core/midnight/deferral.js').catch(sharedPackageNotBuilt);

/** This build's company-account key digests, made from the compiled key files when the wallet is built, so the founding
 * wallet checks every key it signs for against them; where the files are missing it signs no creation. */
export const THIS_BUILDS_ACCOUNT_KEYS = 'virtual:this-builds-account-keys';

export interface AccountKeyDigests {
  readonly first: readonly (readonly [string, string])[];
  readonly later: readonly (readonly [string, string])[];
  /** Why there are none, when the keys are not on disk; null when every one was read. */
  readonly missing: string | null;
  /** Each circuit's verifier key itself, hex, every step's and every plug-in's: what this wallet builds the account with. */
  readonly verifiers: readonly (readonly [string, string])[];
}

/** The digests of the account's compiled keys in the repository at `root`. */
export function accountKeyDigests(root: string): AccountKeyDigests {
  const dir = join(root, CONTRACT_TABLE.account.compiled, 'keys');
  const every = [...FIRST_STEP_CIRCUITS, ...LATER_STEP_CIRCUITS, ...PLUGIN_CIRCUITS];
  const absent = every.filter((c) => !existsSync(join(dir, `${c}.verifier`)));
  if (absent.length > 0) {
    return {
      first: [],
      later: [],
      verifiers: [],
      missing: `this wallet was built without the company account's compiled keys (${absent.join(', ')})`
    };
  }
  const digest = (c: string) =>
    [
      c,
      createHash('sha256')
        .update(readFileSync(join(dir, `${c}.verifier`)))
        .digest('hex')
    ] as const;
  const verifier = (c: string) => [c, readFileSync(join(dir, `${c}.verifier`)).toString('hex')] as const;
  return {
    first: FIRST_STEP_CIRCUITS.map(digest),
    later: LATER_STEP_CIRCUITS.map(digest),
    missing: null,
    verifiers: every.map(verifier)
  };
}

/** The plugin that serves them. `root` is this repository's own directory. */
export function thisBuildsAccountKeys(root: string) {
  const resolved = `\0${THIS_BUILDS_ACCOUNT_KEYS}`;
  return {
    name: 'this-builds-account-keys',
    resolveId(id: string) {
      return id === THIS_BUILDS_ACCOUNT_KEYS ? resolved : null;
    },
    load(id: string) {
      if (id !== resolved) return null;
      const d = accountKeyDigests(root);
      return (
        `export const first = ${JSON.stringify(d.first)};\n` +
        `export const later = ${JSON.stringify(d.later)};\n` +
        `export const missing = ${JSON.stringify(d.missing)};\n` +
        `export const verifiers = ${JSON.stringify(d.verifiers)};\n`
      );
    }
  };
}

/** What this file serves the wallet's build, declared once, so the wallet's config and the browser walk
 * (`scripts/browser-graph.ts`) install the same plugin and cannot name different modules. */
export const SERVED_TO_THE_WALLET = {
  id: THIS_BUILDS_ACCOUNT_KEYS,
  servedBy: fileURLToPath(import.meta.url),
  plugin: thisBuildsAccountKeys
} as const;
