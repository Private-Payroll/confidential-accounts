/** What the fee payer reads in a contract's deploy, the account's creation insert and a change of who holds a contract. */
import type { ContractAction, MaintenanceUpdate, Proofish, SingleUpdate } from '@midnightntwrk/ledger-v9';
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { whyNotInstallable } from 'midnight-identity/profile/request';
import {
  bare,
  type DeployVerdict,
  type SubmittedTransaction,
  theOnlyIntent
} from 'vaults-core/midnight/account-deploy.js';
import type { OnChainAuthority } from 'vaults-core/midnight/ledger.js';
import { type VaultBornHeldExpectations, vaultBornHeldRefusal } from 'vaults-core/midnight/vault-circuits.js';
import { type Committee, type CommitteeKey, sameCommittee } from 'vaults-core/midnight/vault-committee.js';

/** What the deploy of a vault born held must be: the company's account, the committee holding its rules, this build's circuits. */
export type VaultDeployExpectations = VaultBornHeldExpectations;

/** The one action of a fee-only transaction, or a refusal. */
const theOnlyAction = (
  tx: SubmittedTransaction,
  what: string
): { readonly action: ContractAction<Proofish> } | { readonly refusal: string } => {
  const only = theOnlyIntent(tx, what);
  if ('refusal' in only) return only;
  const [action] = only.intent.actions;
  return action === undefined
    ? { refusal: `this is not ${what}: it must do exactly one thing. Nothing was sent.` }
    : { action };
};

/** A new vault, read before the company pays to send it: one deploy, moving nothing, of a vault born held. */
export function readVaultDeploy(tx: SubmittedTransaction, expect: VaultDeployExpectations): DeployVerdict {
  const what = 'a new vault for this company';
  const only = theOnlyAction(tx, what);
  if ('refusal' in only) return only;
  if (!('initialState' in only.action)) {
    return { refusal: `this is not ${what}: it does something other than deploy a contract. Nothing was sent.` };
  }
  const refusal = vaultBornHeldRefusal(only.action.initialState, expect, what);
  return refusal === null ? { vault: bare(only.action.address) } : { refusal };
}

/** One maintenance update of a contract's rules, read off its action, or why the action is not one. */
const anUpdateOf = (action: ContractAction<Proofish>, what: string, rules: string): MaintenanceUpdate | string =>
  'updates' in action ? action : `this is not ${what}: it does something other than change ${rules}. Nothing was sent.`;

/** Whether bytes are exactly the expected bytes. */
const sameBytes = (data: Uint8Array, expected: Uint8Array): boolean =>
  data.length === expected.length && data.every((b, i) => b === expected[i]);

/** A later step of a company's creation: one maintenance update of this company's account at that step's counter,
 * exactly the insert this service builds from this build's keys, signed once at seat 0 by the founding key. */
export function refusalForCreationInsert(
  tx: SubmittedTransaction,
  expect: {
    readonly account: string;
    /** The later step's index in the creation's steps: 1 for the first maintenance update, at counter zero. */
    readonly step: number;
    readonly foundingKey: CommitteeKey;
    /** What the signer signs, of the insert this service builds itself. */
    readonly expectedDataToSign: Uint8Array;
    readonly verify: (key: CommitteeKey, data: Uint8Array, signature: { tag: string; value: string }) => boolean;
  }
): string | null {
  const what = `step ${expect.step + 1} of this company's account's creation`;
  const only = theOnlyAction(tx, what);
  if ('refusal' in only) return only.refusal;
  const update = anUpdateOf(only.action, what, "the account's circuits");
  if (typeof update === 'string') return update;
  if (bare(update.address) !== bare(expect.account))
    return `this is not ${what}: it changes a different contract. Nothing was sent.`;
  if (update.counter !== BigInt(expect.step - 1))
    return `this is not ${what}: it is built against a counter other than that step's. Nothing was sent.`;
  if (!sameBytes(update.dataToSign, expect.expectedDataToSign)) {
    return `this is not ${what}: it inserts something other than exactly this build's circuits for that step. Nothing was sent.`;
  }
  const [one, ...more] = update.signatures;
  if (
    one === undefined ||
    more.length > 0 ||
    one[0] !== 0n ||
    !expect.verify(expect.foundingKey, update.dataToSign, one[1])
  ) {
    return `this is not ${what}: it is not signed once by the founding signer's own key. Nothing was sent.`;
  }
  return null;
}

/** Who a change of a contract's rules would install, as `whyNotInstallable` judges it, or the sentence refusing it. */
function installedBy(
  update: SingleUpdate,
  what: string,
  its: string
): { readonly authority: ContractAuthority; readonly installs: Committee } | string {
  if (!('authority' in update)) {
    return `this is not ${what}: it changes something other than who holds ${its} rules. Nothing was sent.`;
  }
  const { committee, threshold, counter } = update.authority;
  const notInstallable = whyNotInstallable({ committee, threshold });
  if (notInstallable !== null)
    return `this is not a change of who holds the contract: ${notInstallable} Nothing was sent.`;
  return { authority: { committee, threshold, counter }, installs: { committee, threshold } };
}

