/** Which notes a vault holds, what each is worth and which to spend: none of it is on chain or derivable, so a
 * disagreement with the chain leaves the money stuck. Blindings live in the contract; indexes are read from the chain. */
import type { Witnesses } from '../../contracts/managed-vault/contract/index.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { type ChainReadIndex, theTransactionTheseEventsAreFrom } from './note-index.js';
import { planRun, STEP_LIMITS } from './payment-plan.js';
import type { VaultCoin } from './vault-coins.js';
import type { SettledByTheChain } from './vault-pool-reconciled.js';

/** One note the vault can spend. It stores no blinding: the contract derives that from the coin and the vault. */
export interface Note {
  nonce: Hex;
  token: Hex;
  value: bigint;
  /** Where the chain filed the commitment, read from the events of `createdIn` for each payment and never stored;
   * `undefined` means not yet read, never zero, and a spend refuses it rather than guess (`witnessesOver`). */
  index?: bigint;
  /** The hash of the transaction that created this note, whose events carry its index; absent when none was kept. */
  createdIn?: Hex;
}

/** The vault's private state as a device holds it, with no seed and no blinding rule: the contract derives every
 * blinding from the coin and the vault's address, so a note an outsider deposits can still be opened. */
export interface VaultNotes {
  notes: Note[];
  /** What a rebuild learned from the chain about a nonce its records described more than one way; nothing that
   * spends reads it, and it is kept because the chain answers only while it still holds the coin. */
  settled?: readonly SettledByTheChain[];
}

/** What a walk marks the change it puts back with, until the payment that makes it records a hash: not a hash, so
 * no spend reads it, and it counts only on a note with the walk's own `sim:` nonce. */
const WILL_BE_RECORDED = 'sim:recorded-by-the-payment-that-makes-it' as Hex;

/** Whether a payment can spend this note: it must record the transaction that created it, in the shape of a
 * transaction hash, since the note's index is read from that transaction's events. */
export const aPaymentCanSpend = (note: Note): boolean => {
  if (note.createdIn === WILL_BE_RECORDED) return String(note.nonce).startsWith('sim:');
  if (note.createdIn === undefined) return false;
  try {
    theTransactionTheseEventsAreFrom([], { hash: note.createdIn });
    return true;
  } catch {
    return false;
  }
};

/** The smallest note of `token` covering `amount`, ties broken by nonce so array order never matters; no payment
 * chooses by it, only a model of the circuit whose notes carry no transaction. */
export const smallestNoteCovering = (notes: readonly Note[], token: Hex, amount: bigint): Note | undefined => {
  const usable = notes.filter((n) => n.token === token && n.value >= amount);
  if (usable.length === 0) return undefined;
  return usable.reduce((a, b) => (b.value < a.value || (b.value === a.value && b.nonce < a.nonce) ? b : a));
};

/** What `choosingNotesToSpend` answers. */
export type NoteChoice =
  /** `notes` in place order: the first is the note the payment is offered, the rest the further notes it draws on. */
  | { readonly of: 'chosen'; readonly notes: readonly Note[]; readonly passedOver: readonly Note[] }
  | { readonly of: 'no-notes-of-token' }
  | { readonly of: 'none-covers'; readonly largest: bigint; readonly held: bigint; readonly count: number }
  | { readonly of: 'stranded'; readonly notes: readonly Note[] };

/**
 * The notes one payment's step draws on, as the run planner plans a single
 * payment, or nothing when its step cannot be made without a merge first.
 */
const aPaymentsStep = (
  notes: readonly Note[],
  token: Hex,
  amount: bigint,
  spendable: (n: Note) => boolean
): Note[] | undefined => {
  const plan = planRun({
    token,
    notes: notes.map((n) => ({ id: n.nonce, token: n.token, value: n.value, spendable: spendable(n) })),
    units: [{ kind: 'payment', payees: [{ id: 'this payment', amount, nonce: 'this payment' }] }]
  });
  const step = plan.ok ? plan.steps[0] : undefined;
  if (step === undefined || step.kind === 'merge') return undefined;
  const byNonce = new Map(notes.map((n) => [n.nonce, n]));
  return step.notes.map((r) => {
    if (r.kind !== 'held') throw new Error("a single payment's first step draws only on notes the vault holds now");
    return byNonce.get(r.id as Hex)!;
  });
};

/** Which notes a payment of `amount` in `token` spends, or why none: the run planner's choice (`planRun`), from notes a
 * payment can spend; those it cannot are named, and `stranded` when only they would pay, since that repair differs. */
