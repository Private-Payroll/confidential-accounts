/** Sends one step out of a company vault and settles what the chain did with it. */

import { bare, type Hex } from '../../../src/core/crypto.js';
import { messageOf } from '../../../src/core/what-was-thrown.js';
import { refusedBeforeSending } from './hand-over.js';
import type { EventOnTheWire, NoteOnTheWire } from './vault-builder.js';
import { type BuiltOnHereDoors, until } from './vault-doors.js';
import {
  A_PAYOUT,
  type PaymentInFlight,
  PaymentLandedUnrecorded,
  paymentLandsBy,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStartedElsewhere,
  PaymentStillInFlight,
  type PayoutDoors
} from './vault-payment-in-flight.js';
import { ownPaymentOnChain, recordedIfOvertaken, recordPayment, whyAfterTheSend } from './vault-payment-settled.js';
import { theWalletsIndexer } from './vault-read-here.js';
import { sentNothing } from './vault-start-stops.js';
import {
  MergeLandedUnrecorded,
  MergeNotAsBuilt,
  MergeNotYetSeen,
  StepOvertaken,
  type StepWords
} from './vault-step-out-refused.js';
import { HEX64, lowerOf, notesAsThisDeviceReadsThem } from './vault-step-reads.js';

/** Every zswap event the chain holds for one transaction, read on this device at the indexer the wallet names. */
export async function eventsHere(
  doors: Pick<BuiltOnHereDoors, 'builder' | 'indexer'>,
  vault: Hex,
  transactionHash: string
): Promise<EventOnTheWire[]> {
  return doors.builder.eventsOf({ transactionHash, indexer: await theWalletsIndexer(doors, vault) });
}

/** One built step out of the vault, as it is sent. */
interface StepSent {
  readonly notes: readonly NoteOnTheWire[];
  readonly amount: string;
  /** The one coin the step keeps, as the build read it, or `null` when it keeps none. */
  readonly kept: NoteOnTheWire | null;
  readonly merge: boolean;
  readonly tx: string;
  readonly send: (vault: Hex, tx: string) => Promise<{ txRef: string; transactionHash: string | null }>;
  readonly words: StepWords;
}

/** The commitment the vault holds for one of its notes, as its worker works it out. */
export const heldOfANote = async (doors: Pick<PayoutDoors, 'builder'>, vault: Hex, n: NoteOnTheWire): Promise<string> =>
  (
    await doors.builder.commitments({ vault, coin: { nonce: n.nonce, token: n.token, value: n.value } })
  ).held.toLowerCase();

/* What a payment that keeps no coin is found by on the chain, read from its built transaction; refused before
 * sending unless it names itself and carries exactly one payout of this vault. */
async function namedByItsOwnTransaction(
  doors: PayoutDoors,
  vault: Hex,
  tx: string
): Promise<Pick<PaymentInFlight, 'identifiers' | 'timeToLive' | 'transaction'>> {
  const read =
    typeof doors.builder.readTransaction === 'function' && typeof doors.builder.vaultCallOnChain === 'function'
      ? await doors.builder.readTransaction({ transaction: tx }).catch(() => null)
      : null;
  const payouts =
    read === null ? [] : read.calls.filter((c) => bare(c.address) === bare(vault) && A_PAYOUT.includes(c.entryPoint));
  if (read === null || read.identifiers.length === 0 || read.timeToLive === null || payouts.length !== 1) {
    throw refusedBeforeSending(
      new Error(
        'this page could not read the payment it built well enough to find it on the chain afterwards, so ' +
          'it did not send it. Nothing was sent and nobody was paid by it. Reload the page and pay again.'
      )
    );
  }
  return { identifiers: [...read.identifiers], timeToLive: read.timeToLive, transaction: tx };
}

/**
 * A kept step handed to `send`. One the send marks as having sent nothing is let go on this device and its failure
 * thrown as it is; any other failure is kept as why the step may have been sent, and the wait for it goes on.
 */
async function sentOrLetGo(
  doors: PayoutDoors,
  vault: Hex,
  claim: NonNullable<Awaited<ReturnType<PayoutDoors['inFlight']['claim']>>>,
  s: {
    readonly tx: string;
    readonly send: (vault: Hex, tx: string) => Promise<{ txRef: string; transactionHash: string | null }>;
    readonly words: StepWords;
  }
): Promise<{ readonly sent: { txRef: string; transactionHash: string | null }; readonly sendFailed?: string }> {
  doors.progress?.(s.words.sending);
  try {
    return { sent: await s.send(vault, s.tx) };
  } catch (e) {
    if (sentNothing(e)) {
      await doors.inFlight.forget(vault, claim).catch(() => {
        /* the next step settles it, and finds it never landed */
      });
      throw e;
    }
    return { sent: { txRef: '', transactionHash: null }, sendFailed: messageOf(e) };
  }
}

