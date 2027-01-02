/** What the fee payer reads in a private or a public deposit into a vault before it pays the fee. */
import { type ContractCall, entryPointHash, type Proofish, type SignatureVerifyingKey } from '@midnightntwrk/ledger-v9';

import {
  bare,
  movesNoPrivateCoin,
  movesNoPublicCoin,
  paysNoFeeOfItsOwn,
  type SubmittedIntent,
  type SubmittedTransaction
} from '../midnight/account-deploy.js';
import { callAndItsClaims, isADepositIntoThisVault } from '../midnight/calls-a-vault-claims.js';
import { readPublicDepositCall } from '../midnight/public-deposit-call.js';
import {
  balancedIn,
  privateOffersOf,
  publicOffersOf,
  segmentsOf,
  theOneIntentOf
} from './what-a-transaction-carries.js';

/** The vault a private deposit goes into, and the company account its `deposit` calls. */
interface DepositInto {
  readonly vault: string;
  readonly account: string;
}

/**
 * Why one intent of a private deposit holds something other than calls to this vault's `deposit` and the calls those
 * claim; otherwise, how many calls to the vault it makes.
 */
const depositCallsIn = (intent: SubmittedIntent, into: DepositInto): number | string => {
  if (publicOffersOf(intent).some((o) => !movesNoPublicCoin(o))) {
    return 'this deposit moves public money as well, and a private deposit moves none. Nothing was sent.';
  }
  if (!paysNoFeeOfItsOwn(intent)) {
    return 'this deposit already pays a network fee from somewhere else, and the company pays its fees itself. Nothing was sent.';
  }
  const calls = intent.actions.filter((action): action is ContractCall<Proofish> => 'entryPoint' in action);
  if (calls.length !== intent.actions.length) {
    return 'this deposit does something other than call the vault. Nothing was sent.';
  }
  const read = calls.map((call) => callAndItsClaims(call, entryPointHash));
  if (!isADepositIntoThisVault(read, into.vault, into.account)) {
    return "this deposit calls something other than this vault's deposit. Nothing was sent.";
  }
  return read.filter((call) => call.address === bare(into.vault)).length;
};

/**
 * Why a private deposit is refused, or null when it only calls this vault's `deposit`, with coins the depositor's own
 * wallet added and no token or amount shown.
 */
export function refusalForDeposit(tx: SubmittedTransaction, into: DepositInto): string | null {
  const nothing = 'this deposit calls nothing, so there is nothing to pay for. Nothing was sent.';
  let calls = 0;
  for (const intent of tx.intents?.values() ?? []) {
    const made = depositCallsIn(intent, into);
    if (typeof made === 'string') return made;
    calls += made;
  }
  return calls === 0 ? nothing : refusalForADepositThatStatesItsMoney(tx);
}

/**
 * Refuses a finished private deposit that shows its token or amount: every offer's deltas must be zero and every part
 * must balance.
 */
function refusalForADepositThatStatesItsMoney(tx: SubmittedTransaction): string | null {
  const offers = privateOffersOf(tx);
  const stated = offers.some((o) => [...o.deltas.values()].some((amount) => amount !== 0n));
  if (!stated && (offers.length === 0 || balancedIn(tx, segmentsOf(tx, true)))) return null;
  return (
    'your wallet did not finish this deposit privately, so anyone reading the chain could have seen which ' +
    'token it moves and how much. Nothing was sent and no money moved. Put the money in again from your wallet.'
  );
}

/** What a public deposit is read against. The token and the amount are read from the transaction itself. */
export interface PublicDepositExpectations {
  /** The vault the money goes into. */
  readonly vault: string;
  /** The address a public input's owner is paid change at: the ledger's own `addressFromKey`. */
  readonly addressOf: (owner: SignatureVerifyingKey) => string;
}

/** Why the one call is not this vault's public deposit of one public token, by the rule the page also checks. */
const publicDepositCallRefusal = (
  action: SubmittedIntent['actions'][number],
  vault: string,
  what: string
): string | null => {
  const deposit = readPublicDepositCall(action, vault);
  if (!('refused' in deposit)) return null;
  switch (deposit.refused) {
    case 'not-the-call':
      return `this is not ${what}: it must call this vault's public deposit and nothing else. Nothing was sent.`;
    case 'split':
      return (
        `this is not ${what}: its call is split across two parts of the transaction, so the chain could apply one ` +
        'part and refuse the other. Nothing was sent.'
      );
    case 'more-than-public':
      return `this is not ${what}: the call asks for more than public money going into the vault. Nothing was sent.`;
    case 'not-one-token':
      return (
        `this is not ${what}: it does not put exactly one public token, a positive amount of it, into the vault. ` +
        'Nothing was sent.'
      );
    default:
      return `this is not ${what}: what it asks for could not be read, so it was not paid for. Nothing was sent.`;
  }
};

/** Why the public coins are not the depositor's own in and only their change out, or null when they are. */
const publicCoinsRefusal = (
  intent: SubmittedIntent,
  expect: PublicDepositExpectations,
  what: string
): string | null => {
  const offers = publicOffersOf(intent);
  const payers = new Set(offers.flatMap((o) => o.inputs.map((input) => bare(expect.addressOf(input.owner)))));
  if (payers.size === 0) {
    return (
      `this is not ${what}: nobody's public money pays for it, so the depositor's wallet has not finished it. ` +
      'Nothing was sent and no money moved. Put the money in again from your wallet.'
    );
  }
  if (offers.some((o) => o.outputs.some((out) => !payers.has(bare(out.owner))))) {
    return (
      `this is not ${what}: it pays public money to someone other than the vault and the depositor's own change. ` +
      'Nothing was sent.'
    );
  }
  return null;
};

/**
 * Null only for exactly one public deposit of one public token into this vault, paid for by the depositor's own
 * public money and balanced in it, so the fee payer adds only DUST; the token and amount are the call's own.
 */
export function refusalForPublicDeposit(tx: SubmittedTransaction, expect: PublicDepositExpectations): string | null {
  const what = "this company's public deposit into this vault";
  const intent = theOneIntentOf(tx);
  if (intent === null) return `this is not ${what}: it must carry exactly one set of actions. Nothing was sent.`;
  if (!paysNoFeeOfItsOwn(intent)) {
    return `this is not ${what}: it already pays a network fee from somewhere else. Nothing was sent.`;
  }
  const [action] = intent.actions;
  if (action === undefined || intent.actions.length !== 1) {
    return `this is not ${what}: it must call this vault's public deposit and nothing else. Nothing was sent.`;
  }
  const call = publicDepositCallRefusal(action, expect.vault, what);
  if (call !== null) return call;
  if (!privateOffersOf(tx).every(movesNoPrivateCoin)) {
    return `this is not ${what}: it moves private money as well, and a public deposit moves none. Nothing was sent.`;
  }
  const coins = publicCoinsRefusal(intent, expect, what);
  if (coins !== null) return coins;
  if (!balancedIn(tx, segmentsOf(tx, true))) {
    return (
      `this is not ${what}: it does not balance in its own money, and the company pays only the network ` +
      'fee. Nothing was sent and no money moved. Put the money in again from your wallet.'
    );
  }
  return null;
}
