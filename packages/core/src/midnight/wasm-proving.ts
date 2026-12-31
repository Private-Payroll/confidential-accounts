/**
 * Which prover makes which proof on the device that builds a transaction, so the private input never leaves it: zkir-v3
 * for a contract's circuits, zkir-v2 for the network's own.
 */
import { parseContractKeyLocation } from '@midnightntwrk/compact-js/effect/ContractKeyLocation';
import type { ProvingProvider } from '@midnightntwrk/ledger-v9';

/** The three artefacts the prover needs for one circuit. */
export interface ProvingKeyMaterial {
  proverKey: Uint8Array;
  verifierKey: Uint8Array;
  ir: Uint8Array;
}

/** Where the artefacts come from: the disk for a script, `fetch` in a browser; nothing they hold is secret. */
export interface KeyMaterialSource {
  lookupKey(keyLocation: string): Promise<ProvingKeyMaterial | undefined>;
  /** The public parameters covering 2^k rows, for a circuit of that size. */
  getParams(k: number): Promise<Uint8Array>;
}

/** What a key location names: a contract's circuit, or one of the network's own circuits. */
export type KeyLocation =
  | { readonly kind: 'contract'; readonly circuit: string; readonly verifierKeyHash: string | null }
  | { readonly kind: 'network'; readonly path: string };

const BARE_CIRCUIT = /^[A-Za-z0-9_]+$/u;
const NETWORK_PREFIX = 'midnight/';

/**
 * Reads a key location: `contract:<address>/<circuit>?vk=<hash>`, `midnight/<path>`, or a bare circuit name.
 * @returns null for anything else, so a caller refuses it rather than guessing which prover or file it means.
 */
export const keyLocationOf = (keyLocation: string): KeyLocation | null => {
  const located = parseContractKeyLocation(keyLocation);
  if (located !== undefined) {
    return { kind: 'contract', circuit: located.circuitId, verifierKeyHash: located.verifierKeyHash };
  }
  if (BARE_CIRCUIT.test(keyLocation)) return { kind: 'contract', circuit: keyLocation, verifierKeyHash: null };
  if (keyLocation.startsWith(NETWORK_PREFIX) && keyLocation.length > NETWORK_PREFIX.length) {
    return { kind: 'network', path: keyLocation.slice(NETWORK_PREFIX.length) };
  }
  return null;
};

/** One prover package: both `@midnightntwrk/zkir-v3` and `@midnightntwrk/zkir-v2` have this shape. */
export interface ZkirEngine {
  provingProvider(km: KeyMaterialSource): Pick<ProvingProvider, 'check' | 'prove'>;
  /** Reads a circuit of this package's format, for the size of public parameters it needs. */
  Zkir: { deserialize(ir: Uint8Array): { getK(): number } };
}

/** Which prover package proves each kind of key location, loaded only when a circuit of that kind is first proved. */
export type ZkirEngines = Readonly<Record<KeyLocation['kind'], () => Promise<ZkirEngine>>>;

/**
 * Contract circuits prove with zkir-v3, the network's own with zkir-v2. Imported on first use, so loading this module
 * does not instantiate a WASM binary, and a device that proves only contract circuits never loads the other.
 */
export const ZKIR_ENGINES: ZkirEngines = {
  contract: () => import('@midnightntwrk/zkir-v3'),
  network: () => import('@midnightntwrk/zkir-v2')
};

/**
 * Which prover a key location is proved with.
 * @throws for a key location of neither kind, and for a contract's circuit named without its verifying key hash.
 */
export const proverKindOf = (keyLocation: string): KeyLocation['kind'] => {
  const located = keyLocationOf(keyLocation);
  if (located === null) {
    throw new Error(
      `"${keyLocation}" names neither a contract's circuit nor one of the network's own, so no prover was asked ` +
        'and no proof was made.'
    );
  }
  if (located.kind === 'contract' && located.verifierKeyHash === null) {
    throw new Error(
      `"${keyLocation}" names a contract's circuit without the verifying key it is proved against, so no ` +
        'prover was asked and no proof was made.'
    );
  }
  return located.kind;
};

/**
 * The prover package for a key location: zkir-v3 for a contract's circuit, zkir-v2 for one of the network's own.
 * Refuses a key location `proverKindOf` refuses, before anything is loaded.
 */
export function zkirEngineFor(keyLocation: string, engines: ZkirEngines = ZKIR_ENGINES): Promise<ZkirEngine> {
  try {
    return engines[proverKindOf(keyLocation)]();
  } catch (e) {
    return Promise.reject(e);
  }
}
