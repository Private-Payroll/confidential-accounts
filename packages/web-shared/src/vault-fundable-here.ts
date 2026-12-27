/** Whether money may go in or out of a vault, as this device reads it, for a step that refuses in its own words. */
import type { Hex } from 'vaults-core/core/crypto.js';

import { AFTER_REFUSAL } from './deposit-ends.js';
import { refusedBeforeSending } from './hand-over.js';
import { DepositRefusedOnChain } from './private-deposit-in-flight.js';
import { heldFromItsFirstTransactionOrThrow } from './vault-born-held-here.js';
import { type ChainHereDoors, type VaultChainView } from './vault-doors.js';
import {
  CIRCUITS_UNSAID,
  NO_VAULT_YET,
  NOT_PINNED_WHY,
  type VaultStandingHere,
  vaultStandingHere
} from './vault-read-here.js';
import { VaultNotTheCompanys } from './vault-start-stops.js';
import type { VaultBuilderClient } from './vault-worker-client.js';
const NOT_STARTED_WHY =
  "this vault has not been started: its first secret is not set, or not every signer's sealed copy is written.";
const RETIRED =
  'this vault has been retired, so it takes no more money: the vault itself refuses a deposit once it is retired, even ' +
  'after it is adopted again.';
const ANOTHER_VAULT = "Put the money into another of your company's vaults.";
const RETIRED_WHY = `${RETIRED} Nothing was sent and no money moved. ${ANOTHER_VAULT}`;

/**
 * Whether money may go in or out of a vault, as this device read it from the chain at the wallet's indexer: `fundable`,
 * or the one thing that stops it, each with its sentence.
 */
type VaultFundableHere =
  | { readonly of: 'fundable'; readonly view: VaultChainView }
  | { readonly of: 'not-on-chain'; readonly why: string }
  | { readonly of: 'not-adopted'; readonly why: string }
  | { readonly of: 'unreadable'; readonly why: string }
  | {
      readonly of: 'not-this-build';
      readonly why: string;
      readonly contract: 'vault' | 'account';
      readonly circuit: string | null;
      readonly view: VaultChainView;
    }
  | { readonly of: 'pinned-elsewhere'; readonly why: string; readonly view: VaultChainView }
  | { readonly of: 'not-started'; readonly why: string; readonly view: VaultChainView };

/** The verdict on one read; the only place that says whether a vault may take or pay out money. */
function fundableFrom(standing: VaultStandingHere): VaultFundableHere {
  if (!standing.onChain) return { of: 'not-on-chain', why: standing.view.why ?? NO_VAULT_YET };
  if (standing.unread !== null) return { of: 'unreadable', why: standing.unread.refuses };
  const circuits =
    standing.circuits === undefined
      ? { contract: 'vault' as const, circuit: null, why: CIRCUITS_UNSAID("the vault's") }
      : standing.circuits;
  if (circuits !== null) {
    return {
      of: 'not-this-build',
      why: circuits.why,
      contract: circuits.contract,
      circuit: circuits.circuit,
      view: standing.view
    };
  }
  if (!standing.pinned) return { of: 'pinned-elsewhere', why: NOT_PINNED_WHY, view: standing.view };
  if (!standing.started) return { of: 'not-started', why: NOT_STARTED_WHY, view: standing.view };
  return { of: 'fundable', view: standing.view };
}

/** A vault that carries its own retired mark: it still pays out what it holds, and takes no deposit. */
type ClosedToDeposits = { readonly of: 'retired'; readonly why: string; readonly view: VaultChainView };

/**
 * The answer, for a step that goes on to refuse in its own words: a vault in any state but the readable ones is an
 * answer, and a read that fails, or a wallet that cannot say, throws `VaultNotReadHere` or `VaultNotTheCompanys`.
 */
export async function fundableOrThrow(doors: ChainHereDoors, vault: Hex): Promise<VaultFundableHere> {
  return fundableFrom(await vaultStandingHere(doors, vault, true));
}

/**
 * Whether a deposit may go into a vault, for a step that refuses in its own words: `fundableOrThrow`'s answer, except
 * that a vault whose own ledger carries its retired mark is `retired`, whatever the account says now.
 */
async function takesDepositsOrThrow(doors: ChainHereDoors, vault: Hex): Promise<VaultFundableHere | ClosedToDeposits> {
  const standing = await vaultStandingHere(doors, vault, true);
  if (standing.onChain && standing.unread === null && standing.retired)
    return { of: 'retired', why: RETIRED_WHY, view: standing.view };
  return fundableFrom(standing);
}

/** A deposit the chain refused, with what its vault does now, read afresh: another is invited only where the vault takes it. */
export async function refusedByTheChain(
  { vaultsHere: _readBefore, ...doors }: ChainHereDoors,
  vault: Hex,
  transactionHash: string
): Promise<DepositRefusedOnChain> {
  const now = await takesDepositsOrThrow(doors, vault).catch((e: unknown) => {
    if (e instanceof VaultNotTheCompanys && e.kind === 'retired') return { of: 'retired' as const };
    /* Not read: the refusal is told, and nothing of what the vault does now. */
    return null;
  });
  if (now?.of === 'fundable')
    return new DepositRefusedOnChain(vault, transactionHash, {
      vault: AFTER_REFUSAL.takesDeposits,
      says: 'You can put money in again now.'
    });
  if (now?.of === 'retired')
    return new DepositRefusedOnChain(vault, transactionHash, {
      vault: AFTER_REFUSAL.retired,
      says: `${RETIRED.charAt(0).toUpperCase()}${RETIRED.slice(1)} ${ANOTHER_VAULT}`
    });
  return new DepositRefusedOnChain(vault, transactionHash, { vault: AFTER_REFUSAL.notKnown, says: null });
}

/**
 * The state of a vault money may go into, for the wallet that puts it in: this company's, started, not retired, and
 * held by the company from its first transaction, all read on this device whatever the company's service says.
 */
export async function stateOfAVaultThatTakesMoney(
  doors: ChainHereDoors & { readonly builder: Pick<VaultBuilderClient, 'vaultOnChain' | 'vaultAsDeployed'> },
  vault: Hex
): Promise<string> {
  const answer = await takesDepositsOrThrow(doors, vault);
  if (answer.of !== 'fundable') throw refusedBeforeSending(new Error(answer.why));
  if (answer.view.state === undefined)
    throw refusedBeforeSending(new Error("the chain does not show this vault's state, so no money goes in."));
  await heldFromItsFirstTransactionOrThrow(doors, vault);
  return answer.view.state;
}