interface CommitteeChangeAsked {
  readonly address: string;
  readonly to: Committee;
  readonly onChain: OnChainAuthority;
  readonly contract?: 'vault' | 'account';
}

/** The words a committee change uses for the contract it changes. */
const wordsFor = (contract: 'vault' | 'account' | undefined): { readonly noun: string; readonly its: string } =>
  contract === 'account'
    ? { noun: "the company's account", its: "the account's" }
    : { noun: 'this vault', its: "the vault's" };

/** How a committee change is judged beyond its shape: before its counter is read, what it installs, its signatures. */
interface CommitteeChangeRules {
  readonly beforeTheCounter: () => string | null;
  readonly committeeAskedFor: string;
  readonly signed: (signatures: MaintenanceUpdate['signatures']) => string | null;
}

/** Why one change of who holds a contract is not exactly the committee asked for, against the counter on the chain. */
const committeeInstallRefusal = (
  tx: SubmittedTransaction,
  what: string,
  expect: CommitteeChangeAsked,
  rules: CommitteeChangeRules
): string | null => {
  const { noun, its } = wordsFor(expect.contract);
  const only = theOnlyAction(tx, what);
  if ('refusal' in only) return only.refusal;
  const update = anUpdateOf(only.action, what, `${its} rules`);
  if (typeof update === 'string') return update;
  if (bare(update.address) !== bare(expect.address))
    return `this is not ${what}: it changes a different contract. Nothing was sent.`;
  const early = rules.beforeTheCounter();
  if (early !== null) return early;
  if (update.counter !== expect.onChain.counter) {
    return (
      `this change was built against counter ${String(update.counter)} and ${noun} is at ` +
      `${expect.onChain.counter}, so the chain would refuse it: after charging the fee when its signatures still verify under ` +
      'the committee holding it now, and with no fee when they do not. Nothing was sent; ' +
      'build it again from what the chain holds now.'
    );
  }
  const [change, ...more] = update.updates;
  if (change === undefined || more.length > 0)
    return `this is not ${what}: it makes more than one change. Nothing was sent.`;
  const installed = installedBy(change, what, its);
  if (typeof installed === 'string') return installed;
  if (!sameCommittee(installed.installs, expect.to)) {
    return `this is not ${what}: the keys or the threshold it installs are not ${rules.committeeAskedFor}. Nothing was sent.`;
  }
  if (installed.authority.counter !== expect.onChain.counter + 1n) {
    return `this is not ${what}: the authority it installs carries the wrong counter. Nothing was sent.`;
  }
  return rules.signed(update.signatures);
};

/** Why a contract is no longer new enough to hand over: its temporary key signs one change, and it is this one. */
const notNewAnyMore = (
  onChain: OnChainAuthority,
  noun: string,
  contract: 'vault' | 'account' | undefined
): string | null => {
  if (onChain.shape !== 'one-key') {
    return `${noun} is no longer held by its temporary key, so there is nothing to hand over. Nothing was sent.`;
  }
  if (onChain.counter === 0n) return null;
  return contract === 'account'
    ? "the company's account has already had its rules changed by the key it was created with, so it is not " +
        'handed to the committee and no money goes into any of its vaults. Nothing was sent.'
    : "this vault's rules were already changed by the key it was created with, so it is not handed to " +
        'the committee and no money goes into it. Nothing was sent; create a new vault.';
};

/**
 * A contract handed from its temporary key to the company's committee: one change, the first the contract has had,
 * installing exactly the committee. The same reading serves a vault and the company's account.
 */
export function refusalForHandover(
  tx: SubmittedTransaction,
  expect: {
    readonly vault: string;
    readonly to: Committee;
    readonly onChain: OnChainAuthority;
    readonly contract?: 'vault' | 'account';
  }
): string | null {
  const { noun } = wordsFor(expect.contract);
  const what = `${noun} being handed to the company's committee`;
  const asked = { address: expect.vault, to: expect.to, onChain: expect.onChain, contract: expect.contract };
  return committeeInstallRefusal(tx, what, asked, {
    beforeTheCounter: () => notNewAnyMore(expect.onChain, noun, expect.contract),
    committeeAskedFor: "this company's committee",
    signed: (signatures) =>
      signatures.length > 0
        ? null
        : `this is not ${what}: nobody signed it, so the chain would refuse it. Nothing was sent.`
  });
}

/**
 * One contract's committee changed, signed by the committee that holds it, read as a stranger's transaction; it
 * judges only that the change is well formed, never which committee may be installed.
 */
export function refusalForCommitteeChange(
  tx: SubmittedTransaction,
  expect: {
    readonly address: string;
    readonly to: Committee;
    readonly onChain: OnChainAuthority;
    readonly contract: 'vault' | 'account';
  }
): string | null {
  const { noun } = wordsFor(expect.contract);
  const what = `${noun}'s committee changed`;
  return committeeInstallRefusal(tx, what, expect, {
    beforeTheCounter: () => null,
    committeeAskedFor: 'the committee asked for',
    signed: (signatures) =>
      signatures.length >= expect.onChain.threshold
        ? null
        : `this is not ${what}: it carries fewer signatures than the ${expect.onChain.threshold} the committee ` +
          'holding it now needs, so the chain would refuse it. Nothing was sent.'
  });
}