/**
 * One look for a payment that keeps no coin: landed or refused as its own transaction says; overtaken when a step the
 * journal names spent its note first and landed; otherwise null, to look again. Why a look could not answer is `said`.
 */
async function ownPaymentLook(
  doors: PayoutDoors,
  vault: Hex,
  {
    first,
    inFlight,
    heldSpent
  }: { readonly first: PaymentInFlight; readonly inFlight: PaymentInFlight; readonly heldSpent: string | null },
  said: (why: string) => void
) {
  const own = await ownPaymentOnChain(doors, vault, inFlight);
  if (own.of === 'landed') return { state: 'landed' as const, createdIn: own.transactionHash };
  if (own.of === 'refused') return { state: 'refused' as const, transactionHash: own.transactionHash };
  if (own.of === 'cannot' || own.of === 'not-known') said(own.why);
  /* Not seen yet: its note leaving says nothing, but a journalled step that spent it first and landed says this one
   * never can; only a view that read the vault's notes can say the note has left. */
  const now = await notesAsThisDeviceReadsThem(doors, vault).catch(() => null);
  if (now === null || now.onChain !== true || !Array.isArray(now.notes)) return null;
  if (now.notes.some((n) => n.toLowerCase() === heldSpent)) return null;
  try {
    const onChain = new Set<string>(now.notes.map((n: string) => lowerOf(n)));
    if (await recordedIfOvertaken(doors, vault, inFlight, onChain, paymentLandsBy(first), false, now.state)) {
      return { state: 'overtaken' as const };
    }
  } catch (e) {
    /* The step that spent it landed and its coin's transfer cannot be read yet: ask again. */
    if (e instanceof PaymentStillInFlight) return null;
    throw e;
  }
  return null;
}

/**
 * One look for a step that keeps a coin: its own transaction, by the hash the send named or found by the coin's own
 * commitment, judged by the vault worker; null to look again. Why a look could not answer is `said`.
 */
async function aKeptCoinLook(
  doors: PayoutDoors,
  vault: Hex,
  {
    kept,
    merge,
    hash,
    keptOutput
  }: {
    readonly kept: NoteOnTheWire | null;
    readonly merge: boolean;
    readonly hash: string | null;
    readonly keptOutput: string | null;
  },
  said: (why: string) => void
) {
  let own: { transactionHash: string; events: EventOnTheWire[] } | null;
  try {
    own =
      hash !== null
        ? { transactionHash: hash, events: await eventsHere(doors, vault, hash) }
        : await doors.builder.createdBy({
            vault,
            commitment: keptOutput!,
            indexer: await theWalletsIndexer(doors, vault)
          });
  } catch {
    /* The indexer does not hold it yet, or could not be asked: ask again. */
    return null;
  }
  if (own === null) return null;
  let answer: Awaited<ReturnType<typeof doors.builder.confirmPayment>>;
  try {
    answer = await doors.builder.confirmPayment({
      vault,
      transactionHash: String(own.transactionHash).toLowerCase(),
      change: kept,
      events: own.events,
      ...(merge ? { merge: true as const } : {})
    });
  } catch (e) {
    /* The check could not be made this time; the next look asks again, of a new worker if this one stopped. */
    said(whyAfterTheSend(e));
    return null;
  }
  return answer.state === 'not-yet' ? null : answer;
}

/* Writes a landed step into the vault's record and forgets what was kept of it; a failed write says it landed unrecorded. */
async function recordedAfterLanding(
  doors: PayoutDoors,
  vault: Hex,
  o: {
    readonly claim: string;
    readonly step: Pick<StepSent, 'notes' | 'amount' | 'kept' | 'words'>;
    readonly createdIn: Hex | null;
  }
): Promise<void> {
  const [note, ...further] = o.step.notes;
  doors.progress?.(o.step.words.recording);
  try {
    await recordPayment(
      doors,
      vault,
      note!.nonce,
      further.map((n) => n.nonce),
      o.step.amount,
      o.step.kept,
      o.createdIn
    );
  } catch (cause) {
    throw o.step.words.landedUnrecorded(vault, o.createdIn ?? '', messageOf(cause));
  }
  await doors.inFlight.forget(vault, o.claim).catch(() => {
    /* the next step finds it recorded and forgets it */
  });
}

/* One built step out of the vault, kept, sent, watched and recorded: confirmed only by its own transaction's events,
 * or the coin it kept, or for a payment keeping none its own transaction taking effect; never a service's hash. */
