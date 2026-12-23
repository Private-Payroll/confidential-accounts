/** What the fee payer reads in a payment out of a vault, private or public, and a merge of its notes. */
import type { Proofish, ZswapInput, ZswapOutput } from '@midnightntwrk/ledger-v9';

import {
  bare,
  movesNoPrivateCoin,
  movesNoPublicCoin,
  paysNoFeeOfItsOwn,
  type SubmittedIntent,
  type SubmittedTransaction
} from '../midnight/account-deploy.js';
import { STEP_LIMITS } from '../midnight/payment-plan.js';
import {
  balancedIn,
  callsIn,
  coinsOf,
  ownerOf,
  privateOffersOf,
  publicOffersOf,
  sameCalls,
  segmentsOf,
  theOneIntentOf
} from './what-a-transaction-carries.js';

/** The two contracts a private payment out of a company's vault touches. */
export interface PayoutExpectations {
  /** The vault the money leaves. */
  readonly vault: string;
  /** The company's own account, whose approval the vault asks for. */
  readonly account: string;
}

/** How many of the vault's own coins one step out of it spends, by its kind: the contract's own limits. */
const COINS_A_STEP_SPENDS = {
  payment: { least: 1, most: STEP_LIMITS.paymentNotes },
  merge: { least: 2, most: STEP_LIMITS.mergeNotes }
} as const;

/** The refusal for a step whose coins in are not between its kind's limits, every one of them this vault's. */
const coinsInRefusal = (
  kind: keyof typeof COINS_A_STEP_SPENDS,
  inputs: readonly ZswapInput<Proofish>[],
  vault: string,
  what: string
): string | null => {
  const { least, most } = COINS_A_STEP_SPENDS[kind];
  if (inputs.length < least || inputs.length > most || inputs.some((i) => ownerOf(i) !== bare(vault))) {
    return (
      `this is not ${what}: it must spend ${['no', 'one', 'two'][least]} to ${most} coins, every one of them this ` +
      "vault's. Nothing was sent."
    );
  }
  return null;
};

/** A step's one intent and its calls, or why the fee payer does not pay for it; `publicMoney` refuses any public coin. */
const stepCalls = (
  tx: SubmittedTransaction,
  what: string,
  publicMoney: string | null,
  notACall: string
): { readonly intent: SubmittedIntent; readonly calls: string[] } | string => {
  const intent = theOneIntentOf(tx);
  if (intent === null) return `this is not ${what}: it must carry exactly one set of actions. Nothing was sent.`;
  if (publicMoney !== null && publicOffersOf(intent).some((o) => !movesNoPublicCoin(o))) {
    return `this is not ${what}: ${publicMoney} Nothing was sent.`;
  }
  if (!paysNoFeeOfItsOwn(intent)) {
    return `this is not ${what}: it already pays a network fee from somewhere else. Nothing was sent.`;
  }
  const calls = callsIn(intent.actions);
  if (calls === null) return `this is not ${what}: it does something other than call ${notACall}. Nothing was sent.`;
  return { intent, calls };
};

/** The private coins a step out of the vault spends and makes, or why they cannot be paid for. */
const privateCoins = (
  tx: SubmittedTransaction,
  what: string,
  step: string
): { readonly inputs: ZswapInput<Proofish>[]; readonly outputs: ZswapOutput<Proofish>[] } | string => {
  const coins = coinsOf(privateOffersOf(tx));
  if (coins === 'transient') {
    return `this is not ${what}: it makes and spends a coin in one go, which a ${step} never does. Nothing was sent.`;
  }
  return coins;
};

/** Why a step does not balance in its own money, so the fee payer would add more than DUST; null when it does. */
const balanceRefusal = (tx: SubmittedTransaction, what: string, withIntents: boolean): string | null =>
  balancedIn(tx, segmentsOf(tx, withIntents))
    ? null
    : `this is not ${what}: it does not balance in its own money, and the company pays only the network ` +
      'fee. Nothing was sent.';

/**
 * Null only for a payment moving this vault's own money to one person: what the account decides inside the same
 * transaction (approval, window, paid once) is not decided here, only whether the fee payer adds DUST.
 */
