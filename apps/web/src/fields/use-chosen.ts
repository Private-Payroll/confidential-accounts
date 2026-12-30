import { useState } from 'react';

import { READ, type Read } from '../adapters/reads.js';

/** Where a choice from a list stands. Only `chosen` may be acted on. */
export const CHOICE = {
  none: 'none',
  chosen: 'chosen',
  /** The list is being read. */
  reading: 'reading',
  /** The list could not be read, so whether the choice still stands is not known. */
  unread: 'unread',
  /** The list was read and no longer holds the choice. */
  gone: 'gone',
  /** The list holds the choice with other facts than the person saw. */
  changed: 'changed'
} as const;
export type ChoiceStands = (typeof CHOICE)[keyof typeof CHOICE];

/** The rows a person chooses from as last read, or null while they are read. */
export type Offered<Row> = Read<readonly Row[]> | null;

export interface Choice<Row> {
  readonly stands: ChoiceStands;
  /** The row chosen, as the person saw it; null for none. */
  readonly seen: Row | null;
  /** What a control shows as chosen: empty once the choice is gone or changed, so that choosing the same row again is heard. */
  readonly value: string;
  readonly choose: (id: string) => void;
}

/**
 * A person's choice from a list that is read again under them: never another row than the one they saw. A list of one is
 * the choice when first drawn, and from then on is a choice as any other.
 * @param offered the rows as last read
 * @param idOf what names a row
 * @param first the row the form was opened for, if any
 * @param sameTo whether two rows of one name say the same to the person; they do when left out
 */
export function useChosen<Row>(
  offered: Offered<Row>,
  idOf: (row: Row) => string,
  { first, sameTo = () => true }: { readonly first?: string; readonly sameTo?: (a: Row, b: Row) => boolean } = {}
): Choice<Row> {
  /* Undefined until the list is first drawn with a row in it. */
  const [kept, setKept] = useState<Row | null | undefined>(undefined);
  const rows = offered?.of === READ.read ? offered.value : null;
  const find = (id: string): Row | null => rows?.find((r) => idOf(r) === id) ?? null;
  let seen = kept;
  if (seen === undefined && rows !== null && rows.length > 0) {
    seen = first !== undefined ? find(first) : rows.length === 1 ? rows[0]! : null;
    setKept(seen);
  }
  const standsNow = (): ChoiceStands => {
    if (offered === null) return CHOICE.reading;
    if (rows === null) return CHOICE.unread;
    if (seen === null || seen === undefined) return CHOICE.none;
    const now = find(idOf(seen));
    return now === null ? CHOICE.gone : sameTo(seen, now) ? CHOICE.chosen : CHOICE.changed;
  };
  const stands = standsNow();
  return {
    stands,
    seen: seen ?? null,
    value: seen == null || stands === CHOICE.gone || stands === CHOICE.changed ? '' : idOf(seen),
    choose: (id) => {
      const row = find(id);
      if (row !== null) setKept(row);
    }
  };
}
