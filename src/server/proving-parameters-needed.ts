/** Which compiled circuits need Midnight's proving parameters, and of which sizes, read from the circuits themselves. */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import type { KeyLocation } from 'vaults-core/midnight/wasm-proving.js';

/** A compiled circuit this server hands to a device, the file its size is read from, and that file's format. */
export interface ServedCircuit {
  readonly label: string;
  readonly ir: string;
  readonly kind: KeyLocation['kind'];
}

/** Every circuit whose proving files this server hands to a device: the vault's, the account's and the network's. */
export function servedCircuits(places: { compiled: string; account: string; params: string }): ServedCircuit[] {
  return [
    ...VAULT_CIRCUITS.map((c) => ({
      label: `${c} (vault)`,
      ir: join(places.compiled, 'zkir', `${c}.bzkir`),
      kind: 'contract' as const
    })),
    ...ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE.map((c) => ({
      label: `${c} (company account)`,
      ir: join(places.account, 'zkir', `${c}.bzkir`),
      kind: 'contract' as const
    })),
    ...['output', 'spend', 'sign'].map((c) => ({
      label: `shielded ${c} (network)`,
      ir: join(places.params, 'zswap', '9', `${c}.bzkir`),
      kind: 'network' as const
    }))
  ];
}

/** The circuits served to a device, and every other circuit compiled for the account: what a run proving any of them needs. */
export function everyCompiledCircuit(places: { compiled: string; account: string; params: string }): ServedCircuit[] {
  const served = servedCircuits(places);
  const listed = new Set(served.map((c) => c.ir));
  const zkir = join(places.account, 'zkir');
  const others = (existsSync(zkir) ? readdirSync(zkir) : [])
    .filter((f) => f.endsWith('.bzkir') && !listed.has(join(zkir, f)))
    .sort()
    .map((f) => ({
      label: `${f.slice(0, -'.bzkir'.length)} (company account)`,
      ir: join(zkir, f),
      kind: 'contract' as const
    }));
  return [...served, ...others];
}

/** One compiled circuit to read, and which prover's format it is in: a contract's own, or one of the network's. */
export interface CircuitFile {
  readonly file: string;
  readonly kind: KeyLocation['kind'];
}

/** Reads each compiled circuit's size, k, from the circuit itself: a number per file, or why it could not. */
export type ReadSizes = (files: readonly CircuitFile[]) => Promise<readonly ({ k: number } | { why: string })[]>;

/** On a thread of its own: laying out the largest circuits takes seconds each, in which no request would be answered. */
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

export async function parametersNeeded(
  circuits: readonly ServedCircuit[],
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
