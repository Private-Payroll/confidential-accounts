/** Proving in a test's own process, with the keys and parameters on disk or any others the test hands in. */
import type { ProvingProvider } from '@midnightntwrk/ledger-v9';
import type { ProofProvider } from '@midnightntwrk/midnight-js-types';

import { messageOf } from '../core/what-was-thrown.js';
import {
  type KeyLocation,
  type KeyMaterialSource,
  proverKindOf,
  ZKIR_ENGINES,
  zkirEngineFor,
  type ZkirEngines
} from '../midnight/wasm-proving.js';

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
  const { createLedger9ProofProvider } = await import('@midnightntwrk/midnight-js-types');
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
