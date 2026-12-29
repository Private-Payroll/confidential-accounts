/**
 * The wallet's record of each payment on its way, sealed in its store: written before the payment leaves, settled by what
 * the chain says of it, and looked at before the same payment is made again.
 */
import type { Secret } from 'midnight-identity/keys/derivation';
import { aDayPast, type FoundRow, type RowToKeep, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields } from '../accounts/record-checks.js';
import { answerFor, type ChainAnswer, type ChainReader, isKnownStatus, ownPartOf } from './seen-on-the-chain.js';
import { liveChain } from './the-live-chain.js';

export type PendingOutcome =
  | { readonly name: 'sent'; readonly at: number }
  | { readonly name: 'failed'; readonly at: number; readonly reason: string }
  /** Past its deadline the chain had not shown it. Never told as failed: it may have gone through unseen. */
  | { readonly name: 'unconfirmed'; readonly at: number };

/** Who is paid and how much: two payments alike in both are the same payment. */
export interface Payment {
  readonly recipientBech32: string;
  readonly stars: bigint;
}

/** What the engine writes down of a payment before it leaves. */
export interface SendDraft extends Payment {
  readonly identifiers: readonly string[];
  readonly kind: 'shielded' | 'unshielded';
  readonly feeSpecks: bigint;
  readonly ttlAt: number;
}

