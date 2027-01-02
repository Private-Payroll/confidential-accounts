/**
 * What the fee payer checks in the deploy of a contract, a later step of an account's creation, and a change of who
 * holds a contract.
 */
import type { ContractAction, MaintenanceUpdate, Proofish, SingleUpdate } from '@midnightntwrk/ledger-v9';
import type { ContractAuthority } from 'midnight-identity/profile/contract-authority';
import { whyNotInstallable } from 'midnight-identity/profile/request';

import { NOTHING_SENT } from '../core/nothing-was-sent.js';
import { bare, type DeployVerdict, type SubmittedTransaction, theOnlyIntent } from '../midnight/account-deploy.js';
import type { OnChainAuthority } from '../midnight/ledger.js';
import { type VaultBornHeldExpectations, vaultBornHeldRefusal } from '../midnight/vault-circuits.js';
import { type Committee, type CommitteeKey, sameCommittee } from '../midnight/vault-committee.js';

/**
 * What the deploy of a new vault must match: the company's account, the committee that holds its rules from the start,
 * and this build's circuits.
 */
export type VaultDeployExpectations = VaultBornHeldExpectations;

/** The one action of a fee-only transaction, or a refusal. */
const theOnlyAction = (
  tx: SubmittedTransaction,
  what: string,
  after = NOTHING_SENT
): { readonly action: ContractAction<Proofish> } | { readonly refusal: string } => {
  const only = theOnlyIntent(tx, what, after);
  if ('refusal' in only) return only;
  const [action] = only.intent.actions;
  return action === undefined ? { refusal: `this is not ${what}: it must do exactly one thing.${after}` } : { action };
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
const anUpdateOf = (
  action: ContractAction<Proofish>,
  what: string,
  rules: string,
  after = NOTHING_SENT
): MaintenanceUpdate | string =>
  'updates' in action ? action : `this is not ${what}: it does something other than change ${rules}.${after}`;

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
  },
  after = NOTHING_SENT
): string | null {
  const what = `step ${expect.step + 1} of this company's account's creation`;
  const only = theOnlyAction(tx, what, after);
  if ('refusal' in only) return only.refusal;
  const update = anUpdateOf(only.action, what, "the account's circuits", after);
  if (typeof update === 'string') return update;
  if (bare(update.address) !== bare(expect.account))
    return `this is not ${what}: it changes a different contract.${after}`;
  if (update.counter !== BigInt(expect.step - 1))
    return `this is not ${what}: it is built against a counter other than that step's.${after}`;
  if (!sameBytes(update.dataToSign, expect.expectedDataToSign)) {
    return `this is not ${what}: it inserts something other than exactly this build's circuits for that step.${after}`;
  }
  const [one, ...more] = update.signatures;
  if (
    one === undefined ||
    more.length > 0 ||
    one[0] !== 0n ||
    !expect.verify(expect.foundingKey, update.dataToSign, one[1])
  ) {
    return `this is not ${what}: it is not signed once by the founding signer's own key.${after}`;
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

/** The words a committee change uses for the contract it changes. */
const wordsFor = (contract: 'vault' | 'account'): { readonly noun: string; readonly its: string } =>
  contract === 'account'
    ? { noun: "the company's account", its: "the account's" }
    : { noun: 'this vault', its: "the vault's" };

/**
 * Why a change of one contract's committee, signed by its present committee, is refused, or null. It trusts nothing in
 * the transaction, and judges only whether the change is well formed, never whether that committee should be installed.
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
  const { noun, its } = wordsFor(expect.contract);
  const what = `${noun}'s committee changed`;
  const only = theOnlyAction(tx, what);
  if ('refusal' in only) return only.refusal;
  const update = anUpdateOf(only.action, what, `${its} rules`);
  if (typeof update === 'string') return update;
  if (bare(update.address) !== bare(expect.address))
    return `this is not ${what}: it changes a different contract. Nothing was sent.`;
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
    return `this is not ${what}: the keys or the threshold it installs are not the committee asked for. Nothing was sent.`;
  }
  if (installed.authority.counter !== expect.onChain.counter + 1n) {
    return `this is not ${what}: the authority it installs carries the wrong counter. Nothing was sent.`;
  }
  return update.signatures.length >= expect.onChain.threshold
    ? null
    : `this is not ${what}: it carries fewer signatures than the ${expect.onChain.threshold} the committee ` +
        'holding it now needs, so the chain would refuse it. Nothing was sent.';
}