export async function sendAStepOut(
  doors: PayoutDoors,
  vault: Hex,
  s: StepSent
): Promise<{ readonly txRef: string; readonly hash: string | null; readonly createdIn: Hex | null }> {
  const [note, ...further] = s.notes;
  if (note === undefined)
    throw refusedBeforeSending(new Error('a step that spends no note is not sent. Nothing was sent.'));
  /* A payment that keeps no coin is known on the chain only by its own transaction, so it is sent only when that
   * transaction names itself. */
  const byItsOwn = s.kept === null && !s.merge;
  const named: Pick<PaymentInFlight, 'identifiers' | 'timeToLive' | 'transaction'> = byItsOwn
    ? await namedByItsOwnTransaction(doors, vault, s.tx)
    : {};
  /* Kept on this device before it is sent, and this may not move below the send: from the send on the step may
   * land whatever happens to this page, and this is what lets the record be written. */
  const first: PaymentInFlight = {
    spent: { nonce: note.nonce, token: note.token, value: note.value },
    ...(further.length === 0
      ? {}
      : { further: further.map((n) => ({ nonce: n.nonce, token: n.token, value: n.value })) }),
    ...(s.merge ? { merge: true as const } : {}),
    amount: s.amount,
    change: s.kept,
    recordedAt: (doors.now ?? (() => new Date()))().getTime(),
    txRef: '',
    transactionHash: null,
    ...named
  };
  const claim = await doors.inFlight.claim(vault, first);
  if (claim === null) throw new PaymentStartedElsewhere(vault);

  const { sent, sendFailed } = await sentOrLetGo(doors, vault, claim, s);

  /* ---- from here the money may have moved, and every failure says so ---- */
  try {
    const inFlight: PaymentInFlight = { ...first, txRef: sent.txRef, transactionHash: sent.transactionHash };
    await doors.inFlight.update(vault, claim, inFlight).catch(() => {
      /* the record kept before still names the coin kept, or the payment's own transaction */
    });
    const answered = sent.transactionHash === null ? null : sent.transactionHash.toLowerCase();
    const hash = answered !== null && HEX64.test(answered) ? answered : null;
    doors.progress?.(s.words.waiting);
    /* Without a name from the send, a step that kept a coin is found by that coin's commitment in the vault's history,
     * and its events judged as a named transaction's are. */
    const heldSpent = byItsOwn ? await heldOfANote(doors, vault, s.notes[0]!) : null;
    const keptOutput =
      hash === null && s.kept !== null ? (await doors.builder.commitments({ vault, coin: s.kept })).output : null;
    let unchecked: string | undefined;
    const said = (why: string) => {
      unchecked = why;
    };
    const confirmed = await until(doors, async () =>
      byItsOwn
        ? ownPaymentLook(doors, vault, { first, inFlight, heldSpent }, said)
        : aKeptCoinLook(doors, vault, { kept: s.kept, merge: s.merge, hash, keptOutput }, said)
    );
    if (confirmed === null) {
      throw s.words.notYetSeen(
        vault,
        sent.txRef,
        sendFailed ?? (byItsOwn || hash !== null ? unchecked : 'the service could not name the transaction it sent')
      );
    }
    if (confirmed.state === 'refused') {
      await doors.inFlight.forget(vault, claim).catch(() => {
        /* the next step settles it, and finds it refused */
      });
      throw new PaymentRefusedOnChain(vault, confirmed.transactionHash);
    }
    if (confirmed.state === 'overtaken') {
      await doors.inFlight.forget(vault, claim).catch(() => {
        /* the next look finds its note gone from the record and forgets it */
      });
      throw new StepOvertaken(vault, s.words.what);
    }
    if (confirmed.state === 'not-as-built') throw s.words.notAsBuilt(vault, hash ?? '', confirmed.why);
    const createdIn = confirmed.createdIn;
    await recordedAfterLanding(doors, vault, { claim, step: s, createdIn });
    doors.progress?.('done');
    return { txRef: sent.txRef, hash: byItsOwn ? createdIn : hash, createdIn };
  } catch (e) {
    if (
      e instanceof PaymentNotYetSeen ||
      e instanceof PaymentNotAsBuilt ||
      e instanceof PaymentLandedUnrecorded ||
      e instanceof MergeNotYetSeen ||
      e instanceof MergeNotAsBuilt ||
      e instanceof MergeLandedUnrecorded ||
      e instanceof StepOvertaken ||
      e instanceof PaymentRefusedOnChain
    )
      throw e;
    throw s.words.notYetSeen(vault, sent.txRef, whyAfterTheSend(e));
  }
}
