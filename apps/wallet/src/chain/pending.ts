/**
 * The wallet's record of a payment on its way: written before the payment is submitted, and settled by what the chain
 * says of it. It is kept in localStorage in the clear, and holds only what the chain shows for a public payment.
 */
import type { Secret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import { fingerprintOf } from 'midnight-identity/recovery/pieces';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';

import { answerFor, type ChainAnswer, type ChainReader, isKnownStatus, ownPartOf } from './seen-on-the-chain.js';
import { liveChain } from './the-live-chain.js';

export type PendingOutcome =
  | { readonly name: 'sent'; readonly at: number }
  | { readonly name: 'failed'; readonly at: number; readonly reason: string };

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
}

const KEY = 'midnight-identity:pending-sends';

interface StoredRecord extends PendingSend {
  readonly fingerprint: string;
}

const isRecord = (value: unknown): value is StoredRecord => {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<StoredRecord>;
  return (
    typeof r.fingerprint === 'string' &&
    typeof r.key === 'string' &&
    r.key.length > 0 &&
    Array.isArray(r.identifiers) &&
    r.identifiers.every((id) => typeof id === 'string') &&
    typeof r.account === 'number' &&
    (r.kind === 'shielded' || r.kind === 'unshielded') &&
    typeof r.recipientBech32 === 'string' &&
    typeof r.stars === 'string' &&
    /^\d+$/u.test(r.stars) &&
    typeof r.feeSpecks === 'string' &&
    typeof r.submittedAt === 'number' &&
    typeof r.ttlAt === 'number' &&
    (r.outcome === null ||
      (typeof r.outcome === 'object' &&
        r.outcome !== null &&
        ((r.outcome as PendingOutcome).name === 'sent' || (r.outcome as PendingOutcome).name === 'failed')))
  );
};

/** Every stored record, of every account. A damaged entry is skipped, so it never hides the healthy ones. */
function readAll(): StoredRecord[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isRecord);
  } catch {
    return [];
  }
}

function writeAll(records: readonly StoredRecord[]): void {
  localStorage.setItem(KEY, JSON.stringify(records));
}

const printOf = (secret: Secret): string => toBase64Url(fingerprintOf(secret));

/** This account's payments on their way, settled or not, newest first. */
export function loadPendingSends(secret: Secret): PendingSend[] {
  const print = printOf(secret);
  return readAll()
    .filter((r) => r.fingerprint === print)
    .sort((a, b) => b.submittedAt - a.submittedAt)
    .map(({ fingerprint: _fingerprint, ...record }) => record);
}

export const unresolvedPendingSends = (secret: Secret): PendingSend[] =>
  loadPendingSends(secret).filter((r) => r.outcome === null);

/** Whether this same payment, to the same person for the same amount, is on its way with no outcome yet. */
export const duplicateUnresolved = (secret: Secret, recipientBech32: string, stars: bigint): boolean =>
  unresolvedPendingSends(secret).some((r) => r.recipientBech32 === recipientBech32 && r.stars === String(stars));

export interface PendingDraft {
  readonly identifiers: readonly string[];
  readonly account: number;
  readonly kind: 'shielded' | 'unshielded';
  readonly recipientBech32: string;
  readonly stars: bigint;
  readonly feeSpecks: bigint;
  readonly ttlAt: number;
}

/**
 * Writes a payment down. Warning: called before the submit call, or a closed tab forgets a payment that may land.
 *
 * @throws When it cannot be written, so the payment is not submitted.
 */
export function writePendingSend(secret: Secret, draft: PendingDraft): PendingSend {
  const record: StoredRecord = {
    fingerprint: printOf(secret),
    key: draft.identifiers[0] ?? `no-identifier:${draft.recipientBech32}:${String(draft.stars)}`,
    identifiers: draft.identifiers,
    account: draft.account,
    kind: draft.kind,
    recipientBech32: draft.recipientBech32,
    stars: String(draft.stars),
    feeSpecks: String(draft.feeSpecks),
    submittedAt: Date.now(),
    ttlAt: draft.ttlAt,
    outcome: null
  };
  const rest = readAll().filter((r) => r.key !== record.key);
  writeAll([...rest, record]);
  const { fingerprint: _fingerprint, ...pending } = record;
  return pending;
}

/** Settles one record. It stays until the person has seen the answer. */
export function settlePendingSend(secret: Secret, key: string, outcome: PendingOutcome): void {
  const print = printOf(secret);
  writeAll(
    readAll().map((r) => (r.fingerprint === print && r.key === key && r.outcome === null ? { ...r, outcome } : r))
  );
}

/** Removes a record whose answer the person has seen. */
export function dismissPendingSend(secret: Secret, key: string): void {
  const print = printOf(secret);
  writeAll(readAll().filter((r) => !(r.fingerprint === print && r.key === key)));
}

