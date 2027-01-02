/** Sends one step out of a company vault and settles what the chain did with it. */

import { bare, type Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { type CallKept, proofWasRefused, refusedBeforeSending, saysNothingWasSent } from './hand-over.js';
import { PersonPaidAlready } from './line-paid-here.js';
import { whyAfterTheSend } from './own-call-on-chain.js';
import { payerKeptOn, whyNoPayerIsAsked } from './payer-asked-before.js';
import { badProofPointedOn } from './payment-proved-where-chosen.js';
import type { EventOnTheWire, NoteOnTheWire } from './vault-builder.js';
import { type BuiltOnHereDoors, until } from './vault-doors.js';
import {
  A_MERGE_CALL,
  A_PAYOUT,
  type PaidByAPayment,
  type PaymentInFlight,
  PaymentLandedUnrecorded,
  paymentLandsBy,
  PaymentNotAsBuilt,
  PaymentNotYetSeen,
  PaymentRefusedOnChain,
  PaymentStartedElsewhere,
  PaymentStillInFlight,
  type PayoutDoors,
  type StepOnItsWay
} from './vault-payment-in-flight.js';
import { ownPaymentOnChain, recordedIfOvertaken, recordPayment } from './vault-payment-settled.js';
import { theWalletsIndexer } from './vault-read-here.js';
import {
  MergeLandedUnrecorded,
  MergeNotAsBuilt,
  MergeNotYetSeen,
  MergeRefusedOnChain,
  StepOvertaken,
  type StepWords
} from './vault-step-out-refused.js';
import { chainTimeHere, lowerOf, notesAsThisDeviceReadsThem } from './vault-step-reads.js';

/** Every zswap event the chain holds for one transaction, read on this device at the indexer the wallet names. */
export async function eventsHere(
  doors: Pick<BuiltOnHereDoors, 'builder' | 'indexer'>,
  vault: Hex,
  transactionHash: string
): Promise<EventOnTheWire[]> {
  return doors.builder.eventsOf({ transactionHash, indexer: await theWalletsIndexer(doors, vault) });
}

/** One step out of the vault, as it is sent: just built, or kept from an earlier press. */
interface StepSent {
  readonly notes: readonly NoteOnTheWire[];
  readonly amount: string;
  /** The one coin the step keeps, as the build read it, or `null` when it keeps none. */
  readonly kept: NoteOnTheWire | null;
  readonly merge: boolean;
  /** Whose payment it is; absent on a merge. */
  readonly pays?: PaidByAPayment;
  readonly tx: string;
  /** The proof server that proved these bytes; absent when this device did. */
  readonly provedAt?: string | undefined;
  /** The kept step again as this device proved it from the same notes: its bytes take the kept ones' place. */
  readonly inItsPlace?: true;
  readonly send: (vault: Hex, tx: string, kept: CallKept) => Promise<void>;
  readonly words: StepWords;
}

/** What a kept step's record names its transaction by, every one of them read from the finished bytes. */
type NamedByItsTransaction = Required<Pick<PaymentInFlight, 'identifiers' | 'timeToLive' | 'transaction'>>;

/** The commitment the vault holds for one of its notes, as its worker works it out. */
export const heldOfANote = async (doors: Pick<PayoutDoors, 'builder'>, vault: Hex, n: NoteOnTheWire): Promise<string> =>
  (
    await doors.builder.commitments({ vault, coin: { nonce: n.nonce, token: n.token, value: n.value } })
  ).held.toLowerCase();

/* The step's finished bytes, what the chain knows them by and when they can no longer land; refused before sending
 * unless they name themselves and carry exactly this one step of this vault. */
async function finishedAndNamed(doors: PayoutDoors, vault: Hex, s: StepSent): Promise<NamedByItsTransaction> {
  const [read] = await Promise.allSettled([doors.builder.readTransaction?.({ transaction: s.tx, finish: true })]);
  const step = read.status === 'fulfilled' ? (read.value ?? null) : null;
  const circuits: readonly string[] = s.merge ? [A_MERGE_CALL] : A_PAYOUT;
  const calls =
    step === null ? [] : step.calls.filter((c) => bare(c.address) === bare(vault) && circuits.includes(c.entryPoint));
  if (
    step?.finished === undefined ||
    step.identifiers.length === 0 ||
    step.timeToLive === null ||
    calls.length !== 1 ||
    typeof doors.builder.vaultCallOnChain !== 'function'
  ) {
    throw refusedBeforeSending(
      new Error(
        `this wallet could not read ${s.words.what} well enough to find it on the chain afterwards, so it did ` +
          'not send it. Nothing was sent and no money moved. Reload the page and try again.'
      )
    );
  }
  return { identifiers: [...step.identifiers], timeToLive: step.timeToLive, transaction: step.finished };
}

/** Why a press that sent nothing cannot say so: another window holds the same bytes under its own claim. */
const TAKEN_UP_ELSEWHERE = 'another window of this browser has taken it up and may be sending it';

/** The step's record as it is kept while the call is sent, and whether a payer has been asked about these bytes. */
interface RecordKept {
  readonly claim: string;
  readonly record: PaymentInFlight & NamedByItsTransaction;
  readonly heldBefore: boolean;
  /** Why no payer is asked for these bytes now, or undefined when one may be. */
  readonly payerNotAsked: string | undefined;
  /** What was kept before, where these bytes took its place: another transaction, which may still land. */
  readonly inPlaceOf?: PaymentInFlight;
}

/** Why a step made again here may still land though the network refused this device's proof of it. */
const THE_FIRST_MAY_LAND =
  'the network did not take the proof this device made in its place, and the payment a server proved earlier can still be sent';

/**
 * Hands a kept step to `send`, and returns why it may still land. Its record goes only when the send says nothing was
 * sent and no other press or payer had these bytes, or the network refused their proof, which every copy carries.
 */
async function sentOrLetGo(
  doors: PayoutDoors,
  vault: Hex,
  s: StepSent,
  { claim, record, heldBefore, payerNotAsked, inPlaceOf }: RecordKept
): Promise<string | PersonPaidAlready | undefined> {
  doors.progress?.(s.words.sending);
  const payer = payerKeptOn(record, {
    landsBy: record.timeToLive,
    chainTime: () => chainTimeHere(doors, vault),
    keep: (said) => doors.inFlight.update(vault, claim, said)
  });
  try {
    await s.send(vault, record.transaction, {
      heldBefore,
      ...(payerNotAsked === undefined ? {} : { payerNotAsked }),
      feeAdded: payer.feeAdded,
      payerSaidNo: payer.payerSaidNo
    });
    return undefined;
  } catch (e) {
    if (e instanceof PersonPaidAlready) return e;
    const isOver = proofWasRefused(e);
    if (!isOver && (heldBefore || payer.asked() || !saysNothingWasSent(e))) return messageOf(e);
    /* Another window that took this record up may have sent these bytes, so their ending is never told from here. */
    const [there] = await Promise.allSettled([doors.inFlight.get(vault)]);
    if (there.status === 'rejected' || there.value?.claim !== claim) return TAKEN_UP_ELSEWHERE;
    if (inPlaceOf !== undefined) {
      /*
       * If the old record cannot be put back now, the new bytes stay on record. The next press finds them refused and
       * puts the old record back.
       */
      await Promise.allSettled([doors.inFlight.reclaim(vault, claim, inPlaceOf)]);
      return THE_FIRST_MAY_LAND;
    }
    /* A record not let go here is settled by the next step, which finds it never landed. */
    await Promise.allSettled([doors.inFlight.forget(vault, claim)]);
    throw badProofPointedOn(e, record.provedAt);
  }
}

/**
 * One look for a payment that keeps no coin: landed or refused as its own transaction says; overtaken when a step the
 * journal names spent its note first and landed; otherwise null, to look again. Why a look could not answer is `said`.
 */
async function ownPaymentLook(
  doors: PayoutDoors,
  vault: Hex,
  { record, heldSpent }: { readonly record: PaymentInFlight; readonly heldSpent: string | null },
  said: (why: string) => void
) {
  const own = await ownPaymentOnChain(doors, vault, record);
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
    if (await recordedIfOvertaken(doors, vault, record, onChain, paymentLandsBy(record), false, now.state)) {
      return { state: 'overtaken' as const };
    }
  } catch (e) {
    /* The step that spent it landed and its coin's transfer cannot be read yet: ask again. */
    if (e instanceof PaymentStillInFlight) return null;
    throw e;
  }
  return null;
}

