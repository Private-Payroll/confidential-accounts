/** A vault as the deploy the chain recorded at its address left it, judged in the vault worker as one this company holds. */
import { sha256 } from '@noble/hashes/sha2.js';
import { operationsFromContractState, releasedVersionOf } from 'midnight-identity/profile/contract-keys';
import { fromHex } from 'vaults-core/core/crypto.js';
import { serializedOf } from 'vaults-core/midnight/serialized-bytes.js';
import {
  authorityOfState,
  startingLedgerFrom,
  vaultBornHeldRefusal,
  type VaultStartingLedger
} from 'vaults-core/midnight/vault-circuits.js';
import type { Committee } from 'vaults-core/midnight/vault-committee.js';

import type { VaultChainSource } from './vault-on-chain-here.js';
import type { WorkerDeps } from './vault-worker-entry.js';

/** A contract state's bytes; throws for anything that is not a state, which the vault's reading takes as not a vault's. */
const bytesOfState = (state: unknown): Uint8Array => {
  const bytes = serializedOf(state);
  if (bytes !== null) return bytes;
  throw new TypeError('the state read is not a contract state.');
};

/** Who holds a contract, off its state. Throws for a state with no authority to read, which says nothing of who holds it. */
const holdersIn = (state: unknown, whose: string): Committee => {
  const read = authorityOfState(state);
  if (read === null) throw new Error(`what the network indexer served for ${whose} could not be understood`);
  return { committee: read.committee, threshold: read.threshold };
};

/** The super admins the account had at the block that holds the vault's deploy, or the sentence that says it had none. */
const heldThenBy = async (
  source: Pick<VaultChainSource, 'stateWhenDeployed'>,
  ask: { readonly vault: string; readonly account: string }
): Promise<Committee | string> => {
  if (source.stateWhenDeployed === undefined)
    throw new Error("this reader cannot read who held the company's account when a vault was made.");
  const account = await source.stateWhenDeployed(ask.vault, ask.account);
  const holders = account === null ? null : holdersIn(account, "the company's account");
  return holders === null || holders.committee.length === 0
    ? "the company's account was not on the chain, held by its super admins, when this vault was made."
    : holders;
};

/** Why a vault's first circuits are none this product published, or null. */
const notPublished = (state: unknown): string | null => {
  const keys = releasedVersionOf(operationsFromContractState(state, 'vault'), 'vault');
  return keys.released ? null : keys.why;
};

/** What a vault's state holds, read through the vault's own compiled ledger; throws for a state that is not a vault's. */
export const startingLedgerThrough =
  (d: Pick<WorkerDeps, 'runtimeState' | 'vault'>) =>
  (state: unknown): VaultStartingLedger =>
    startingLedgerFrom(d.vault.ledger(d.runtimeState.deserialize(bytesOfState(state)).data));

/** Why a vault, as it stood at the end of its deploy's block, is not one this company can use; null when it was born held. Held
 * to `holders` and this build's circuits by their digests, or its own time's super admins and any published keys; `again` reads it as it is today. */
export const vaultAsDeployed = async (
  d: Pick<WorkerDeps, 'runtimeState' | 'vault'>,
  ask: { vault: string; account: string; holders: Committee | 'at-its-deploy'; again?: boolean },
  source: Pick<VaultChainSource, 'deployState' | 'contractState' | 'stateWhenDeployed'>
): Promise<string | null> => {
  const what = 'a vault this company can use';
  const initialState = await source.deployState(ask.vault);
  if (initialState === null) {
    return `this is not ${what} yet: the chain holds no deploy at this vault's address.`;
  }
  const now = ask.again === true ? await source.contractState(ask.vault) : undefined;
  if (now === null)
    return `this is not ${what} yet: the chain holds no state at this vault's address. Press again in a minute.`;
  holdersIn(now ?? initialState, 'this vault');
  const ofItsTime = ask.holders === 'at-its-deploy';
  const holders = ask.holders === 'at-its-deploy' ? await heldThenBy(source, ask) : ask.holders;
  if (typeof holders === 'string') return `this is not ${what}: ${holders}`;
  const digests = Object.entries(d.vault.expectedVk).map(([circuit, digest]) => [circuit, fromHex(digest)] as const);
  return vaultBornHeldRefusal(
    initialState,
    {
      account: ask.account,
      holders,
      verifierKeys: new Map(digests),
      digest: sha256,
      ...(ofItsTime ? { published: notPublished } : {}),
      startingLedgerOf: startingLedgerThrough(d)
    },
    what,
    now === undefined ? undefined : { state: now },
    ''
  );
};
