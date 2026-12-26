/** The vault and its account, and the company's account alone, read at one block, and the base64 form each crosses in. */
import type { PublicDataProvider } from '@midnightntwrk/midnight-js-types';

import { fromBase64, toBase64 } from '../core/base64-bytes.js';

/** The vault, the commitment tree, the ledger's parameters and the account, as one block holds them. */
export interface VaultAtOneBlock {
  readonly blockHash: string;
  readonly zswap: { serialize(): Uint8Array };
  readonly vault: { serialize(): Uint8Array };
  readonly parameters: { serialize(): Uint8Array };
  readonly account: { serialize(): Uint8Array };
}

/** One block's view of what a payment out is built on, every value base64 of its bytes. */
export interface PayoutChainOnTheWire {
  readonly blockHash: string;
  readonly vaultState: string;
  readonly zswapState: string;
  readonly parameters: string;
  readonly accountState: string;
}

/** The chain as one block saw it, each value its bytes. */
export interface PayoutChain {
  readonly blockHash: string;
  readonly vaultState: Uint8Array;
  readonly zswapState: Uint8Array;
  readonly parameters: Uint8Array;
  readonly accountState: Uint8Array;
}

/** One block's view of the company account, for a raise or an approval to be built on. Base64 of the bytes. */
export interface AccountCallChainOnTheWire {
  readonly blockHash: string;
  readonly accountState: string;
  readonly parameters: string;
}

/** The part of the indexer's reader that names a block and reads contracts as of it, as the package declares it. */
export type BlockReader = Pick<PublicDataProvider, 'queryBlock' | 'queryZSwapAndContractState' | 'queryContractState'>;

/** Both contracts and the commitment tree at one block, since the vault's call reads the account inside its circuit; null when the
 * indexer names no block or holds either contract at none. */
export async function atOneBlockOver(r: BlockReader, vault: string, account: string): Promise<VaultAtOneBlock | null> {
  const block = await r.queryBlock();
  if (block === null) return null;
  const at = { type: 'blockHash' as const, blockHash: block.hash };
  const [both, accountRead] = await Promise.all([
    r.queryZSwapAndContractState(vault, at),
    r.queryContractState(account, at)
  ]);
  if (both === null || accountRead === null) return null;
  return {
    blockHash: block.hash,
    zswap: both.zswapChainState,
    vault: both.contractState,
    parameters: both.ledgerParameters,
    account: accountRead.contractState
  };
}

/**
 * A contract's state AT the block `newest` names, with that block's own time, epoch ms: the block is named first and the
 * state read as of it, so the two are one block's. Null when no block is named or it holds no such contract.
 */
export async function contractAtATimedBlock(
  newest: () => Promise<{ readonly hash: string; readonly time: number } | null>,
  r: Pick<BlockReader, 'queryContractState'>,
  address: string
): Promise<{ readonly state: StatesRead['contractState']; readonly blockTime: number } | null> {
  const block = await newest();
  if (block === null) return null;
  const read = await r.queryContractState(address, { type: 'blockHash' as const, blockHash: block.hash });
  return read === null ? null : { state: read.contractState, blockTime: block.time };
}

/** One read of a contract with the zswap state and the ledger's parameters, as the indexer's reader serves it. */
type StatesRead = NonNullable<Awaited<ReturnType<BlockReader['queryZSwapAndContractState']>>>;

/** The account's state and the ledger's parameters, as served, at the block named first. */
export interface AccountAtOneBlock {
  readonly blockHash: string;
  readonly account: StatesRead['contractState'];
  readonly parameters: StatesRead['ledgerParameters'];
}

/** The account and the ledger's parameters at the newest block named; null when the indexer names none or holds the account at none. */
export async function accountAtOneBlockOver(r: BlockReader, account: string): Promise<AccountAtOneBlock | null> {
  const block = await r.queryBlock();
  if (block === null) return null;
  const read = await r.queryZSwapAndContractState(account, { type: 'blockHash' as const, blockHash: block.hash });
  if (read === null) return null;
  return { blockHash: block.hash, account: read.contractState, parameters: read.ledgerParameters };
}

/** The vault and its account at one block as they cross to whoever builds the step: each state as base64 of its bytes. */
export const payoutChainOf = (at: VaultAtOneBlock | null): PayoutChainOnTheWire | null =>
  at === null
    ? null
    : {
        blockHash: at.blockHash,
        vaultState: toBase64(at.vault.serialize()),
        zswapState: toBase64(at.zswap.serialize()),
        parameters: toBase64(at.parameters.serialize()),
        accountState: toBase64(at.account.serialize())
      };

/** The chain at one block as the worker builds on it: each state's bytes. Parameters that did not cross stay empty. */
export const payoutChainFromWire = (c: PayoutChainOnTheWire): PayoutChain => ({
  blockHash: c.blockHash,
  vaultState: fromBase64(c.vaultState),
  zswapState: fromBase64(c.zswapState),
  parameters: typeof c.parameters === 'string' ? fromBase64(c.parameters) : new Uint8Array(0),
  accountState: fromBase64(c.accountState)
});

/** The account at one block as it crosses to whoever builds the call: each state as base64 of its bytes. */
export const accountCallChainOf = (
  at: {
    readonly blockHash: string;
    readonly account: { serialize(): Uint8Array };
    readonly parameters: { serialize(): Uint8Array };
  } | null
): AccountCallChainOnTheWire | null =>
  at === null
    ? null
    : {
        blockHash: at.blockHash,
        accountState: toBase64(at.account.serialize()),
        parameters: toBase64(at.parameters.serialize())
      };