/** One look for a step that keeps a coin: found by the coin's own commitment in the vault's history and judged by the
 * vault worker, or refused as its own transaction says; null to look again. Why a look could not answer is `said`. */
async function aKeptCoinLook(
  doors: PayoutDoors,
  vault: Hex,
  { record, keptOutput }: { readonly record: PaymentInFlight; readonly keptOutput: string },
  said: (why: string) => void
) {
  let own: Awaited<ReturnType<typeof doors.builder.createdBy>>;
  try {
    own = await doors.builder.createdBy({
      vault,
      commitment: keptOutput,
      indexer: await theWalletsIndexer(doors, vault)
    });
  } catch {
    /* The indexer does not hold it yet, or could not be asked: ask again. */
    return null;
  }
  if (own === null) {
    const itself = await ownPaymentOnChain(doors, vault, record);
    return itself.of === 'refused' ? { state: 'refused' as const, transactionHash: itself.transactionHash } : null;
  }
  let answer: Awaited<ReturnType<typeof doors.builder.confirmPayment>>;
  try {
    answer = await doors.builder.confirmPayment({
      vault,
      transactionHash: String(own.transactionHash).toLowerCase(),
      change: record.change,
      events: own.events,
      ...(record.merge === true ? { merge: true as const } : {})
    });
  } catch (e) {
    /* The check could not be made this time; the next look asks again, of a new worker if this one stopped. */
    said(whyAfterTheSend(e));
    return null;
  }
  return answer.state === 'not-yet' ? null : answer;
}

