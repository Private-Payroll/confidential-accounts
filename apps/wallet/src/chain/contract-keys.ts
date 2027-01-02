import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';
import { type ZKConfigProvider, ZKConfigRegistry } from '@midnightntwrk/midnight-js-types';
import { newestManifestOf, type ReleasedContract } from 'midnight-identity/wallet/released-versions';

import { keysServedHere } from '../config.js';
import { KeysKept } from './keys-kept-by-the-browser.js';

const MANIFEST = 'compiler/contract-manifest.json';

/**
 * One contract's files, each checked on every read against the manifest this build pins. If a file or manifest the
 * browser kept fails the check, it is dropped and read from the host instead, once for each.
 */
class ContractKeys<K extends string> extends FetchZkConfigProvider<K> {
  readonly #kept: KeysKept;
  readonly #at: string;

  constructor(at: string, contract: string, pinned: string) {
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

  override getProverKey(circuit: K) {
    return this.#read(`keys/${encodeURIComponent(circuit)}.prover`, () => super.getProverKey(circuit));
  }
  override getVerifierKey(circuit: K) {
    return this.#read(`keys/${encodeURIComponent(circuit)}.verifier`, () => super.getVerifierKey(circuit));
  }
  override getZKIR(circuit: K) {
    return this.#read(`zkir/${encodeURIComponent(circuit)}.bzkir`, () => super.getZKIR(circuit));
  }
  override getArtifactRuntimeVersion() {
    return this.#read(MANIFEST, () => super.getArtifactRuntimeVersion());
  }
}

/** The files of the contract served from the folder `name`, each checked against the manifest whose hash is `pinned`. */
export const checkedKeysAt = <K extends string = string>(
  at: string,
  name: string,
  pinned: string
): ZKConfigProvider<K> => new ContractKeys(`${at}/${name}`, name, pinned);

const contractKeysAt = (at: string, contract: ReleasedContract): ZKConfigProvider<string> => {
  const pinned = newestManifestOf(contract);
  if (pinned === undefined)
    throw new Error(`this build pins no manifest for the ${contract}'s keys, so none of them can be checked or used.`);
  return checkedKeysAt(at, contract, pinned);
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
