/** The verifying keys of this build's contracts, read from their compiled folders under a repository's root. */
import { join } from 'node:path';

import { newestManifestOf, type ReleasedContract } from 'midnight-identity/wallet/released-versions';

import { DEPLOYED_CIRCUITS } from './deferral.js';
import { VAULT_CIRCUITS } from './vault-contract.js';

/** Reads a compiled contract's verifier keys through its manifest, pinned to the newest release's when that names one. */
function verifierKeyReader(dir: string, contract: ReleasedContract): (circuit: string) => Promise<Uint8Array> {
  const zk = import('@midnightntwrk/midnight-js-node-zk-config-provider').then(
    ({ NodeZkConfigProvider }) =>
      new NodeZkConfigProvider<string>(dir, { expectedManifestHash: newestManifestOf(contract) })
  );
  return async (circuit) => new Uint8Array(await (await zk).getVerifierKey(circuit));
}

/** Every vault circuit's verifying key, read once from this build's own artefacts. */
export function vaultVerifierKeysIn(root: string): () => Promise<ReadonlyMap<string, Uint8Array>> {
  const key = verifierKeyReader(join(root, 'contracts', 'managed-vault'), 'vault');
  let read: Map<string, Uint8Array> | null = null;
  return async () => {
    read ??= new Map(
      await Promise.all(VAULT_CIRCUITS.map(async (c): Promise<[string, Uint8Array]> => [c, await key(c)]))
    );
    return read;
  };
}

/** The company account's verifying keys for `circuits` (its creation's unless named), each read once from this build's
 * own artefacts, so a plug-in's key is read only for a company that holds the plug-ins. */
export function accountVerifierKeysIn(
  root: string
): (circuits?: readonly string[]) => Promise<ReadonlyMap<string, Uint8Array>> {
  const key = verifierKeyReader(join(root, 'contracts', 'managed'), 'account');
  const read = new Map<string, Uint8Array>();
  return async (circuits = DEPLOYED_CIRCUITS) => {
    for (const c of circuits) if (!read.has(c)) read.set(c, await key(c));
    return new Map(circuits.map((c): [string, Uint8Array] => [c, read.get(c)!]));
  };
}