/**
 * Whether the transaction that made the step's coin is the very one this device sent, by the names the sent one carries.
 * An equal payment from the same note makes the same coin, so a step not told apart from one is never said to be this one.
 */
async function isTheOneSent(
  doors: PayoutDoors,
  vault: Hex,
  record: PaymentInFlight,
  createdIn: Hex | null
): Promise<boolean> {
  if (createdIn === null) return false;
  const seen = await ownPaymentOnChain(doors, vault, record);
  return seen.of === 'landed' && lowerOf(seen.transactionHash) === lowerOf(createdIn);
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

/** Whether a kept record names its own finished transaction, as every one written since those were kept does. */
export const isNamed = (p: PaymentInFlight): p is PaymentInFlight & NamedByItsTransaction =>
  p.transaction !== undefined && p.timeToLive !== undefined && p.identifiers !== undefined && p.identifiers.length > 0;

/** The step's record put where this press alone may let it go: a new one, or under a new claim in place of the kept one. */
async function keptBeforeItIsSent(
  doors: PayoutDoors,
  vault: Hex,
  s: StepSent,
  again: StepOnItsWay | undefined
): Promise<RecordKept> {
  if (again !== undefined && s.inItsPlace !== true) {
    const { claim: earlier, ...record } = again.step;
    if (!isNamed(record)) throw new PaymentStillInFlight(vault, paymentLandsBy(record));
    const claim = await doors.inFlight.reclaim(vault, earlier, record);
    if (claim === null) throw new PaymentStartedElsewhere(vault);
    return { claim, record, heldBefore: true, payerNotAsked: whyNoPayerIsAsked(record, again.blockTime) };
  }
  const [note, ...further] = s.notes;
  if (note === undefined)
    throw refusedBeforeSending(new Error('a step that spends no note is not sent. Nothing was sent.'));
  const record = {
    spent: { nonce: note.nonce, token: note.token, value: note.value },
    ...(further.length === 0
      ? {}
      : { further: further.map((n) => ({ nonce: n.nonce, token: n.token, value: n.value })) }),
    ...(s.merge ? { merge: true as const } : {}),
    ...(s.pays === undefined ? {} : { pays: s.pays }),
    ...(s.provedAt === undefined ? {} : { provedAt: s.provedAt }),
    amount: s.amount,
    change: s.kept,
    recordedAt: (doors.now ?? (() => new Date()))().getTime(),
    ...(await finishedAndNamed(doors, vault, s))
  };
  const claim =
    again === undefined
      ? await doors.inFlight.claim(vault, record)
      : await doors.inFlight.reclaim(vault, again.step.claim, record);
  if (claim === null) throw new PaymentStartedElsewhere(vault);
  /* The bytes it takes the place of may still land, so this record is held whatever becomes of its own send. */
  if (again === undefined) return { claim, record, heldBefore: false, payerNotAsked: undefined };
  const { claim: _earlier, ...inPlaceOf } = again.step;
  return { claim, record, heldBefore: true, payerNotAsked: undefined, inPlaceOf };
}

/** The endings of a step that may have been sent, each said by its own error. */
const SAID_ALREADY = [
  PaymentNotYetSeen,
  PaymentNotAsBuilt,
  PaymentLandedUnrecorded,
  PaymentRefusedOnChain,
  MergeNotYetSeen,
  MergeNotAsBuilt,
  MergeLandedUnrecorded,
  MergeRefusedOnChain,
  StepOvertaken,
  PersonPaidAlready
] as const;

/**
 * Sends one step out of the vault, kept on this device before anybody is asked to pay for it, and records it once the
 * chain shows it: by its own transaction, or the coin it kept, never by anyone's answer.
 *
 * @param again The same step as an earlier press kept it: its very bytes are sent again, or `s` in their place.
 */
export async function sendAStepOut(
  doors: PayoutDoors,
  vault: Hex,
  s: StepSent,
  again?: StepOnItsWay
): Promise<{ readonly own: boolean; readonly createdIn: Hex | null }> {
  const kept = await keptBeforeItIsSent(doors, vault, s, again);
  const sendFailed = await sentOrLetGo(doors, vault, s, kept);

  /* ---- from here the money may have moved, and every failure says so ---- */
  try {
    return await waitedForAndRecorded(doors, vault, s, kept, sendFailed);
  } catch (e) {
    if (SAID_ALREADY.some((said) => e instanceof said)) throw e;
    throw s.words.notYetSeen(vault, whyAfterTheSend(e));
  }
}

/** A step handed over, looked for on the chain until it shows how it ended, then recorded; its record is kept until then. */
async function waitedForAndRecorded(
  doors: PayoutDoors,
  vault: Hex,
  s: StepSent,
  { claim, record }: RecordKept,
  sendFailed: string | PersonPaidAlready | undefined
): Promise<{ readonly own: boolean; readonly createdIn: Hex | null }> {
  doors.progress?.(s.words.waiting);
  const byItsOwn = s.kept === null;
  const heldSpent = byItsOwn ? await heldOfANote(doors, vault, s.notes[0]!) : null;
  const keptOutput = s.kept === null ? '' : (await doors.builder.commitments({ vault, coin: s.kept })).output;
  let unchecked: string | undefined;
  const said = (why: string) => {
    unchecked = why;
  };
  const look = async () =>
    byItsOwn
      ? ownPaymentLook(doors, vault, { record, heldSpent }, said)
      : aKeptCoinLook(doors, vault, { record, keptOutput }, said);
  /* Only a send that went through is waited for: one that did not is looked for once, and its record stays held. */
  const confirmed = sendFailed === undefined ? await until(doors, look) : await look();
  /* A record not let go here is settled by the next step, which reads the same ending off the chain. */
  const letGo = () => Promise.allSettled([doors.inFlight.forget(vault, claim)]);
  /* Paid by another copy: this one's record stays until the next step reads how it ended. */
  if (confirmed === null)
    throw sendFailed instanceof PersonPaidAlready ? sendFailed : s.words.notYetSeen(vault, sendFailed ?? unchecked);
  if (confirmed.state === 'refused') {
    await letGo();
    throw s.words.refusedOnChain(vault, confirmed.transactionHash);
  }
  if (confirmed.state === 'overtaken') {
    await letGo();
    throw new StepOvertaken(vault, s.words.what);
  }
  if (confirmed.state === 'not-as-built') throw s.words.notAsBuilt(vault, '', confirmed.why);
  const { createdIn } = confirmed;
  await recordedAfterLanding(doors, vault, { claim, step: s, createdIn });
  doors.progress?.('done');
  return { own: byItsOwn || (await isTheOneSent(doors, vault, record, createdIn)), createdIn };
}
