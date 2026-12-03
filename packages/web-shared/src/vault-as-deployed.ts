import { startingLedgerFrom, vaultBornHeldRefusal } from '../../../src/midnight/vault-circuits.js';
import type { Committee } from '../../../src/midnight/vault-committee.js';
import { VAULT_CIRCUITS } from '../../../src/midnight/vault-contract.js';
import type { VaultChainSource } from './vault-on-chain-here.js';
import type { WorkerDeps } from './vault-worker-entry.js';

/** A contract state's bytes; throws for anything that is not a state, which the vault's reading takes as not a vault's. */
const bytesOfState = (state: unknown): Uint8Array => {
  if (typeof state === 'object' && state !== null && 'serialize' in state && typeof state.serialize === 'function') {
    const bytes: unknown = state.serialize();
    if (bytes instanceof Uint8Array) return bytes;
  }
  throw new TypeError('the state read is not a contract state.');
};

/**
 * Why a vault, as the deploy the chain recorded at its address left it, is not one this company can use; null when it
 * was born held. Read against this build's keys; a vault adopted `again` is read off its state today.
 */
export const vaultAsDeployed = async (
  d: Pick<WorkerDeps, 'ledger' | 'runtimeState' | 'vault' | 'vaultKeys'>,
  ask: { vault: string; account: string; holders: Committee; again?: boolean },
  source: Pick<VaultChainSource, 'deployState' | 'contractState'>
): Promise<string | null> => {
  const what = 'a vault this company can use';
  const initialState = await source.deployState(ask.vault);
  if (initialState === null || initialState === undefined) {
    return `this is not ${what} yet: the chain holds no deploy at this vault's address. Nothing was sent.`;
  }
  const now = ask.again === true ? await source.contractState(ask.vault) : undefined;
  if (now === null)
    return `this is not ${what} yet: the chain holds no state at this vault's address. Nothing was sent. Press again in a minute.`;
  const verifierKeys = new Map(await d.vaultKeys.getVerifierKeys(VAULT_CIRCUITS));
  return vaultBornHeldRefusal(
    initialState,
    {
      account: ask.account,
      holders: ask.holders,
      verifierKeys,
      startingLedgerOf: (state) =>
        startingLedgerFrom(
          d.vault.ledger(d.runtimeState.deserialize(bytesOfState(state)).data),
          d.vault.pureCircuits.copiesWrittenKey()
        )
    },
    what,
    now === undefined ? undefined : { state: now }
  );
};
