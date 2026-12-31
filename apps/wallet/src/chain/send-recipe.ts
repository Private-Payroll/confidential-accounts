/** What a payment says it will do, read from the transaction itself and never from the form it was asked for in. */
import { nativeToken, Transaction } from '@midnightntwrk/ledger-v9';
import type { BalancingRecipe } from '@midnightntwrk/wallet-sdk-facade';

import { carriedBy } from './carried.js';

/* What this file reads of a ledger transaction: its intents' unshielded offers and DUST spends. */
interface OfferRead {
  readonly inputs?: readonly unknown[];
  readonly outputs?: readonly { readonly owner: string; readonly type: string; readonly value: bigint }[];
  readonly signatures?: readonly unknown[];
}
interface TransactionRead {
  readonly intents?: Map<
    number,
    {
      readonly guaranteedUnshieldedOffer?: OfferRead;
      readonly fallibleUnshieldedOffer?: OfferRead;
      readonly dustActions?: { readonly spends?: readonly { readonly vFee: bigint }[] };
    }
  >;
}

/** The handles a recipe carries, whatever its shape. */
const handlesIn = (recipe: BalancingRecipe) => {
  switch (recipe.type) {
    case 'UNPROVEN_TRANSACTION':
      return [recipe.transaction];
    case 'FINALIZED_TRANSACTION':
      return [recipe.originalTransaction, recipe.balancingTransaction];
    case 'UNBOUND_TRANSACTION':
      return recipe.balancingTransaction
        ? [recipe.baseTransaction, recipe.balancingTransaction]
        : [recipe.baseTransaction];
  }
};

/** The ledger transactions a recipe carries. One that cannot be read in full is refused: a fee or a payment read from half
 * of it would be a confirmation of something else. */
const transactionsIn = (recipe: BalancingRecipe): TransactionRead[] =>
  handlesIn(recipe).map((handle) => {
    const tx = carriedBy(handle);
    if (tx === null || typeof tx !== 'object') {
      throw new Error(
        'this wallet could not read the transaction it built for this payment, so it shows nothing to confirm'
      );
    }
    return tx as TransactionRead;
  });

/** The recipe's own fee, in SPECKs: what each of its DUST spends pays, summed. */
export const feeFromRecipe = (recipe: BalancingRecipe): bigint => {
  let fee = 0n;
  for (const tx of transactionsIn(recipe)) {
    for (const intent of tx.intents?.values() ?? []) {
      for (const spend of intent.dustActions?.spends ?? []) fee += spend.vFee;
    }
  }
  return fee;
};

/** STARs paid to one unshielded address, read out of the recipe's outputs. */
export const unshieldedStarsTo = (recipe: BalancingRecipe, ownerHex: string): bigint => {
  const night = nativeToken().raw;
  let stars = 0n;
  for (const tx of transactionsIn(recipe)) {
    for (const intent of tx.intents?.values() ?? []) {
      for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
        for (const out of offer?.outputs ?? []) {
          if (out.owner === ownerHex && out.type === night) stars += out.value;
        }
      }
    }
  }
  return stars;
};

/**
 * How many public inputs carry no signature, each being one the chain refuses the payment for. Both offers of an intent are
 * counted: a plain transfer lands in the fallible one.
 */
export const unsignedUnshieldedInputs = (recipe: BalancingRecipe): number => {
  let missing = 0;
  for (const tx of transactionsIn(recipe)) {
    for (const intent of tx.intents?.values() ?? []) {
      for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
        if (!offer) continue;
        const inputs = offer.inputs?.length ?? 0;
        const signatures = offer.signatures?.length ?? 0;
        if (inputs > signatures) missing += inputs - signatures;
      }
    }
  }
  return missing;
};

/** The ledger transaction a finished payment carries. @throws when it cannot be read, so that it is not sent */
const finishedIn = (finished: unknown) => {
  const tx = carriedBy(finished);
  if (!(tx instanceof Transaction)) {
    throw new Error('this wallet could not read the transaction it finished, so it did not send it');
  }
  return tx;
};

/** The identifiers of a finished payment: what the chain is asked about it by. */
export const identifiersOf = (finished: unknown): string[] => finishedIn(finished).identifiers();

/** The parts of a finished payment its money sits in: 0 for the one that always runs, else an intent's number. */
export const partsPaying = (finished: unknown): number[] => {
  const tx = finishedIn(finished);
  const intents = [...(tx.intents?.entries() ?? [])];
  const isInTheFirst =
    tx.guaranteedOffer !== undefined || intents.some(([, intent]) => intent.guaranteedUnshieldedOffer !== undefined);
  const others = intents.flatMap(([id, intent]) => (intent.fallibleUnshieldedOffer === undefined ? [] : [id]));
  return [...new Set([...(isInTheFirst ? [0] : []), ...(tx.fallibleOffer?.keys() ?? []), ...others])];
};
