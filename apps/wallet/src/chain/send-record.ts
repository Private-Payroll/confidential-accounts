/** What this wallet writes down of a payment on its way: the record, the ends it can have, and what each lets happen next. */
import type { FoundRow } from 'midnight-identity/store';

import { isFields } from '../accounts/record-checks.js';

export type PendingOutcome =
  /** `unseen`: the node called it final and the chain has not shown how it ended. `overrules`: the person was told before
   * that it never went through, or was let pay it again. */
  | { readonly name: 'sent'; readonly at: number; readonly unseen?: true; readonly overrules?: true }
  /** Refused by the chain, or with `atTheDoor` by the node alone, whose word a block may still overrule. */
  | { readonly name: 'failed'; readonly at: number; readonly reason: string; readonly atTheDoor?: true }
  /** Past its deadline the chain does not hold it, and the DUST its fee would have spent is still here. */
  | { readonly name: 'never'; readonly at: number }
  /** The chain does not show how it ended. `feeGone`: DUST of its fee has been spent. */
  | { readonly name: 'unconfirmed'; readonly at: number; readonly feeGone?: true }
  /** Not confirmed, and the person said to have checked: the same payment may be made again. */
  | { readonly name: 'let-go'; readonly at: number };

/** Who is paid and how much: two payments alike in both are the same payment. */
export interface Payment {
  readonly recipientBech32: string;
  readonly stars: bigint;
}

/** What the chain and the wallet are asked about a payment that left. */
export interface SendAsked {
  readonly identifiers: readonly string[];
  readonly kind: 'shielded' | 'unshielded';
  /** The parts of the transaction its money sits in, 0 being the one that always runs. Absent in a record kept before it was. */
  readonly parts?: readonly number[];
  /** The transaction's own deadline, epoch ms. */
  readonly ttlAt: number;
  /** The DUST coins its fee spends, each by its nullifier, and the block the wallet's DUST had been read to; in decimal.
   * Absent in a record kept before these were. */
  readonly feeSpent?: readonly string[];
  readonly fromBlock?: string;
}

/** What the engine writes down of a payment before it leaves. */
export interface SendDraft extends Payment, Required<SendAsked> {
  readonly feeSpecks: bigint;
}

export interface PendingSend extends SendAsked {
  /** The record's key: the transaction's first identifier. */
  readonly key: string;
  readonly account: number;
  readonly recipientBech32: string;
  /** STARs, as a decimal string: JSON has no bigint. */
  readonly stars: string;
  readonly feeSpecks: string;
  /** When it was written, before the submit call, epoch ms. */
  readonly submittedAt: number;
  /** It left while the wallet could not be saved: one opened from what was saved before counts its coins as free. */
  readonly unsaved?: true;
  readonly outcome: PendingOutcome | null;
  /** The records of this same payment that were here when it was written, by key. */
  readonly again?: readonly string[];
  /** Whether the person has seen the outcome. It hides the record, which another tab's older press must still find. */
  readonly understood: boolean;
}

/** A record that cannot be read: it may be of any payment, and has no name but the one it is stored under. */
export interface UnreadSend {
  readonly stored: FoundRow['sub'];
  /** Written by a later version of the wallet, so a reload reads it. */
  readonly newer: boolean;
}

/** Every record of one wallet, newest first, and those that cannot be read, which are never the same as none. */
export interface KeptSends {
  readonly records: readonly PendingSend[];
  readonly unread: readonly UnreadSend[];
}

/** By account, the block to look back to for what an open payment spent. */
export type OpenSends = ReadonlyMap<number, bigint>;

const MAY_BE_MADE_AGAIN: ReadonlySet<PendingOutcome['name']> = new Set(['failed', 'never', 'let-go']);

/** Why a payment was stopped before it left; the screen has the words for each. */
export type SendRefusal =
  | 'on-its-way'
  | 'not-confirmed'
  | 'already-sent'
  | 'tried-since'
  | 'landed-after-all'
  | 'unread'
  | 'newer'
  | 'not-read'
  | 'not-asked'
  | 'not-saved'
  | 'started-long-ago'
  | 'went-wrong';

export class SendRefused extends Error {
  readonly code: SendRefusal;
  constructor(code: SendRefusal, options?: ErrorOptions) {
    super(`The payment was stopped before it left this wallet: ${code}.`, options);
    this.name = 'SendRefused';
    this.code = code;
  }
}

/**
 * The records of this same payment that were here when the person pressed Send, by key. One that only the node refused comes
 * with what the chain is asked about it before the payment is made again.
 */
export type AtThePress = ReadonlyMap<string, SendAsked | null>;

