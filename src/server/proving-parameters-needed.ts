/** Which compiled circuits need Midnight's proving parameters, and of which sizes, read from the circuits themselves. */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { Worker } from 'node:worker_threads';

import { ACCOUNT_CIRCUITS_A_DEVICE_PROVES } from 'vaults-core/midnight/deferral.js';
import { ACCOUNT_CIRCUITS_A_VAULT_CALLS, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import type { KeyLocation } from 'vaults-core/midnight/wasm-proving.js';

import { settingsFrom } from '../settings.js';

/** The folder the public parameters are kept in for the tests that prove for real, as the settings name it. */
export const parametersFolder = (root: string): string => resolvePath(root, settingsFrom().MIDNIGHT_PARAMS_DIR);

/** A compiled circuit, the file its size is read from, and that file's format. */
export interface CompiledCircuit {
  readonly label: string;
  readonly ir: string;
  readonly kind: KeyLocation['kind'];
}

/** The account circuits proved on a device, which every build must hold. */
const ACCOUNT_CIRCUITS_PROVED: readonly string[] = [
  ...ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ...ACCOUNT_CIRCUITS_A_DEVICE_PROVES
];

/**
 * Every vault circuit and every account circuit of this build, as what proving any of them needs; one a device proves is
 * listed though its file is not there, so that the reader of sizes names it.
 */
export function everyCompiledCircuit(places: { compiled: string; account: string }): CompiledCircuit[] {
  const zkir = join(places.account, 'zkir');
  const here = (existsSync(zkir) ? readdirSync(zkir) : [])
    .filter((file) => file.endsWith('.bzkir'))
    .map((file) => file.slice(0, -'.bzkir'.length));
  const circuit = (name: string, whose: string, folder: string): CompiledCircuit => ({
    label: `${name} (${whose})`,
    ir: join(folder, 'zkir', `${name}.bzkir`),
    kind: 'contract'
  });
  return [
    ...VAULT_CIRCUITS.map((c) => circuit(c, 'vault', places.compiled)),
    ...[...new Set([...ACCOUNT_CIRCUITS_PROVED, ...here])].map((c) => circuit(c, 'company account', places.account))
  ];
}

/** One compiled circuit to read, and which prover's format it is in: a contract's own, or one of the network's. */
export interface CircuitFile {
  readonly file: string;
  readonly kind: KeyLocation['kind'];
}

/** Reads each compiled circuit's size, k, from the circuit itself: a number per file, or why it could not. */
export type ReadSizes = (files: readonly CircuitFile[]) => Promise<readonly ({ k: number } | { why: string })[]>;

/** On a thread of its own: laying out the largest circuits takes seconds each, which would hold up whoever asks. */
export const sizesFromTheCircuits: ReadSizes = (files) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./circuit-size-worker.mjs', import.meta.url), {
      workerData: { files: [...files] }
    });
    worker.once('message', (sizes) => {
      resolve(sizes);
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`the circuit reader stopped with code ${code}`));
    });
  });

export interface ParameterNeeds {
  /** k, and the circuits that need parameters of that size. */
  readonly needs: ReadonlyMap<number, readonly string[]>;
  /** Circuits whose compiled file is missing or could not be read, with why. */
  readonly unread: readonly string[];
}

/** The sizes the circuits need, and the circuits whose size could not be read. */
export async function parametersNeeded(
  circuits: readonly CompiledCircuit[],
  readSizes: ReadSizes = sizesFromTheCircuits
): Promise<ParameterNeeds> {
  const needs = new Map<number, string[]>();
  const unread: string[] = [];
  const here = circuits.filter((c) => existsSync(c.ir));
  for (const c of circuits) if (!existsSync(c.ir)) unread.push(`${c.label}: its compiled circuit is not here`);
  let sizes: readonly ({ k: number } | { why: string })[];
  try {
    sizes = here.length ? await readSizes(here.map((c) => ({ file: c.ir, kind: c.kind }))) : [];
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    sizes = here.map(() => ({ why }));
  }
  here.forEach((c, i) => {
    const s = sizes[i];
    if (s && 'k' in s && Number.isInteger(s.k) && s.k >= 0) needs.set(s.k, [...(needs.get(s.k) ?? []), c.label]);
    else unread.push(`${c.label}: ${s && 'why' in s ? s.why : 'no size came back for it'}`);
  });
  return { needs: new Map([...needs].sort(([a], [b]) => a - b)), unread };
}
