/** This build's proving material for the vault worker: one checked source, its warm-up, and the verifying-key check. */
import { publishedByMidnight } from '../../../src/midnight/proving-parameter-digests.js';
import {
  ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE,
  VAULT_CIRCUIT_TABLE,
  VAULT_CIRCUITS,
  vaultCircuitsProvedBy
} from '../../../src/midnight/vault-contract.js';
import { accountCircuitsBeside, networkCircuitsBeside } from './circuits-served-beside.js';
import {
  type ArtefactSource,
  type CompiledManifest,
  contractPins,
  type HttpKeyMaterialOptions,
  httpKeyMaterialSource,
  type NetworkKeyPins,
  networkPins
} from './key-material.js';
import { readsGoFirst } from './reads-go-first.js';
import type { CheckedVerifierKeys } from './vault-worker-deps.js';

/** Where this application serves the vault's public proving material. */
export const VAULT_ARTEFACT_BASE = '/artefacts/vault';

/** The folder the network's own shielded circuits are served from and pinned under, the same name in both. */
const NETWORK_KEYS_FOLDER = 'zswap/9';

/** The network's own shielded circuits a device proves, as the network's folder names them. */
const NETWORK_SHIELDED_CIRCUITS = ['output', 'spend', 'sign'] as const;

/** What this copy of the app was compiled with, read from its own files and never from the service. */
export interface ThisBuild {
  readonly vault: { readonly expectedVk: Readonly<Record<string, string>>; readonly manifest: CompiledManifest };
  readonly account: { readonly expectedVk: Readonly<Record<string, string>>; readonly manifest: CompiledManifest };
  readonly network: NetworkKeyPins;
}

/**
 * The one source every proof, deploy and key check in this worker reads, each folder held to this build's digests or
 * pins; `vault` and `account` are the same checked sources, for the verifying keys a creation reads on its own.
 */
export const thisBuildsSources = (options: Omit<HttpKeyMaterialOptions, 'pins'>, build: ThisBuild) => {
  const vault = httpKeyMaterialSource(VAULT_ARTEFACT_BASE, {
    ...options,
    pins: contractPins('the vault', build.vault.expectedVk, build.vault.manifest, publishedByMidnight)
  });
  const account = httpKeyMaterialSource(`${VAULT_ARTEFACT_BASE}/account`, {
    ...options,
    pins: contractPins('the company account', build.account.expectedVk, build.account.manifest)
  });
  const network = httpKeyMaterialSource(`${VAULT_ARTEFACT_BASE}/builtin/${NETWORK_KEYS_FOLDER}`, {
    ...options,
    pins: networkPins("the network's shielded transfers", build.network, NETWORK_KEYS_FOLDER)
  });
  return { source: networkCircuitsBeside(accountCircuitsBeside(vault, account), network), vault, account };
};

/* A deposit's circuits are warmed first with their keys, so even a first deposit reads nothing from the network; the
   others' keys run to hundreds of MB and are fetched when a proof first needs them. */
const A_DEPOSITS_OWN = vaultCircuitsProvedBy('depositor');
const CIRCUITS_A_DEPOSIT_PROVES: readonly string[] = [
  ...A_DEPOSITS_OWN,
  ...new Set(A_DEPOSITS_OWN.flatMap((c) => VAULT_CIRCUIT_TABLE[c].calls)),
  'midnight/zswap/output'
];

/**
 * Fetches a deposit's circuits, keys and parameters first, then every other circuit's size and parameters, each size
 * once and smallest first, waiting on any read under way; it tries every file and refuses with the first failure.
 */
export const provingWarmed = async (
  source: ArtefactSource,
  sizeOf: (circuit: Uint8Array, location: string) => number | Promise<number>,
  readsFirst: () => Promise<void> = readsGoFirst
): Promise<void> => {
  const fetchedSizes = new Set<number>();
  const failures: unknown[] = [];
  const stage = async (circuits: readonly string[], keysToo: boolean): Promise<void> => {
    const sizes = new Set<number>();
    await Promise.all(
      circuits.flatMap((location) => [
        (async () => {
          try {
            await readsFirst();
            sizes.add(await sizeOf(await source.artefact('ir', location), location));
          } catch (e) {
            failures.push(e);
          }
        })(),
        ...(keysToo ? (['prover', 'verifier'] as const) : []).map(async (kind) => {
          try {
            await readsFirst();
            await source.artefact(kind, location);
          } catch (e) {
            failures.push(e);
          }
        })
      ])
    );
    for (const k of [...sizes].filter((size) => !fetchedSizes.has(size)).sort((a, b) => a - b)) {
      fetchedSizes.add(k);
      try {
        await readsFirst();
        await source.getParams(k);
      } catch (e) {
        failures.push(e);
      }
    }
  };
  await stage(CIRCUITS_A_DEPOSIT_PROVES, true);
  await stage(
    [
      ...VAULT_CIRCUITS,
      ...ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE,
      ...NETWORK_SHIELDED_CIRCUITS.map((c) => `midnight/zswap/${c}`)
    ].filter((location) => !CIRCUITS_A_DEPOSIT_PROVES.includes(location)),
    false
  );
  if (failures.length > 0) throw failures[0];
};

/** A contract's verifying keys, each refused by name unless it matches the digest its compiled module carries. */
export const checkedAccountKeys = (
  fetchKey: (circuit: string) => Promise<Uint8Array>,
  expected: Readonly<Record<string, string>>,
  digest: (bytes: Uint8Array) => Uint8Array,
  whose = 'the company account'
): CheckedVerifierKeys => {
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const one = async (c: string): Promise<Uint8Array> => {
    const want = expected[c];
    if (typeof want !== 'string') throw new Error(`${whose} has no circuit called ${c} in this build.`);
    const key = await fetchKey(c);
    if (hex(digest(key)) !== want.toLowerCase()) {
      throw new Error(
        `the verifying key served for ${whose}'s ${c} circuit is not this build's, so nothing was built.`
      );
    }
    return key;
  };
  return {
    getVerifierKey: one,
    getVerifierKeys: async (cs) => Promise.all(cs.map(async (c): Promise<[string, Uint8Array]> => [c, await one(c)]))
  };
};
