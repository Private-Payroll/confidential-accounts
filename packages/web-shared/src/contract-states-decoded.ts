/** A contract's states as the wallet's indexer serves them, decoded here: every reader made of one goes through this file. */
import { contractStateAt } from 'vaults-core/midnight/contract-state-at.js';
import { decodedState } from 'vaults-core/midnight/decoded-state.js';
import { contractAtATimedBlock } from 'vaults-core/midnight/one-block-read.js';

import type { PublicDataProvider } from './public-data.js';

/** A state decoded with the contract runtime. The indexer's own answer has no authority to read, so it is not one of these. */
export interface DecodedContractState {
  serialize(): Uint8Array;
  readonly maintenanceAuthority: unknown;
  readonly balance: unknown;
}

/** The bytes the indexer serves for one state, as its reader hands them on. */
type ServedState = Parameters<typeof decodedState>[0];

/** What of the indexer's reader these reads ask. */
type ContractStatesReader = Pick<PublicDataProvider, 'queryContractState'>;

/** What the indexer served, decoded with the contract runtime; null where it holds none. Throws for bytes that are no state. */
const decodedHere = async (served: ServedState | null): Promise<DecodedContractState | null> => {
  if (served === null) return null;
  const { ContractState } = await import('@midnight-ntwrk/compact-runtime');
  return decodedState(served, ContractState);
};

/** A contract's state now, and its own or an account's at the END of its deploy's block, the one state the indexer keeps of a
 * block. `deployBlockOf` names the block: the indexer's own reads of a deploy answer an update's transaction as one. */
export const contractStatesOver = (
  reader: ContractStatesReader | Promise<ContractStatesReader>,
  deployBlockOf: (address: string) => Promise<string>
) => {
  const at = async (address: string, blockHash: string): Promise<DecodedContractState | null> =>
    contractStateAt(await reader, address, { type: 'blockHash', blockHash });
  const now = async (address: string): Promise<DecodedContractState | null> => contractStateAt(await reader, address);
  /* A deploy never moves, so one source asks for its block once; an ask that failed is made again. */
  const blocks = new Map<string, Promise<string>>();
  const blockOf = (address: string): Promise<string> => {
    const asked = blocks.get(address) ?? deployBlockOf(address);
    blocks.set(address, asked);
    asked.catch(() => blocks.delete(address));
    return asked;
  };
  return {
    contractState: now,
    deployState: async (address: string): Promise<DecodedContractState | null> =>
      (await now(address)) === null ? null : at(address, await blockOf(address)),
    stateWhenDeployed: async (address: string, account: string): Promise<DecodedContractState | null> =>
      at(account, await blockOf(address))
  };
};

/** A contract's state at the block `newest` names, decoded, with that block's time; null where it holds none there. */
export const stateAtATimedBlock = async (
  ...asked: Parameters<typeof contractAtATimedBlock>
): Promise<{ readonly state: DecodedContractState; readonly blockTime: number } | null> => {
  const at = await contractAtATimedBlock(...asked);
  const state = await decodedHere(at?.state ?? null);
  return at === null || state === null ? null : { state, blockTime: at.blockTime };
};