export const choosingNotesToSpend = (notes: readonly Note[], token: Hex, amount: bigint): NoteChoice => {
  const ofToken = notes.filter((n) => n.token === token);
  if (ofToken.length === 0) return { of: 'no-notes-of-token' };
  const inOrder = (a: Note, b: Note) =>
    a.value > b.value ? -1 : a.value < b.value ? 1 : a.nonce < b.nonce ? -1 : a.nonce > b.nonce ? 1 : 0;
  const cannot = ofToken.filter((n) => !aPaymentCanSpend(n)).sort(inOrder);
  const chosen = aPaymentsStep(ofToken, token, amount, aPaymentCanSpend);
  if (chosen !== undefined) return { of: 'chosen', notes: chosen, passedOver: cannot };
  if (cannot.length > 0 && aPaymentsStep(ofToken, token, amount, () => true) !== undefined) {
    return { of: 'stranded', notes: cannot };
  }
  const most = ofToken.reduce((a, b) => (b.value > a.value ? b : a));
  return {
    of: 'none-covers',
    largest: most.value,
    held: ofToken.reduce((n, x) => n + x.value, 0n),
    count: ofToken.length
  };
};

/** Why no note can make a payment, in the one sentence both a payment's refusal and the walk's answer give. */
const whyNoNote = (choice: Exclude<NoteChoice, { of: 'chosen' }>, token: Hex, amount: bigint): string => {
  if (choice.of === 'no-notes-of-token') return `this vault holds no notes of ${token}`;
  if (choice.of === 'none-covers') {
    return (
      `no ${STEP_LIMITS.paymentNotes} notes a payment can spend cover ${amount}: the largest is ${choice.largest} and the pool holds ` +
      `${choice.held} across ${choice.count} notes. Merge them first — a payment cannot.`
    );
  }
  const which = choice.notes.map((n) => `${n.nonce} (${n.value})`).join(', ');
  return (
    `the notes this vault can spend do not cover ${amount}, and ${choice.notes.length === 1 ? 'one more note' : `${choice.notes.length} more notes`} would: ${which}. ` +
    `${choice.notes.length === 1 ? 'It does not record' : 'None of them records'} which transaction ` +
    "created it with a hash a spend can read, so a payment cannot read its place in the chain's " +
    "commitment tree. The money is still on chain and still the vault's. Name the transaction " +
    'that paid it in to recordCreatingTransaction, or rebuild the pool so the chain is asked, and ' +
    'pay again.'
  );
};

/** The notes a payment of `amount` in `token` spends, in place order, or a refusal naming the reason and its repair. */
export const notesToSpend = (notes: readonly Note[], token: Hex, amount: bigint): Note[] => {
  const choice = choosingNotesToSpend(notes, token, amount);
  if (choice.of === 'chosen') return [...choice.notes];
  throw new Error(whyNoNote(choice, token, amount));
};

/** The pool after one step out of the vault: every note it spent (`spent`, in place order) gone and the one coin it
 * kept (`kept`) in their place, worth what they held less what left (`pays`), or a refusal. */