/** The payment records of one paying account, as the send engine uses them. */
export interface SendRecords {
  /** @throws SendRefused while the same payment has no outcome yet, or landed after all unseen, or a record cannot be read. */
  readonly atThePress: (payment: Payment) => Promise<AtThePress>;
  /**
   * Writes the payment down, in the transaction that looks once more for the same one. Warning: never submit before it.
   *
   * @throws SendRefused for the same payment on its way, or made since the press; StorageError when it cannot be kept.
   */
  readonly write: (draft: SendDraft, before: AtThePress) => Promise<void>;
  /** Removes the record of a payment that did not leave after all. */
  readonly takeBack: (key: string) => Promise<void>;
  /** Notes that the wallet could not be saved with this payment's coins set aside. */
  readonly leftUnsaved: (key: string) => Promise<void>;
  readonly settle: (key: string, outcome: PendingOutcome) => Promise<void>;
}

const isFlag = (x: unknown): boolean => x === undefined || x === true;

const isOutcome = (x: unknown): x is PendingOutcome => {
  if (!isFields(x) || typeof x['at'] !== 'number') return false;
  switch (x['name']) {
    case 'sent':
      return isFlag(x['unseen']) && isFlag(x['overrules']);
    case 'failed':
      return typeof x['reason'] === 'string' && isFlag(x['atTheDoor']);
    case 'unconfirmed':
      return isFlag(x['feeGone']);
    default:
      return x['name'] === 'never' || x['name'] === 'let-go';
  }
};

const isDecimal = (x: unknown): x is string => typeof x === 'string' && /^\d+$/u.test(x);

const isRecord = (r: unknown): r is PendingSend =>
  isFields(r) &&
  typeof r['key'] === 'string' &&
  Array.isArray(r['identifiers']) &&
  r['identifiers'].every((id) => typeof id === 'string') &&
  typeof r['account'] === 'number' &&
  (r['kind'] === 'shielded' || r['kind'] === 'unshielded') &&
  typeof r['recipientBech32'] === 'string' &&
  isDecimal(r['stars']) &&
  typeof r['feeSpecks'] === 'string' &&
  typeof r['submittedAt'] === 'number' &&
  typeof r['ttlAt'] === 'number' &&
  (r['parts'] === undefined || (Array.isArray(r['parts']) && r['parts'].every(Number.isSafeInteger))) &&
  (r['feeSpent'] === undefined || (Array.isArray(r['feeSpent']) && r['feeSpent'].every(isDecimal))) &&
  (r['fromBlock'] === undefined || isDecimal(r['fromBlock'])) &&
  isFlag(r['unsaved']) &&
  (r['again'] === undefined || (Array.isArray(r['again']) && r['again'].every((key) => typeof key === 'string'))) &&
  (r['outcome'] === null || isOutcome(r['outcome'])) &&
  typeof r['understood'] === 'boolean';

/** What is asked about a payment, taken from its record. */
export const askedOf = ({ identifiers, kind, parts, ttlAt, feeSpent, fromBlock }: PendingSend): SendAsked => ({
  identifiers,
  kind,
  ...(parts !== undefined && { parts }),
  ttlAt,
  ...(feeSpent !== undefined && { feeSpent }),
  ...(fromBlock !== undefined && { fromBlock })
});

/** The payments in the rows found, whether from the store or as a screen draws them. */
export function sendsIn(rows: readonly FoundRow[]): KeptSends {
  const records: PendingSend[] = [];
  const unread: UnreadSend[] = [];
  for (const row of rows) {
    if (row.whole && isRecord(row.value)) records.push(row.value);
    else unread.push({ stored: row.sub, newer: 'why' in row && row.why.code === 'newer' });
  }
  return { records: records.sort((a, b) => b.submittedAt - a.submittedAt), unread };
}

/** @param again The records of this same payment that are here already. */
export function recordOf(draft: SendDraft, account: number, again: readonly string[] = []): PendingSend {
  const [key] = draft.identifiers;
  if (key === undefined) throw new Error('The payment has no identifier, so the chain could never be asked about it.');
  const { identifiers, kind, parts, recipientBech32, ttlAt, feeSpent, fromBlock } = draft;
  const stars = String(draft.stars);
  const feeSpecks = String(draft.feeSpecks);
  const about = { key, identifiers, account, kind, recipientBech32, stars, feeSpecks, ttlAt };
  const submittedAt = Date.now();
  return { ...about, parts, feeSpent, fromBlock, submittedAt, outcome: null, understood: false, again };
}

const isAtTheDoor = (outcome: PendingOutcome | null): boolean =>
  outcome?.name === 'failed' && outcome.atTheDoor === true;

