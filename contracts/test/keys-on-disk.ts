/** Whether every account and vault circuit has a `.verifier` on disk whose sha256 is what the compiled module pins
 * (`expectedVk`); a stale key passes a gate that asks only whether a file exists, then fails inside a proof. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { parseZkArtifactManifest, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME } from '@midnightntwrk/midnight-js-utils';

import { contractFilesServed } from '../../apps/wallet/scripts/vendor-contract-keys.mjs';
import { KEYS_DIR } from '../../apps/wallet/scripts/vendor-places.mjs';
import {
  ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
  REGISTRY_CIRCUITS_THE_WALLET_PROVES,
  VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
  VAULT_CIRCUITS_THE_WALLET_PROVES
} from '../../apps/wallet/src/chain/account-circuits.js';
import {
  ACCOUNT_KEYS_FOLDER,
  REGISTRY_KEYS_FOLDER,
  VAULT_KEYS_FOLDER
} from '../../apps/wallet/src/chain/key-material.js';
import { VAULT_CIRCUITS } from '../../src/midnight/vault-contract.js';
import { Contract as AccountContract, expectedVk as accountExpectedVk } from '../managed/contract/index.js';
import { expectedVk as vaultExpectedVk } from '../managed-vault/contract/index.js';
import { witnesses as accountWitnesses } from '../src/witnesses.js';
import { KEYED_CONTRACT_NAMES, KEYLESS_JOB, NO_PROVING_KEYS } from './keyed-runs.mjs';

/** The repository's root, from this file's own place in it. */
const ROOT = join(import.meta.dirname, '..', '..');

/** One contract's keys: where they are, which circuits must have one, and what the compiled module pins for each. */
export interface ContractKeys {
  /** What a refusal calls it. */
  readonly name: string;
  /** The folder its `.verifier` files are in. */
  readonly dir: string;
  /** Every circuit that must have a key. */
  readonly circuits: readonly string[];
  /** The compiled module's `expectedVk`: each circuit's verifier key, as the sha256 of its file in hex. */
  readonly expectedVk: Readonly<Record<string, string>>;
  /** Where the compiled module is, for a refusal to name. */
  readonly module: string;
}

/** The account, as this build compiled it. */
export const ACCOUNT_KEYS: ContractKeys = {
  name: 'the account',
  dir: join(ROOT, 'contracts/managed/keys'),
  circuits: Object.keys(new AccountContract(accountWitnesses).provableCircuits),
  expectedVk: accountExpectedVk,
  module: 'contracts/managed/contract/index.js'
};

/** The vault, as this build compiled it. */
export const VAULT_KEYS: ContractKeys = {
  name: 'the vault',
  dir: join(ROOT, 'contracts/managed-vault/keys'),
  circuits: VAULT_CIRCUITS,
  expectedVk: vaultExpectedVk,
  module: 'contracts/managed-vault/contract/index.js'
};

/** What the keys on disk came to. */
export interface KeysOnDisk {
  /** Every circuit of every contract asked about has a verifier on disk, and each is the one its module pins. */
  readonly ok: boolean;
  /** Whether any `.verifier` at all is on disk for these contracts: none is a build without keys, not a stale one. */
  readonly anyOnDisk: boolean;
  /** Each file that is missing, stale or unpinned, by name, with why. Empty when `ok`. */
  readonly problems: readonly string[];
  /** One sentence for a gate that stands down: what is missing or stale, and how to build the keys. */
  readonly why: string;
}

const sha256 = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
/** A file as a refusal names it: from the repository's root when it is in it, whole when it is not. */
const shown = (file: string): string => (file.startsWith(ROOT) ? relative(ROOT, file) : file);

/** Answers for the contracts given, or for both of this build's when none are. */
export function keysOnDisk(contracts: readonly ContractKeys[] = [ACCOUNT_KEYS, VAULT_KEYS]): KeysOnDisk {
  const problems: string[] = [];
  let anyOnDisk = false;
  for (const c of contracts) {
    if (existsSync(c.dir) && readdirSync(c.dir).some((f) => f.endsWith('.verifier'))) anyOnDisk = true;
    if (Object.keys(c.expectedVk).length === 0) {
      problems.push(`${c.module} pins no verifier key for ${c.name}, so no key on disk can be checked against it`);
    }
    for (const circuit of c.circuits) {
      const file = join(c.dir, `${circuit}.verifier`);
      const pinned = c.expectedVk[circuit];
      if (!existsSync(file)) {
        problems.push(`${shown(file)} is missing`);
      } else if (typeof pinned !== 'string' || pinned === '') {
        problems.push(`${shown(file)} has no key pinned for it in ${c.module}`);
      } else if (sha256(file) !== pinned.toLowerCase()) {
        problems.push(`${shown(file)} is stale: its sha256 is not the key ${c.module} pins for ${circuit}`);
      }
    }
  }
  const why =
    problems.length === 0
      ? "every circuit's verifier key is on disk and is the one this build compiled."
      : `${problems.join('; ')}. \`npm run compact\` then \`npm run compact:vault -- --full\` build them.`;
  return { ok: problems.length === 0, anyOnDisk, problems, why };
}

