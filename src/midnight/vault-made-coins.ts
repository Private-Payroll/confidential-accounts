/** The coins a vault call made, named from the note it spent, the vault's address and the nonce secret it held. */
import type { Hex } from '../core/crypto.js';
import { madeCoinNonce, spentNullifierOf, type VaultNonceCircuits } from './vault-coin-nonces.js';
import type { VaultCoin } from './vault-coins.js';
import type { AttemptedStep } from './vault-journal.js';

/** What names a coin the vault made: its circuits, its address and the nonce secret it held when the call was made. */
export interface MadeUnder {
  readonly circuits: VaultNonceCircuits;
  readonly vault: Hex;
  readonly secret: Hex;
}

/** Every change that could stay after one of `amounts` leaves `spent`, in order; an amount that spends it exactly keeps none. */
export const changeNotesOf = (spent: VaultCoin, amounts: readonly bigint[], under: MadeUnder): VaultCoin[] => {
  const leaving = amounts.filter((amount) => amount < spent.value);
  if (leaving.length === 0) return [];
  const nullifier = spentNullifierOf(under.circuits, under.vault, spent);
  const nonce = madeCoinNonce(under.circuits, 'change', under.secret, nullifier);
  return leaving.map((amount) => ({ nonce, token: spent.token, value: spent.value - amount }));
};

/** The change left after `amount` leaves `spent`, or nothing when it is spent exactly, as `payout` keeps none then. */
export const changeNoteOf = (spent: VaultCoin, amount: bigint, under: MadeUnder): VaultCoin | undefined =>
  changeNotesOf(spent, [amount], under)[0];

/**
 * The two notes a split of `amount` out of `spent` kept: the piece asked for, then the rest.
 * @throws when the split leaves nothing, which the vault refuses
 */
export const splitPiecesOf = (spent: VaultCoin, amount: bigint, under: MadeUnder): [VaultCoin, VaultCoin] => {
  if (amount <= 0n || amount >= spent.value) {
    throw new Error(
      `a split of ${amount} out of a note holding ${spent.value} is one the vault refuses, so it names no coin`
    );
  }
  const nullifier = spentNullifierOf(under.circuits, under.vault, spent);
  return [
    { nonce: madeCoinNonce(under.circuits, 'split', under.secret, nullifier), token: spent.token, value: amount },
    {
      nonce: madeCoinNonce(under.circuits, 'rest', under.secret, nullifier),
      token: spent.token,
      value: spent.value - amount
    }
  ];
};

/** The coin a payee received from `spent`, the note paid out of before the payment, so a lost payslip can be served again. */
export const paidCoinOf = (spent: VaultCoin, amount: bigint, under: MadeUnder): VaultCoin => {
  const { token } = spent;
  const nonce = madeCoinNonce(
    under.circuits,
    'payee',
    under.secret,
    spentNullifierOf(under.circuits, under.vault, spent)
  );
  return { nonce, token, value: amount };
};

/** The change of a step that spent several notes holding `held` and paid `paid`, named from the first note; none when exact. */
export const changeAfterSpending = (
  first: VaultCoin,
  held: bigint,
  paid: bigint,
  under: MadeUnder
): VaultCoin | undefined => {
  if (paid >= held) return undefined;
  const nonce = madeCoinNonce(
    under.circuits,
    'change',
    under.secret,
    spentNullifierOf(under.circuits, under.vault, first)
  );
  return { nonce, token: first.token, value: held - paid };
};

/** The coin place `place` of a batch paid, named from the batch's first note. */
export const batchPaidCoinOf = (
  first: VaultCoin,
  place: 0 | 1 | 2 | 3,
  amount: bigint,
  under: MadeUnder
): VaultCoin => ({
  nonce: madeCoinNonce(
    under.circuits,
    `batch-${place}`,
    under.secret,
    spentNullifierOf(under.circuits, under.vault, first)
  ),
  token: first.token,
  value: amount
});

/**
 * The one note a merge kept, worth every note it merged, named from the first of them.
 * @throws when fewer than two notes are given
 */
export const mergedNoteOf = (spent: readonly VaultCoin[], under: MadeUnder): VaultCoin => {
  const first = spent[0];
  if (first === undefined || spent.length < 2) {
    throw new Error('a merge takes at least two notes, so a merge of fewer kept no note');
  }
  return {
    nonce: madeCoinNonce(under.circuits, 'merge', under.secret, spentNullifierOf(under.circuits, under.vault, first)),
    token: first.token,
    value: spent.reduce((t, n) => t + n.value, 0n)
  };
};

/** Why no step the vault takes could be this journal line, or null when one could: each case is one the contract refuses. */
export const whyNoStepCouldBe = (step: AttemptedStep): string | null => {
  const notes = [step.spent, ...(step.further ?? [])];
  if (new Set(notes.map((n) => n.nonce)).size !== notes.length || notes.some((n) => n.token !== step.spent.token)) {
    return (
      'attempts a step that names one note twice, or notes of two tokens. The contract refuses that, so this ' +
      'attempt cannot have landed and the journal line is wrong.'
    );
  }
  const held = notes.reduce((t, n) => t + n.value, 0n);
  if (step.merge === true) {
    return notes.length < 2 || step.amount !== 0n
      ? `attempts a merge of ${notes.length} note(s) sending ${step.amount} out. A merge takes at least two notes and ` +
          'sends nothing, so this line is wrong.'
      : null;
  }
  if (step.amount <= 0n) return `attempts to pay ${step.amount}, which is not a payment.`;
  if (step.amount > held) {
    return (
      `attempts to pay ${step.amount} out of ${notes.length === 1 ? `note ${step.spent.nonce}, which` : `notes ${notes.map((n) => n.nonce).join(', ')}, which together`} the line says ` +
      `${notes.length === 1 ? 'holds' : 'hold'} ${held}. The contract refuses that, so this attempt cannot have landed ` +
      'and the journal line is wrong.'
    );
  }
  return null;
};

/**
 * The one coin a journalled step kept if it landed (a merge's coin or a payment's change), or nothing when it kept none.
 * @throws when no step the vault takes could be the line
 */
export const keptByAStep = (step: AttemptedStep, under: MadeUnder): VaultCoin | undefined => {
  const why = whyNoStepCouldBe(step);
  if (why !== null) throw new Error(`a journal line ${why}`);
  const notes = [step.spent, ...(step.further ?? [])];
  if (step.merge === true) return mergedNoteOf(notes, under);
  return changeAfterSpending(
    step.spent,
    notes.reduce((t, n) => t + n.value, 0n),
    step.amount,
    under
  );
};