/** Whether nothing said later changes this end: a block gave it. */
export const isFinal = (outcome: PendingOutcome): boolean =>
  (outcome.name === 'failed' && !isAtTheDoor(outcome)) || (outcome.name === 'sent' && outcome.unseen !== true);

/** How long past its deadline a payment the node refused is still asked about, by this device's clock, which may be fast. */
const ASKED_PAST_ITS_DEADLINE_MS = 60 * 60_000;

/**
 * Whether the chain is still to be asked about a payment: until it has answered, or the person has seen another end. One
 * the node refused is asked about until it can land no more, whether its end was seen or not.
 */
export const isAskedAbout = (
  { outcome, understood, ttlAt }: Pick<PendingSend, 'outcome' | 'understood' | 'ttlAt'>,
  now = Date.now()
): boolean => {
  if (outcome === null) return true;
  if (isAtTheDoor(outcome)) return now < ttlAt + ASKED_PAST_ITS_DEADLINE_MS;
  return !isFinal(outcome) && !understood;
};

/** Whether the person checks a payment that came from another device before they send it again. */
export const isToCheck = (send: PendingSend): boolean => {
  const { outcome, understood } = send;
  if (outcome === null) return true;
  if (isFinal(outcome)) return outcome.name === 'sent' && outcome.overrules === true && !understood;
  return !isAtTheDoor(outcome) || isAskedAbout(send);
};

/** Whether one end may take the place of another. */
const mayFollow = (here: PendingOutcome | null, next: PendingOutcome): boolean =>
  here === null ||
  (!isFinal(here) &&
    (isFinal(next) ||
      (here.name === 'unconfirmed' && next.name === 'let-go') ||
      (isAtTheDoor(here) && next.name === 'unconfirmed')));

/**
 * Returns the record with its new end, or unchanged when the end it already has must stand. A person who was told
 * something else before is shown the record once more.
 */
export const settled =
  (next: PendingOutcome) =>
  (here: PendingSend): PendingSend => {
    const { outcome: before } = here;
    if (!mayFollow(before, next)) return here;
    const saidOtherwise = before !== null && MAY_BE_MADE_AGAIN.has(before.name);
    return {
      ...here,
      outcome: next.name === 'sent' && saidOtherwise ? { ...next, overrules: true } : next,
      understood: here.understood && before?.name === next.name
    };
  };

/**
 * Marks that the person has seen how the payment ended. One whose end is not known stays on the screen, because only
 * its own button lets them pay again.
 */
export const seenByThePerson = (here: PendingSend): PendingSend =>
  here.outcome === null || here.outcome.name === 'unconfirmed' ? here : { ...here, understood: true };

/**
 * The newest later payment of the same money to the same payee that is on its way, not known or sent; none once it ends
 * in a way that allows paying again.
 */
export const madeAgainSince = (records: readonly PendingSend[], key: string): PendingSend | undefined =>
  records.find(
    ({ again, outcome }) => again?.includes(key) === true && (outcome === null || !MAY_BE_MADE_AGAIN.has(outcome.name))
  );

/** Stops a second payment of the same money. Records are compared by key, never by time, so no clock can hide one. */
export function sameAtThePress({ records, unread }: KeptSends, payment: Payment, before?: AtThePress): AtThePress {
  const same = records.filter(
    (r) => r.recipientBech32 === payment.recipientBech32 && r.stars === String(payment.stars)
  );
  if (same.some((r) => r.outcome === null)) throw new SendRefused('on-its-way');
  /*
   * An earlier version of the wallet hid an unconfirmed payment only after the person said that they had checked it.
   */
  if (same.some((r) => r.outcome?.name === 'unconfirmed' && !r.understood)) throw new SendRefused('not-confirmed');
  /* The person was last told that they could pay again, so they must first see that the payment did go through. */
  if (same.some(({ outcome, understood }) => outcome?.name === 'sent' && outcome.overrules === true && !understood))
    throw new SendRefused('landed-after-all');
  if (unread.length > 0) throw new SendRefused(unread.some((r) => r.newer) ? 'newer' : 'unread');
  const since = before === undefined ? [] : same.filter(({ key }) => !before.has(key));
  if (since.some(({ outcome }) => outcome !== null && !MAY_BE_MADE_AGAIN.has(outcome.name)))
    throw new SendRefused('already-sent');
  /* One that only the node refused since the press counts too: nobody asked the chain about it. */
  if (since.some(({ outcome }) => isAtTheDoor(outcome))) throw new SendRefused('tried-since');
  return new Map(same.map((r) => [r.key, isAtTheDoor(r.outcome) ? askedOf(r) : null]));
}