/** The `.verifier` files in a folder, by circuit name; none when the folder is not there. */
export const verifiersIn = (dir: string): string[] =>
  (existsSync(dir) ? readdirSync(dir) : [])
    .filter((f) => f.endsWith('.verifier'))
    .map((f) => f.slice(0, -'.verifier'.length))
    .sort();

/** Every way one compiled module and the keys on disk disagree; none when they agree or no key is on disk at all,
 * which is a build without keys rather than a disagreement. */
export function moduleAgainstKeys(c: ContractKeys): string[] {
  const onDisk = verifiersIn(c.dir);
  if (onDisk.length === 0) return [];
  const pinned = Object.keys(c.expectedVk).sort();
  if (pinned.length === 0) {
    return [`${c.module} pins no verifier key while ${onDisk.length} are on disk in ${shown(c.dir)}`];
  }
  const out: string[] = [];
  for (const circuit of onDisk) {
    const file = join(c.dir, `${circuit}.verifier`);
    const want = c.expectedVk[circuit];
    if (typeof want !== 'string' || want === '')
      out.push(`${shown(file)} is on disk and ${c.module} pins no key for it`);
    else if (sha256(file) !== want.toLowerCase())
      out.push(`${shown(file)} is not the key ${c.module} pins for ${circuit}`);
  }
  for (const circuit of pinned) {
    if (!onDisk.includes(circuit))
      out.push(`${c.module} pins a key for ${circuit} and ${shown(join(c.dir, `${circuit}.verifier`))} is not on disk`);
  }
  return out;
}

/** Every file of this build's contracts the wallet serves, as its vendoring copies them. */
const WALLET_FILES = contractFilesServed({
  account: ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
  vaultProved: VAULT_CIRCUITS_THE_WALLET_PROVES,
  vaultDeployed: VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
  registry: REGISTRY_CIRCUITS_THE_WALLET_PROVES,
  folders: { account: ACCOUNT_KEYS_FOLDER, vault: VAULT_KEYS_FOLDER, registry: REGISTRY_KEYS_FOLDER }
});

/** Each file the compile wrote under one compiled folder, by its path there, with the digest its manifest certifies. */
const certifiedIn = (compiled: string): ReadonlyMap<string, { readonly hash: string }> => {
  const file = join(ROOT, 'contracts', compiled, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME);
  return existsSync(file) ? parseZkArtifactManifest(readFileSync(file, 'utf8')).files : new Map();
};

/** Whether a compile certifies any key: a compile without keys has none to hold the wallet's copies to. */
const builtKeys = (files: ReadonlyMap<string, unknown>): boolean =>
  [...files.keys()].some((f) => f.startsWith('keys/'));

/**
 * Every way the wallet's served copies of this build's contract keys are missing or stale: each file the wallet serves
 * from a compile that built keys must be pinned in its keys manifest as that compile certifies it, at the pinned size.
 * @param keysDir the folder the wallet serves its keys from
 */
export function walletKeysProblems(keysDir: string = KEYS_DIR): string[] {
  const pinsFile = join(keysDir, 'manifest.json');
  if (!existsSync(pinsFile)) return [`${shown(pinsFile)} is missing`];
  const pins: Readonly<Record<string, { bytes: number; sha256: string } | undefined>> =
    JSON.parse(readFileSync(pinsFile, 'utf8')).artefacts ?? {};
  const certified = new Map<string, ReadonlyMap<string, { readonly hash: string }>>();
  const problems: string[] = [];
  for (const { served, built } of WALLET_FILES) {
    const [, compiled = '', ...rest] = built.split(/[\\/]/u);
    if (!certified.has(compiled)) certified.set(compiled, certifiedIn(compiled));
    const files = certified.get(compiled) ?? new Map<string, { readonly hash: string }>();
    if (!builtKeys(files)) continue;
    const want = files.get(rest.join('/'))?.hash;
    const pin = pins[served];
    const file = join(keysDir, served);
    if (pin === undefined) problems.push(`${shown(file)} is not vendored`);
    else if (pin.sha256 !== want)
      problems.push(`${shown(file)} is stale: it is not the file this build's compile certifies`);
    else if (!existsSync(file) || statSync(file).size !== pin.bytes)
      problems.push(`${shown(file)} is not the file pinned for it`);
  }
  return problems;
}