export function refusalForPayout(tx: SubmittedTransaction, expect: PayoutExpectations): string | null {
  const what = "a private payment out of this company's vault";
  const step = stepCalls(
    tx,
    what,
    'it moves public money as well, and a private payment moves none.',
    'the vault and the account'
  );
  if (typeof step === 'string') return step;
  if (!sameCalls(step.calls, [`${bare(expect.account)}/recordPaymentFromVault`, `${bare(expect.vault)}/payout`])) {
    return (
      `this is not ${what}: it must call this vault's payout and this company's approval of it, and ` +
      'nothing else. Nothing was sent.'
    );
  }
  const coins = privateCoins(tx, what, 'payout');
  if (typeof coins === 'string') return coins;
  const coinsIn = coinsInRefusal('payment', coins.inputs, expect.vault, what);
  if (coinsIn !== null) return coinsIn;
  const toPeople = coins.outputs.filter((o) => ownerOf(o) === null);
  const toContracts = coins.outputs.filter((o) => ownerOf(o) !== null);
  if (toPeople.length !== 1) return `this is not ${what}: it must pay exactly one person. Nothing was sent.`;
  if (toContracts.length > 1 || toContracts.some((o) => ownerOf(o) !== bare(expect.vault))) {
    return `this is not ${what}: what it does not pay out may only go back to this vault. Nothing was sent.`;
  }
  return balanceRefusal(tx, what, false);
}

/** Null only for a merge of this vault's own notes into one coin the vault keeps, and nothing else. */
export function refusalForMerge(tx: SubmittedTransaction, expect: { readonly vault: string }): string | null {
  const what = "a merge of this vault's own notes";
  const step = stepCalls(tx, what, 'it moves public money, and a merge moves none.', 'the vault');
  if (typeof step === 'string') return step;
  if (step.calls.length !== 1 || step.calls[0] !== `${bare(expect.vault)}/mergeNotes`) {
    return `this is not ${what}: it must make exactly one call, this vault's mergeNotes, and nothing else. Nothing was sent.`;
  }
  const coins = privateCoins(tx, what, 'merge');
  if (typeof coins === 'string') return coins;
  const coinsIn = coinsInRefusal('merge', coins.inputs, expect.vault, what);
  if (coinsIn !== null) return coinsIn;
  const [kept, ...more] = coins.outputs;
  if (kept === undefined || more.length > 0 || ownerOf(kept) !== bare(expect.vault)) {
    return `this is not ${what}: it must make exactly one coin, kept by this vault, and pay nobody. Nothing was sent.`;
  }
  return balanceRefusal(tx, what, false);
}

/** Why a public payment's public coins are not exactly one paid out and none spent, or null when they are. */
const publicPaymentRefusal = (intent: SubmittedIntent, what: string): string | null => {
  const offers = publicOffersOf(intent);
  if (offers.some((o) => o.inputs.length > 0)) {
    return (
      `this is not ${what}: it spends somebody's public coin, and a payment out of a vault spends none. ` +
      'Nothing was sent.'
    );
  }
  const outputs = offers.reduce((n, o) => n + o.outputs.length, 0);
  return outputs === 1 ? null : `this is not ${what}: it must pay exactly one person. Nothing was sent.`;
};

/**
 * Null only for a public payment moving this vault's own public money to one address: no public coin spent, no
 * private coin, no fee from elsewhere. Its segments include the intent's, where the public output rides.
 */
export function refusalForPublicPayout(tx: SubmittedTransaction, expect: PayoutExpectations): string | null {
  const what = "a public payment out of this company's vault";
  const step = stepCalls(tx, what, null, 'the vault and the account');
  if (typeof step === 'string') return step;
  if (
    !sameCalls(step.calls, [`${bare(expect.account)}/recordPaymentFromVault`, `${bare(expect.vault)}/payoutUnshielded`])
  ) {
    return (
      `this is not ${what}: it must call this vault's public payout and this company's approval of it, and ` +
      'nothing else. Nothing was sent.'
    );
  }
  if (!privateOffersOf(tx).every(movesNoPrivateCoin)) {
    return `this is not ${what}: it moves private money as well, and a public payment moves none. Nothing was sent.`;
  }
  return publicPaymentRefusal(step.intent, what) ?? balanceRefusal(tx, what, true);
}