export interface PendingSend {
  /** The record's key: the transaction's first identifier. */
  readonly key: string;
  readonly identifiers: readonly string[];
  readonly account: number;
  readonly kind: 'shielded' | 'unshielded';
  readonly recipientBech32: string;
  /** STARs, as a decimal string: JSON has no bigint. */
  readonly stars: string;
  readonly feeSpecks: string;
  /** When it was written, before the submit call, epoch ms. */
  readonly submittedAt: number;
  /** The transaction's own deadline, epoch ms. */
  readonly ttlAt: number;
  readonly outcome: PendingOutcome | null;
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

/** Why a payment was stopped before it left; the screen has the words for each. */
export type SendRefusal =
  | 'on-its-way'
  | 'not-confirmed'
  | 'already-sent'
  | 'unread'
  | 'newer'
  | 'not-read'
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

/** The keys of the records of this same payment that were here when the person pressed Send. */
export type AtThePress = ReadonlySet<string>;

/** The payment records of one paying account, as the send engine uses them. */
export interface SendRecords {
  /** @throws SendRefused while the same payment has no outcome yet, or a record cannot be read. */
  readonly atThePress: (payment: Payment) => Promise<AtThePress>;
  /**
   * Writes the payment down, in the transaction that looks once more for the same one. Warning: never submit before it.
   *
   * @throws SendRefused for the same payment on its way, or made since the press; StorageError when it cannot be kept.
   */
  readonly write: (draft: SendDraft, before: AtThePress) => Promise<void>;
  readonly settle: (key: string, outcome: PendingOutcome) => Promise<void>;
}

const { sends } = WalletKinds;
const EVERY_SEND = { kind: sends, under: [] } as const;

const isOutcome = (x: unknown): x is PendingOutcome =>
  isFields(x) &&
  typeof x['at'] === 'number' &&
  (x['name'] === 'sent' || x['name'] === 'unconfirmed' || (x['name'] === 'failed' && typeof x['reason'] === 'string'));

const isRecord = (r: unknown): r is PendingSend =>
  isFields(r) &&
  typeof r['key'] === 'string' &&
  Array.isArray(r['identifiers']) &&
  r['identifiers'].every((id) => typeof id === 'string') &&
  typeof r['account'] === 'number' &&
  (r['kind'] === 'shielded' || r['kind'] === 'unshielded') &&
  typeof r['recipientBech32'] === 'string' &&
  typeof r['stars'] === 'string' &&
  /^\d+$/u.test(r['stars']) &&
  typeof r['feeSpecks'] === 'string' &&
  typeof r['submittedAt'] === 'number' &&
  typeof r['ttlAt'] === 'number' &&
  (r['outcome'] === null || isOutcome(r['outcome'])) &&
  typeof r['understood'] === 'boolean';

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

const recordsOf = (secret: Secret) => walletStore().of(walletIdOf(secret));

/** Every payment record of this wallet, read from the store. @throws StorageError */
export async function readSends(secret: Secret): Promise<KeptSends> {
  const [rows = []] = await recordsOf(secret).read([EVERY_SEND]);
  return sendsIn(rows);
}

/** Its day is one past the payment's own deadline: any confirm screen drawn beside it is worth nothing by then. */
const rowOf = (record: PendingSend): RowToKeep => ({
  kind: sends,
  sub: [record.key],
  value: record,
  until: aDayPast(record.ttlAt)
});

function recordOf(draft: SendDraft, account: number): PendingSend {
  const [key] = draft.identifiers;
  if (key === undefined) throw new Error('The payment has no identifier, so the chain could never be asked about it.');
  const { identifiers, kind, recipientBech32, ttlAt } = draft;
  const stars = String(draft.stars);
  const feeSpecks = String(draft.feeSpecks);
  const about = { key, identifiers, account, kind, recipientBech32, stars, feeSpecks, ttlAt };
  return { ...about, submittedAt: Date.now(), outcome: null, understood: false };
}

/** Stops a second payment of the same money. Records are compared by key, never by time, so no clock can hide one. */
function sameAtThePress({ records, unread }: KeptSends, payment: Payment, before?: AtThePress): AtThePress {
  const same = records.filter(
    (r) => r.recipientBech32 === payment.recipientBech32 && r.stars === String(payment.stars)
  );
  if (same.some((r) => r.outcome === null)) throw new SendRefused('on-its-way');
  if (same.some((r) => r.outcome?.name === 'unconfirmed' && !r.understood)) throw new SendRefused('not-confirmed');
  if (unread.length > 0) throw new SendRefused(unread.some((r) => r.newer) ? 'newer' : 'unread');
  if (before !== undefined && same.some((r) => !before.has(r.key) && r.outcome?.name !== 'failed'))
    throw new SendRefused('already-sent');
  return new Set(same.map((r) => r.key));
}

const isOver = (row: FoundRow, now: number): boolean =>
  row.whole &&
  isRecord(row.value) &&
  row.value.understood &&
  row.value.outcome !== null &&
  row.until !== null &&
  row.until <= now;

/** Changes one record on its own row as it is; one that is gone or cannot be read is left alone. */
async function changeSend(secret: Secret, key: string, changed: (here: PendingSend) => PendingSend): Promise<void> {
  await recordsOf(secret).change([{ kind: sends, sub: [key] }], ([rows = []]) => {
    const [here] = sendsIn(rows).records;
    const next = here === undefined ? undefined : changed(here);
    return { put: next === undefined || next === here ? [] : [rowOf(next)], answer: undefined };
  });
}

const settled =
  (outcome: PendingOutcome) =>
  (here: PendingSend): PendingSend =>
    here.outcome === null ? { ...here, outcome } : here;

/** The payment records of one account of the wallet this secret opens. */
export const sendRecordsFor = (secret: Secret, account: number): SendRecords => ({
  atThePress: async (payment) => sameAtThePress(await readSends(secret), payment),
  write: async (draft, before) => {
    const record = recordOf(draft, account);
    await recordsOf(secret).change([EVERY_SEND], ([rows = []]) => {
      sameAtThePress(sendsIn(rows), draft, before);
      const over = rows.filter((row) => isOver(row, Date.now()));
      return { put: [rowOf(record)], drop: over.map((row) => ({ kind: sends, stored: row.sub })), answer: undefined };
    });
  },
  settle: (key, outcome) => changeSend(secret, key, settled(outcome))
});

/** Hides a settled payment whose outcome the person has seen. */
export const understoodSend = (secret: Secret, key: string): Promise<void> =>
  changeSend(secret, key, (here) => (here.outcome === null ? here : { ...here, understood: true }));

/** Lets go of a record that cannot be read, once the person has looked for its payment elsewhere. */
export async function letGoOfUnread(secret: Secret, stored: UnreadSend['stored']): Promise<void> {
  const row = { kind: sends, stored };
  await recordsOf(secret).change([row], ([found = []]) => ({
    // Read again as it is now: one that opens after all is a payment, and stays.
    drop: sendsIn(found).unread.length > 0 ? [row] : [],
    answer: undefined
  }));
}

/** The rehearsal's records: the same refusals of a second payment, with nothing written to the store. */
export function throwawaySendRecords(): SendRecords {
  const held = new Map<string, PendingSend>();
  const look = (payment: Payment, before?: AtThePress): AtThePress =>
    sameAtThePress({ records: [...held.values()], unread: [] }, payment, before);
  return {
    atThePress: (payment) => Promise.resolve().then(() => look(payment)),
    write: async (draft, before) => {
      await Promise.resolve();
      look(draft, before);
      const record = recordOf(draft, 0);
      held.set(record.key, record);
    },
    settle: (key, outcome) => {
      const here = held.get(key);
      if (here !== undefined) held.set(key, settled(outcome)(here));
      return Promise.resolve();
    }
  };
}

/** How a record is resolved: the chain, and the time an outcome is recorded at. */
export interface ResolutionDoors extends ChainReader {
  readonly now: () => number;
}

export const liveResolutionDoors = (): ResolutionDoors => ({ ...liveChain, now: Date.now });

/**
 * The outcome one chain answer implies, or null to keep asking: silence and a status not known never settle a payment.
 *
 * @param record The payment's own deadline.
 * @param answer What the chain said, or null when it said nothing.
 * @param blockTime The time of a block read before the payment was asked about, or null when none was read.
 * @param now When the outcome is recorded.
 */
export function outcomeOfAnswer(
  record: Pick<PendingSend, 'ttlAt'>,
  answer: ChainAnswer | null,
  blockTime: number | null,
  now: number = Date.now()
): PendingOutcome | null {
  if (answer === null || (answer.found && !isKnownStatus(answer.status))) return null;
  if (answer.found) {
    /* Every part of a payment is the wallet's own: it pays its own fee. */
    if (ownPartOf(answer) === 'landed') return { name: 'sent', at: now };
    return {
      name: 'failed',
      at: now,
      reason:
        'The network refused this payment, so the money was not sent. The network fee may still have been used. ' +
        'Before you send it again, check that the address and amount are right.'
    };
  }
  /* An indexer can answer late about a block it holds, so its silence never says that a payment failed. */
  return blockTime !== null && canNoLongerLand(record.ttlAt, blockTime) ? { name: 'unconfirmed', at: now } : null;
}

/** One look at a payment on the chain: the block's time first, so one that lands in between is found, not missed. */
export async function lookedAt(
  record: Pick<PendingSend, 'ttlAt' | 'identifiers'>,
  doors: ResolutionDoors
): Promise<PendingOutcome | null> {
  const blockTime = await doors.newestBlockTime().catch(() => {
    /* A block not read only leaves the deadline unjudged: what is found still settles the payment. */
    return null;
  });
  return outcomeOfAnswer(record, await answerFor(record.identifiers, doors.status), blockTime, doors.now());
}

/**
 * Settles every record the chain has an answer for, and answers those it settled. An indexer that cannot be reached
 * settles nothing, and a record that cannot be settled now does not stop the next.
 *
 * @throws StorageError when the records cannot be read.
 */
export async function resolvePendingSends(
  secret: Secret,
  doors: ResolutionDoors = liveResolutionDoors()
): Promise<PendingSend[]> {
  const answered: PendingSend[] = [];
  const { records } = await readSends(secret);
  for (const record of records) {
    if (record.outcome !== null) continue;
    try {
      const outcome = await lookedAt(record, doors);
      if (outcome === null) continue;
      await changeSend(secret, record.key, settled(outcome));
      answered.push({ ...record, outcome });
    } catch (cause) {
      console.warn('The outcome of a payment could not be written down. The next look tries again.', cause);
    }
  }
  return answered;
}
