/** This build's proving material for the vault worker: one checked source, and the verifying-key check. */
import { toHex } from 'vaults-core/core/crypto.js';
import { VAULT_ARTEFACT_PATH } from 'vaults-core/core/service-address.js';
import { publishedByMidnight } from 'vaults-core/midnight/proving-parameter-digests.js';

import { accountCircuitsBeside, networkCircuitsBeside } from './circuits-served-beside.js';
import {
  type CompiledManifest,
  contractPins,
  type HttpKeyMaterialOptions,
  httpKeyMaterialSource,
  type NetworkKeyPins,
  networkPins
} from './key-material.js';
import type { CheckedVerifierKeys } from './vault-worker-deps.js';

/** The folder the network's own shielded circuits are served from and pinned under, the same name in both. */
const NETWORK_KEYS_FOLDER = 'zswap/9';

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
  const vault = httpKeyMaterialSource(VAULT_ARTEFACT_PATH, {
    ...options,
    pins: contractPins('the vault', build.vault.expectedVk, build.vault.manifest, publishedByMidnight)
  });
  const account = httpKeyMaterialSource(`${VAULT_ARTEFACT_PATH}/account`, {
    ...options,
    pins: contractPins('the company account', build.account.expectedVk, build.account.manifest)
  });
  const network = httpKeyMaterialSource(`${VAULT_ARTEFACT_PATH}/builtin/${NETWORK_KEYS_FOLDER}`, {
    ...options,
    pins: networkPins("the network's shielded transfers", build.network, NETWORK_KEYS_FOLDER)
  });
  return { source: networkCircuitsBeside(accountCircuitsBeside(vault, account), network), vault, account };
};

/** A contract's verifying keys, each refused by name unless it matches the digest its compiled module carries. */
export const checkedAccountKeys = (
  fetchKey: (circuit: string) => Promise<Uint8Array>,
  expected: Readonly<Record<string, string>>,
  digest: (bytes: Uint8Array) => Uint8Array,
  whose = 'the company account'
): CheckedVerifierKeys => {
  const one = async (c: string): Promise<Uint8Array> => {
    const want = expected[c];
    if (typeof want !== 'string') throw new Error(`${whose} has no circuit called ${c} in this build.`);
    const key = await fetchKey(c);
    if (toHex(digest(key)) !== want.toLowerCase()) {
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