/** A contract a test can ask the keys of, by its name in the contract table. */
export type KeyedContract = (typeof KEYED_CONTRACT_NAMES)[number];

/** Each contract a test can ask the keys of. */
export const KEYED_CONTRACTS: Readonly<Record<KeyedContract, ContractKeys>> = {
  account: ACCOUNT_KEYS,
  vault: VAULT_KEYS
};

/** Whether this run is the checks' job that builds no keys, the one run declared keyless. */
const declaredKeyless = (env: NodeJS.ProcessEnv): boolean =>
  env[NO_PROVING_KEYS] === '1' && env.GITHUB_ACTIONS === 'true' && env.GITHUB_JOB === KEYLESS_JOB;

/** Why the keyless variable is refused in this run, or null: a shell that inherits it would stand every keyed test down. */
export const refusalOfTheKeylessVariable = (env: NodeJS.ProcessEnv): string | null =>
  env[NO_PROVING_KEYS] === undefined || declaredKeyless(env)
    ? null
    : `${NO_PROVING_KEYS} is set, and only the checks' ${KEYLESS_JOB} job, which builds no keys, may set it: unset it and run again.`;

/**
 * Why a run of the keyed tests is refused, or null when every key asked for is here or the run is the checks' keyless
 * job: a keyed test that stands down for want of keys is a test not run, never a pass.
 * @param asked the contracts whose keys the run needs
 */
export function refusalOfAKeylessRun(
  keys: KeysOnDisk,
  env: NodeJS.ProcessEnv,
  asked: readonly KeyedContract[] = KEYED_CONTRACT_NAMES
): string | null {
  const variable = refusalOfTheKeylessVariable(env);
  if (variable !== null) return variable;
  if (keys.ok || declaredKeyless(env)) return null;
  const missing = asked
    .map((c) => KEYED_CONTRACTS[c].dir)
    .filter((dir) => verifiersIn(dir).length === 0)
    .map(shown);
  const what =
    missing.length === 0
      ? keys.why
      : `${missing.join(' and ')} ${missing.length === 1 ? 'holds' : 'hold'} no keys. ` +
        '`npm run compact` then `npm run compact:vault -- --full` build them.';
  return `the keyed tests are not run without this build's proving keys: ${what} Only the checks' ${KEYLESS_JOB} job runs without them.`;
}

/**
 * Why a test is refused the keys of the contracts it asks for, or null when they are this build's or the run is the
 * checks' keyless job. @param asked the contracts whose keys the test needs
 */
const refusalOfTheKeysAsked = (
  asked: readonly KeyedContract[] = KEYED_CONTRACT_NAMES,
  env: NodeJS.ProcessEnv = process.env
): string | null => refusalOfAKeylessRun(keysOnDisk(asked.map((c) => KEYED_CONTRACTS[c])), env, asked);

/**
 * The keys a keyed test needs: false only in the checks' keyless job, and throws naming what is missing in any other
 * run without them. @param asked the contracts whose keys the test needs
 */
export function provingKeysHere(
  asked: readonly KeyedContract[] = KEYED_CONTRACT_NAMES,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const refusal = refusalOfTheKeysAsked(asked, env);
  if (refusal !== null) throw new Error(refusal);
  return !declaredKeyless(env);
}

/**
 * Why this build's keys disagree with what it compiled, or null when they agree or the run is the checks' keyless job:
 * a contract compiled with keys must have them all, and one compiled without keys must have none on disk.
 * @param contracts the contracts this build compiled
 */
export function refusalOfThisBuild(
  env: NodeJS.ProcessEnv = process.env,
  contracts: readonly ContractKeys[] = Object.values(KEYED_CONTRACTS)
): string | null {
  const variable = refusalOfTheKeylessVariable(env);
  if (variable !== null) return variable;
  if (declaredKeyless(env)) return null;
  const problems = contracts.flatMap((c) =>
    Object.keys(c.expectedVk).length > 0 ? keysOnDisk([c]).problems : moduleAgainstKeys(c)
  );
  if (problems.length === 0) return null;
  return `this build's proving keys are not the keys it compiled: ${problems.join('; ')}. \`npm run compact\` then \`npm run compact:vault -- --full\` build them.`;
}