export const afterStep = (
  state: VaultNotes,
  step: {
    readonly spent: readonly Hex[];
    readonly pays: bigint;
    readonly kept: VaultCoin | undefined;
    readonly merge?: boolean;
  },
  createdIn?: Hex
): VaultNotes => {
  if (step.spent.length === 0) throw new Error('a step that spent no note is not a step out of this vault');
  if (new Set(step.spent).size !== step.spent.length) {
    throw new Error('a step names one note twice; the vault spends a note once, so this is not a step it made');
  }
  if (step.merge === true && (step.spent.length < 2 || step.pays !== 0n)) {
    throw new Error('a merge spends at least two notes and sends nothing out of the vault; this is not one');
  }
  const spentNotes = step.spent.map((nonce) => {
    const n = state.notes.find((x) => x.nonce === nonce);
    if (!n) throw new Error(`this vault has no note ${nonce} to spend; its pool and the chain disagree`);
    return n;
  });
  const first = spentNotes[0]!;
  const what = spentNotes.length === 1 ? `note ${first.nonce} holds` : `notes ${step.spent.join(', ')} hold`;
  if (spentNotes.some((n) => n.token !== first.token)) {
    throw new Error(`${what} more than one token, and a step spends notes of the token it pays only`);
  }
  const held = spentNotes.reduce((t, n) => t + n.value, 0n);
  if (step.pays > held) {
    throw new Error(
      spentNotes.length === 1
        ? `note ${first.nonce} holds ${held} and the payment is ${step.pays}`
        : `${what} ${held} together and the step pays ${step.pays}`
    );
  }
  const rest = state.notes.filter((n) => !step.spent.includes(n.nonce));
  const kept = held - step.pays;
  const label = spentNotes.length === 1 ? `note ${first.nonce}` : `notes ${step.spent.join(', ')}`;

  /* The contract emits no change for a note spent exactly, so a zero note kept here would be one the chain lacks. */
  if (kept === 0n) {
    if (step.kept !== undefined) {
      throw new Error(
        `${label} ${spentNotes.length === 1 ? 'was' : 'were'} spent exactly and the contract emits no change for that, but ` +
          `the call's outputs carry a coin of ${step.kept.value} coming back to the vault. The ` +
          'pool cannot be advanced from two answers about the same money — rebuild it from the ' +
          'chain with replayVault.'
      );
    }
    return { ...state, notes: rest };
  }

  if (step.kept === undefined) {
    /* Advancing on the read would drop a note the chain holds; advancing on the arithmetic would invent a nonce. */
    throw new Error(
      `${what} ${held} and the step pays ${step.pays}, so the vault kept ` +
        `${kept} — but the call's outputs carry no coin coming back to it. Something is being ` +
        'read that is not this step. The pool is NOT advanced: the coin is on chain and a ' +
        'guess at its nonce is a note nobody can spend.'
    );
  }
  if (step.kept.value !== kept) {
    throw new Error(
      `the coin coming back to this vault is worth ${step.kept.value} and the arithmetic says ` +
        `${kept} (${label} of ${held}, paying ${step.pays}). These are two claims ` +
        'about the same money and there is no correct way to pick one.'
    );
  }
  if (step.kept.token !== first.token) {
    throw new Error(
      `the coin coming back to this vault is of ${step.kept.token} and the note spent was of ` +
        `${first.token}. That is not this payout's change.`
    );
  }

  return {
    ...state,
    notes: [
      ...rest,
      {
        nonce: step.kept.nonce,
        token: step.kept.token,
        value: step.kept.value,
        ...(createdIn === undefined ? {} : { createdIn })
      }
    ]
  };
};

/** The pool after a payment: the spent note gone and its change, read from the call's outputs and never derived, in
 * its place, each checked against the contract's own arithmetic. */
export const afterPayment = (
  state: VaultNotes,
  spentNonce: Hex,
  amount: bigint,
  /** The coin the payment handed back, read from the call's own outputs; `undefined` when it was spent exactly. */
  change: VaultCoin | undefined,
  /** The hash of the payment's own transaction, where the change note's index is read later; never the index. */
  createdIn?: Hex
): VaultNotes => afterStep(state, { spent: [spentNonce], pays: amount, kept: change }, createdIn);

/** Whether a run can be paid out of this pool, walking its payments in order through `choosingNotesToSpend`, since
 * a total that covers a run can still stop halfway; it reads the pool only and is no reconciliation with the chain. */
export const paymentsFitAnswer = (
  state: VaultNotes,
  payments: readonly { token: Hex; amount: bigint }[]
): PaymentsFitAnswer => {
  let notes: readonly Note[] = state.notes;
  for (const [i, p] of payments.entries()) {
    /* The change this walk puts back does not exist yet, so it is marked as one a payment can spend (`WILL_BE_RECORDED`). */
    const choice = choosingNotesToSpend(notes, p.token, p.amount);
    if (choice.of !== 'chosen') {
      return {
        of: 'does-not-fit',
        payment: i + 1,
        payments: payments.length,
        why:
          `payment ${i + 1} of ${payments.length} cannot be made out of this vault: ` +
          whyNoNote(choice, p.token, p.amount)
      };
    }
    const chosen = choice.notes;
    const rest = notes.filter((n) => !chosen.some((c) => c.nonce === n.nonce));
    const kept = chosen.reduce((t, n) => t + n.value, 0n) - p.amount;
    notes =
      kept === 0n
        ? rest
        : /* A `sim:` nonce, not 64 hex characters, so one that escapes this walk is refused by everything downstream. */
          [
            ...rest,
            {
              nonce: `sim:${i}` as Hex,
              token: p.token,
              value: kept,
              index: 0n,
              createdIn: WILL_BE_RECORDED
            }
          ];
  }
  return { of: 'fits' };
};

/** The walk's answer as plain data, so a run the notes cannot make is told from a failure to ask without reading words. */
export type PaymentsFitAnswer =
  | { readonly of: 'fits' }
  | { readonly of: 'does-not-fit'; readonly payment: number; readonly payments: number; readonly why: string };

/** The same walk, refusing with its reason when the notes cannot make the payments. */
export const paymentsFit = (state: VaultNotes, payments: readonly { token: Hex; amount: bigint }[]): void => {
  const answer = paymentsFitAnswer(state, payments);
  if (answer.of === 'does-not-fit') throw new Error(answer.why);
};

