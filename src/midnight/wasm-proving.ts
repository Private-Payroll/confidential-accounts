/**
 * Proving in this process, with no proof server, so the private input never leaves the device that builds it.
 * Each key location goes to exactly one prover (zkir-v3 for a contract's circuits, zkir-v2 for the network's), here or in a browser.
 */
import { parseContractKeyLocation } from '@midnight-ntwrk/compact-js/effect/ContractKeyLocation';
import type { ProofProvider } from '@midnight-ntwrk/midnight-js-types';
import type { ProvingProvider } from '@midnightntwrk/ledger-v9';

import { messageOf } from '../core/what-was-thrown.js';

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
 * The source as a prover asks for it, with every failure naming the key location or size it was for: an error
 * crossing back out of the WASM otherwise arrives saying nothing about what it was loading.
 */
const namingFailures = (source: KeyMaterialSource): KeyMaterialSource => ({
  async lookupKey(keyLocation: string) {
    try {
      return await source.lookupKey(keyLocation);
    } catch (e) {
      throw new Error(`could not load proving material for "${keyLocation}": ${messageOf(e)}`, { cause: e });
    }
  },
  async getParams(k: number) {
    try {
      return await source.getParams(k);
    } catch (e) {
      /* The source says what it tried and why each failed; nothing is added that fits only one source. */
      throw new Error(`could not load the SRS for k=${k}: ${messageOf(e)}`, { cause: e });
    }
  }
});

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

/**
 * The one prover choice: each circuit goes to the prover its key location names, and one `proverKindOf` refuses is never proved.
 * `lookupKey` answers from the source itself, because the ledger asks the provider for keys as well as proofs.
 */
export function provingProviderFor(source: KeyMaterialSource, engines: ZkirEngines = ZKIR_ENGINES): ProvingProvider {
  const km = namingFailures(source);
  const started = new Map<KeyLocation['kind'], Promise<Pick<ProvingProvider, 'check' | 'prove'>>>();
  const proverFor = async (keyLocation: string): Promise<Pick<ProvingProvider, 'check' | 'prove'>> => {
    const kind = proverKindOf(keyLocation);
    let prover = started.get(kind);
    if (prover === undefined) {
      prover = zkirEngineFor(keyLocation, engines).then((engine) => engine.provingProvider(km));
      started.set(kind, prover);
      /* A prover that failed to load is not kept, so the next circuit tries again; this proof's failure is its own. */
      prover.catch(() => {
        started.delete(kind);
      });
    }
    return prover;
  };
  return {
    check: async (preimage, keyLocation) => (await proverFor(keyLocation)).check(preimage, keyLocation),
    prove: async (preimage, keyLocation, binding) =>
      (await proverFor(keyLocation)).prove(preimage, keyLocation, binding),
    lookupKey: async (keyLocation) => {
      proverKindOf(keyLocation);
      return km.lookupKey(keyLocation);
    }
  };
}

/** A proof provider that proves in this process, with the prover choice above. */
export async function wasmProofProvider(source: KeyMaterialSource): Promise<ProofProvider> {
  const { createLedger9ProofProvider } = await import('@midnight-ntwrk/midnight-js-types');
  return createLedger9ProofProvider(provingProviderFor(source));
}

/**
 * The circuit id inside a key location (`contract:<address>/<circuit>?vk=<hash>` or `midnight/<path>`), for a source that
 * names its files by circuit: only the circuit names a file.
 */
export const circuitOf = (keyLocation: string): string => {
  const afterPath = keyLocation.includes('/') ? keyLocation.slice(keyLocation.lastIndexOf('/') + 1) : keyLocation;
  const query = afterPath.indexOf('?');
  return query === -1 ? afterPath : afterPath.slice(0, query);
};

/** A source backed by the compiled artefacts on disk; Node only, as it imports `node:fs`. */
export async function fileKeyMaterialSource(artefactsDir: string, paramsDir: string): Promise<KeyMaterialSource> {
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');

  return {
    async lookupKey(keyLocation: string) {
      /* The compiler writes three files per circuit under different subdirectories, and the prover wants all three together. */
      const circuit = circuitOf(keyLocation);
      const [proverKey, verifierKey, ir] = await Promise.all([
        readFile(join(artefactsDir, 'keys', `${circuit}.prover`)),
        readFile(join(artefactsDir, 'keys', `${circuit}.verifier`)),
        readFile(join(artefactsDir, 'zkir', `${circuit}.bzkir`))
      ]);
      return {
        proverKey: new Uint8Array(proverKey),
        verifierKey: new Uint8Array(verifierKey),
        ir: new Uint8Array(ir)
      };
    },

    async getParams(k: number) {
      /*
       * Midnight's published name first, then the older one a machine filled by the older download script holds.
       * A size missing under both is refused naming the folder and both names.
       */
      for (const name of [`bls_midnight_2p${k}`, `bls_filecoin_2p${k}`]) {
        try {
          return new Uint8Array(await readFile(join(paramsDir, name)));
        } catch {
          /* try the other spelling */
        }
      }
      throw new Error(
        `no parameter file for k=${k} in ${paramsDir} ` + `(looked for bls_midnight_2p${k} and bls_filecoin_2p${k})`
      );
    }
  };
}
