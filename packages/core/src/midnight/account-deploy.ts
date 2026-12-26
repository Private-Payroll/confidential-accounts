/**
 * A transaction the company pays for, read before it is paid for, and a company's account as its founding signer
 * created it; pure, the ledger's objects are handed in.
 */
import type {
  Bindingish,
  Intent,
  Proofish,
  SignatureEnabled,
  Transaction,
  UnshieldedOffer,
  ZswapOffer
} from '@midnightntwrk/ledger-v9';
import { authorityIn } from 'midnight-identity/profile/contract-authority';

import { bare, nameOf } from '../core/crypto.js';
import { NOTHING_SENT } from '../core/nothing-was-sent.js';
import { circuitsRefusal, startsHoldingMoney } from './vault-circuits.js';
import type { CommitteeKey } from './vault-committee.js';
import { sameCommittee } from './vault-committee.js';

export { bare, nameOf };

/** A transaction as a device hands it over: signed, proved or still to be, bound or not. */
export type SubmittedTransaction = Transaction<SignatureEnabled, Proofish, Bindingish>;

/** One intent of a submitted transaction. */
export type SubmittedIntent = Intent<SignatureEnabled, Proofish, Bindingish>;

/** Whether a private offer, if there is one, spends, makes and passes through no coin. */
export const movesNoPrivateCoin = (offer: ZswapOffer<Proofish> | undefined): boolean =>
  offer === undefined || (offer.inputs.length === 0 && offer.outputs.length === 0 && offer.transients.length === 0);

/** Whether a public offer, if there is one, spends and makes no coin. */
export const movesNoPublicCoin = (offer: UnshieldedOffer<SignatureEnabled> | undefined): boolean =>
  offer === undefined || (offer.inputs.length === 0 && offer.outputs.length === 0);

/** Whether an intent pays no network fee of its own. */
export const paysNoFeeOfItsOwn = (intent: SubmittedIntent): boolean =>
  intent.dustActions === undefined ||
  (intent.dustActions.spends.length === 0 && intent.dustActions.registrations.length === 0);

/** The one intent a fee-only transaction carries, or a refusal. */
export const theOnlyIntent = (
  tx: SubmittedTransaction,
  what: string,
  after = NOTHING_SENT
): { readonly intent: SubmittedIntent } | { readonly refusal: string } => {
  const intents = [...(tx.intents?.values() ?? [])];
  const intent = intents.length === 1 ? intents[0] : undefined;
  if (intent === undefined) {
    return { refusal: `this is not ${what}: it must carry exactly one set of actions.${after}` };
  }
  if (
    !movesNoPrivateCoin(tx.guaranteedOffer) ||
    [...(tx.fallibleOffer?.values() ?? [])].some((o) => !movesNoPrivateCoin(o)) ||
    !movesNoPublicCoin(intent.guaranteedUnshieldedOffer) ||
    !movesNoPublicCoin(intent.fallibleUnshieldedOffer) ||
    !paysNoFeeOfItsOwn(intent)
  ) {
    return {
      refusal: `this is not ${what}: it moves coins, and the company pays only for one that moves none.${after}`
    };
  }
  if (intent.actions.length !== 1) {
    return { refusal: `this is not ${what}: it must do exactly one thing.${after}` };
  }
  return { intent };
};

export type DeployVerdict = { readonly vault: string } | { readonly refusal: string };

export interface AccountDeployExpectations {
  /** The founding signer's committee key, as recorded when the company was created, before anything was sent. */
  readonly foundingKey: CommitteeKey;
  /** The first step's circuits and their verifying keys, as this build compiled them. */
  readonly verifierKeys: ReadonlyMap<string, Uint8Array>;
  readonly circuits: readonly string[];
  /** The whole state the constructor makes from what this service recorded, serialized. */
  readonly expectedState: Uint8Array;
}

/**
 * A company's account as its founding signer's device deployed it: held by the recorded key alone, at one, never
 * changed, running this build's first circuits, and starting from exactly the state its constructor makes.
 * @param after what the caller says came of it, a sentence of its own after a space, or nothing
 */
export function readAccountDeploy(
  tx: SubmittedTransaction,
  expect: AccountDeployExpectations,
  after = NOTHING_SENT
): DeployVerdict {
  const what = "this company's account, as its founding signer created it";
  const only = theOnlyIntent(tx, what, after);
  if ('refusal' in only) return only;
  const deploy = only.intent.actions[0];
  if (deploy === undefined || !('initialState' in deploy)) {
    return { refusal: `this is not ${what}: it does something other than deploy a contract.${after}` };
  }
  const state = deploy.initialState;
  const authority = authorityIn(state);
  if (
    'why' in authority ||
    authority.counter !== 0n ||
    !sameCommittee(
      { committee: authority.committee, threshold: authority.threshold },
      { committee: [{ tag: expect.foundingKey.tag, value: expect.foundingKey.value.toLowerCase() }], threshold: 1 }
    )
  ) {
    return {
      refusal:
        `this is not ${what}: a company's account is created held by its founding signer's own key alone, at a ` +
        `threshold of one and never changed, and this one carries another authority.${after}`
    };
  }
  const money = startsHoldingMoney(state, `this is not ${what}`, after);
  if (money !== null) return { refusal: money };
  const circuits = circuitsRefusal(
    state,
    expect.verifierKeys,
    `this is not ${what}`,
    expect.circuits,
    "the account's first step's",
    after
  );
  if (circuits !== null) return { refusal: circuits };
  const bytes = state.serialize();
  if (bytes.length !== expect.expectedState.length || bytes.some((b, i) => b !== expect.expectedState[i])) {
    return {
      refusal:
        `this is not ${what}: it starts from a state other than the one the account's constructor makes from ` +
        `the founding signer's seat and the company's label, so it would carry something nobody approved.${after}`
    };
  }
  return { vault: bare(deploy.address) };
}
