/** Splits conversions that came from another device or a file into those this wallet kept and those it did not. */
import { type FoundRow, triesOf } from 'midnight-identity/store';

import { useDrawn } from './drawn.js';

/** The ids of every try that these records of conversions hold. */
export const triesIn = (rows: readonly FoundRow[]): readonly string[] =>
  rows.flatMap((row) => (row.whole ? triesOf(row.value) : []));

/**
 * Counts how many of the conversions that came are kept here and how many are not. The wallet keeps only one for each
 * token and direction.
 */
export function useConversionsThatCame(
  walletId: string,
  came: readonly unknown[]
): { readonly kept: number; readonly missed: number } {
  const here = new Set(triesIn(useDrawn(walletId, 'conversions') ?? []));
  const kept = came.filter((value) => triesOf(value).some((id) => here.has(id))).length;
  return { kept, missed: came.length - kept };
}
