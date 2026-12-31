import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { type ZKConfigProvider, ZKConfigRegistry } from '@midnightntwrk/midnight-js-types';
import { newestManifestOf, type ReleasedContract } from 'midnight-identity/wallet/released-versions';

import { keysServedHere } from '../config.js';
import { KeysKept } from './keys-kept-by-the-browser.js';

const MANIFEST = 'compiler/contract-manifest.json';

/** One contract's files, each checked on every read against the manifest this build pins, never one served without it.
 * One the browser kept and that is refused is dropped and read from the host, once. */
class ContractKeys extends FetchZkConfigProvider<string> {
  readonly #kept: KeysKept;
  readonly #at: string;

  constructor(at: string, contract: ReleasedContract, pinned: string) {
    const kept = new KeysKept(contract, pinned);
    super(at, { verify: 'require', expectedManifestHash: pinned, fetchFunc: kept.read });
    this.#kept = kept;
    this.#at = `${at}/`;
  }

  async #read<T>(file: string, read: () => Promise<T>): Promise<T> {
    const kept = [file, MANIFEST].map((name) => new URL(name, this.#at).toString());
    for (;;) {
      try {
        return await read();
      } catch (refused) {
        if (!(refused instanceof Error) || refused.name !== 'ZkArtifactIntegrityError') throw refused;
        /* The file first, then the manifest it was checked against: each is dropped once, so this ends. */
        let wasKept = false;
        while (!wasKept && kept.length > 0) wasKept = this.#kept.drop(kept.shift()!);
        if (!wasKept) throw refused;
      }
    }
  }

  override getProverKey(circuit: string) {
    return this.#read(`keys/${encodeURIComponent(circuit)}.prover`, () => super.getProverKey(circuit));
  }
  override getVerifierKey(circuit: string) {
    return this.#read(`keys/${encodeURIComponent(circuit)}.verifier`, () => super.getVerifierKey(circuit));
  }
  override getZKIR(circuit: string) {
    return this.#read(`zkir/${encodeURIComponent(circuit)}.bzkir`, () => super.getZKIR(circuit));
  }
  override getArtifactRuntimeVersion() {
    return this.#read(MANIFEST, () => super.getArtifactRuntimeVersion());
  }
}

const contractKeysAt = (at: string, contract: ReleasedContract): ZKConfigProvider<string> => {
  const pinned = newestManifestOf(contract);
  if (pinned === undefined)
    throw new Error(`this build pins no manifest for the ${contract}'s keys, so none of them can be checked or used.`);
  return new ContractKeys(`${at}/${contract}`, contract, pinned);
};

/** The three contracts' files, each contract's from its own folder under the wallet's keys. */
export const contractKeySources = (
  at: string = keysServedHere()
): Readonly<Record<ReleasedContract, ZKConfigProvider<string>>> => ({
  account: contractKeysAt(at, 'account'),
  vault: contractKeysAt(at, 'vault'),
  registry: contractKeysAt(at, 'registry')
});

/** The three contracts' keys for whoever proves: a call's files are found by the verifying key the call names. */
export const contractKeys = (sources = contractKeySources()): ZKConfigRegistry =>
  new ZKConfigRegistry(Object.values(sources));
