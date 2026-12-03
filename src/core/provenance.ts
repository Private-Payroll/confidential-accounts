/** Which ledger wrote a record, read only from the marker written at the time, and what a list may say about it. */

/** The ledger a record was written against: the two words this product writes, and no third. */
export const WIRING_NAMES = ['simulated', 'chain'] as const;
export type WiringName = (typeof WIRING_NAMES)[number];

/** What can be said about one record: a missing or strange marker is `unknown`, never read as either ledger. */
export type Provenance = 'chain' | 'simulated' | 'unknown';

/** Anything persisted that carries the marker. Optional, because older records have none. */
export interface Marked {
  readonly wiring?: WiringName | null;
}

/** One record, with the word the list is allowed to say about it. */
export type WithProvenance<T> = T & { readonly provenance: Provenance };

/** Only the two words this product writes are believed; anything else is `unknown`. */
export const provenanceOf = (rec: Marked): Provenance =>
  rec.wiring === 'chain' ? 'chain' : rec.wiring === 'simulated' ? 'simulated' : 'unknown';

/** How many records of each kind a list holds. Every key present, so a zero is visible. */
export interface ProvenanceCounts {
  readonly chain: number;
  readonly simulated: number;
  readonly unknown: number;
}

export const countProvenance = (rows: readonly Marked[]): ProvenanceCounts => {
  const counts = { chain: 0, simulated: 0, unknown: 0 };
  for (const row of rows) counts[provenanceOf(row)] += 1;
  return counts;
};

/** A list is mixed when it holds something a chain wrote beside something no chain vouches for. */
export const isMixed = (counts: ProvenanceCounts): boolean => counts.chain > 0 && counts.simulated + counts.unknown > 0;

export type ListRefusal = 'records-from-more-than-one-ledger';

export type ListVerdict<T> =
  | { readonly listed: true; readonly rows: readonly WithProvenance<T>[]; readonly counts: ProvenanceCounts }
  | {
      readonly listed: false;
      readonly refusal: ListRefusal;
      readonly counts: ProvenanceCounts;
      readonly message: string;
    };

/**
 * Every record of a list with its word, unless the list is mixed: then none is shown and the reason is said.
 * The running ledger only names which way round the mixture is; the verdict is the records' own.
 */
export function decideList<T extends Marked>(running: WiringName, rows: readonly T[]): ListVerdict<T> {
  const counts = countProvenance(rows);
  if (isMixed(counts)) {
    return {
      listed: false,
      refusal: 'records-from-more-than-one-ledger',
      counts,
      message: refusalMessage(running, counts)
    };
  }
  return {
    listed: true,
    counts,
    rows: rows.map((row) => ({ ...row, provenance: provenanceOf(row) }))
  };
}

/** The sentence a company reads for a mixed list, naming the state that would resolve it. */
export function refusalMessage(running: WiringName, counts: ProvenanceCounts): string {
  const unvouched = counts.simulated + counts.unknown;
  const detail =
    counts.unknown > 0
      ? `${unvouched} were not, and ${counts.unknown} of those carry no record of which ledger wrote them`
      : `${unvouched} were written while this product was rehearsing against no chain`;
  return (
    'these records were not all written against the same ledger, so they are not shown ' +
    `together: ${counts.chain} were written on a chain and ${detail}. ` +
    'A record that never reached a chain is indistinguishable from one that did once they ' +
    'are in the same list, and this product will not show a list it cannot tell apart. ' +
    'Seeing them again means keeping the records that never reached a chain separate from ' +
    `the ones that did. ${running === 'chain' ? 'This company is running against a chain.' : 'This company is not running against a chain.'}`
  );
}

/**
 * Whether a ledger may run over what has written this store, asked once at start, not met by one company at a time:
 * a chain selection stops at any record that named no ledger, and any selection at two ledgers' records.
 */
export function refuseSelectionOverHistory(running: WiringName, seen: readonly Provenance[]): string | null {
  if (running === 'chain' && seen.includes('unknown')) {
    return (
      'records that do not say which ledger wrote them have been written to this store, and this product ' +
      'has been pointed at a chain. Nothing can establish after the fact whether such a record ' +
      'was settled or rehearsed, and nothing here will invent it. ' +
      'Running against a chain means running against records that each say which ledger ' +
      'produced them.'
    );
  }
  const ledgers = seen.filter((w) => w !== 'unknown');
  if (ledgers.length < 2) return null;
  return (
    'this store has been written by more than one ledger - ' +
    ledgers.join(' and then ') +
    '. Records written under different ledgers cannot be shown in one list, because a ' +
    'record that never reached a chain and one that did are indistinguishable once they ' +
    'are side by side. Running means running against records one ledger wrote.'
  );
}