/** The pool after a deposit, from a module that reaches none of the chain's readers, so a page records it the same way. */
export { afterDeposit } from './vault-note-deposit.js';

/** A copy of the pool with one note's index as the chain reported it; only `noteIndexFrom` makes a `ChainReadIndex`,
 * and a payment uses the copy for one call without saving it. */
export const withIndexRead = (state: VaultNotes, nonce: Hex, index: ChainReadIndex): VaultNotes => {
  const note = state.notes.find((n) => n.nonce === nonce);
  if (!note) {
    throw new Error(
      `this vault's pool has no note ${nonce}, so there is nothing to record an index against. ` +
        'The pool may have moved on since the note was chosen; choose again.'
    );
  }
  return {
    ...state,
    notes: state.notes.map((n) => (n.nonce === nonce ? { ...n, index } : n))
  };
};

/** What the vault holds of one token. Public knowledge to its owner only. */
export const balanceOf = (state: VaultNotes, token: Hex): bigint =>
  state.notes.filter((n) => n.token === token).reduce((n, x) => n + x.value, 0n);

/** The vault's second witness, for a call built without the vault's nonce secret opened: it refuses by name rather
 * than answer with a value the contract would refuse anyway. */
export const noSecretHere = () => (): never => {
  throw new Error(
    "this vault call needs the vault's nonce secret, and this call was built without it. Nothing " +
      'was proved or sent. A split, or a change to the secret, is built where the secret is opened.'
  );
};

/** The witnesses for a call that reads none (the public deposit, payout and forget): each refuses by name, since a
 * note or an empty pool handed over here would be a claim about private money this path never read. */
export const witnessesWithoutAPool = () => ({
  noteToSpend: (_ctx: unknown, _token: Uint8Array, amount: bigint): never => {
    throw new Error(
      `this vault was asked which note to spend for ${amount} on a call that has no note pool. ` +
        'The unshielded circuits move a LEDGER BALANCE and read no witness, so either the ' +
        'contract has changed or this call was routed to the wrong circuit. Nothing is ' +
        'substituted: a note handed over here would be one this path never established the ' +
        'vault holds.'
    );
  },
  nonceSecret: noSecretHere()
});

/** The witnesses the compiled vault calls for a call offered `offered` as its first note: the witness chooses
 * nothing, so the note spent first and the notes beside it come from one choice. */
export const witnessesOver = (
  get: () => VaultNotes,
  pending: { spending?: Hex },
  /** The note this call is offered first, or a getter read at the moment the circuit asks, for witnesses bound once. */
  offered?: Hex | (() => Hex | undefined)
) =>
  ({
    noteToSpend: (ctx: unknown, token: Uint8Array, amount: bigint) => {
      const offer = typeof offered === 'function' ? offered() : offered;
      if (offer === undefined) {
        throw new Error(
          `this vault was asked which note to spend for ${amount} on a call that was offered none. A payment's ` +
            'notes are chosen before the call, and the first of them is the one offered here. Nothing is ' +
            'substituted.'
        );
      }
      const note = get().notes.find((n) => n.nonce === offer);
      if (note === undefined) {
        throw new Error(
          `the note offered to this call, ${offer}, is not in the copy of the pool the call was given. ` +
            'The pool may have moved on since the notes were chosen; choose again.'
        );
      }
      if (note.token !== toHex(token)) {
        throw new Error(
          `the note offered to this call is of ${note.token} and the call pays ${toHex(token)}. ` +
            'Nothing is spent from a note of another token.'
        );
      }
      /* The one place an unread index is refused: a wrong one builds a merkle path for another leaf, and can end in a
       * trap inside the ledger rather than a refusal anyone can act on. */
      if (note.index === undefined) {
        throw new Error(
          `the vault's note ${note.nonce} is the one to spend for ${amount}, and its position in ` +
            'the chain\x27s commitment tree has not been read for this call. It cannot be spent ' +
            'until it is: the transaction would carry a merkle path for a different leaf. The note ' +
            'is safe, because an index is not part of a commitment. Its index is read from the ' +
            'events of the transaction that created it, which a private payment does before it ' +
            'calls. NOTHING HERE MAY SUBSTITUTE A NUMBER.'
        );
      }
      pending.spending = note.nonce;
      return [
        ctx,
        {
          nonce: fromHex(note.nonce),
          color: fromHex(note.token),
          value: note.value,
          mt_index: note.index
        }
      ];
    },
    /* A payment's notes are the device's to choose, since the contract must not see which exist; blindings are not. */
    nonceSecret: noSecretHere()
  }) satisfies Witnesses<unknown>;