/** The records of one account, as the send engine asks for them. */
export const pendingGuardFor = (
  secret: Secret,
  account: number
): {
  duplicateUnresolved: (recipientBech32: string, stars: bigint) => boolean;
  write: (draft: Omit<PendingDraft, 'account'>) => void;
  settle: (key: string, outcome: PendingOutcome) => void;
} => ({
  duplicateUnresolved: (recipientBech32, stars) => duplicateUnresolved(secret, recipientBech32, stars),
  write: (draft) => {
    writePendingSend(secret, { ...draft, account });
  },
  settle: (key, outcome) => {
    settlePendingSend(secret, key, outcome);
  }
});

/** What a run watching its own record is told: `wrote` gets the record read back out of storage, never the draft. */
export interface PendingObserver {
  readonly wrote: (stored: PendingSend) => void;
  readonly settled: (key: string, outcome: PendingOutcome) => void;
}

/** `pendingGuardFor`, told to an observer; it refuses when the record is not in storage after it was written. */
export const observedPendingGuard = (
  secret: Secret,
  account: number,
  observer: PendingObserver
): ReturnType<typeof pendingGuardFor> => {
  const guard = pendingGuardFor(secret, account);
  return {
    duplicateUnresolved: (recipientBech32, stars) => guard.duplicateUnresolved(recipientBech32, stars),
    write: (draftIn) => {
      /* The store decides the key, so the record is found by the key it returned. */
      const written = writePendingSend(secret, { ...draftIn, account });
      const stored = loadPendingSends(secret).find((r) => r.key === written.key);
      if (!stored) {
        throw new Error(
          'the record of this payment is not in storage after writing it, and a payment ' +
            'this wallet cannot remember must not be submitted'
        );
      }
      observer.wrote(stored);
    },
    settle: (key, outcome) => {
      guard.settle(key, outcome);
      observer.settled(key, outcome);
    }
  };
};

/** The rehearsal's records: the same refusal of a second payment, with nothing written to real storage. */
export const throwawayPendingGuard = (): ReturnType<typeof pendingGuardFor> => {
  const records = new Map<string, { recipientBech32: string; stars: string; outcome: PendingOutcome | null }>();
  return {
    duplicateUnresolved: (recipientBech32, stars) =>
      [...records.values()].some(
        (r) => r.recipientBech32 === recipientBech32 && r.stars === String(stars) && r.outcome === null
      ),
    write: (draft) => {
      records.set(draft.identifiers[0] ?? '', {
        recipientBech32: draft.recipientBech32,
        stars: String(draft.stars),
        outcome: null
      });
    },
    settle: (key, outcome) => {
      const record = records.get(key);
      if (record) record.outcome = outcome;
    }
  };
};

/** How a record is resolved: the chain, and the time an outcome is recorded at. */
export interface ResolutionDoors extends ChainReader {
  readonly now: () => number;
}

export const liveResolutionDoors = (): ResolutionDoors => ({ ...liveChain, now: Date.now });

/** Which parts of a payment the chain says failed, in words; it never guesses when the chain did not say. */
const partsSaid = (answer: Extract<ChainAnswer, { found: true }>): string => {
  const segments = answer.segments ?? [];
  const failed = segments.filter((segment) => !segment.success).map((segment) => segment.id);
  const succeeded = segments.filter((segment) => segment.success).map((segment) => segment.id);
  if (segments.length === 0) {
    return 'The chain did not say which part of it failed, so this wallet does not know which and does not guess.';
  }
  const first = failed.length === 0 ? 'no part of it failed' : `part ${failed.join(', ')} failed`;
  return `The chain says ${first}${succeeded.length === 0 ? '' : ` and part ${succeeded.join(', ')} succeeded`}.`;
};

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
        `the chain included the transaction and reports ${answer.status}: the payment did not go through as a ` +
        `success. ${partsSaid(answer)} The fee's DUST may have been spent. Check this payment on a block explorer ` +
        'before sending it again.'
    };
  }
  if (blockTime === null || !canNoLongerLand(record.ttlAt, blockTime)) return null;
  /* An indexer can answer late about a block it holds, so this never says that nothing moved. */
  return {
    name: 'failed',
    at: now,
    reason:
      "the transaction's own deadline has passed and it never appeared on the chain as far as this wallet could see, " +
      'so it can no longer be included and this payment is over. Whether it went through BEFORE the deadline and was ' +
      'simply never visible from here is NOT known: the only thing that said no was a silence. Check this payment on ' +
      'a block explorer before sending it again.'
  };
}

/** One look at a payment on the chain: the block's time first, so "not found" past its deadline is the chain's word. */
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

/** Settles every record the chain has an answer for. An indexer that cannot be reached settles nothing. */
export async function resolvePendingSends(
  secret: Secret,
  doors: ResolutionDoors = liveResolutionDoors()
): Promise<PendingSend[]> {
  const settled: PendingSend[] = [];
  for (const record of unresolvedPendingSends(secret)) {
    const outcome = await lookedAt(record, doors);
    if (outcome) {
      settlePendingSend(secret, record.key, outcome);
      settled.push({ ...record, outcome });
    }
  }
  return settled;
}
