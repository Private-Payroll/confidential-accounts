/** The conversions that came from another device or from a file, told apart by whether this wallet kept them. */
import { type FoundRow, triesOf } from 'midnight-identity/store';

import { useDrawn } from './drawn.js';

/** The ids of every try that these records of conversions hold. */
export const triesIn = (rows: readonly FoundRow[]): readonly string[] =>
  rows.flatMap((row) => (row.whole ? triesOf(row.value) : []));

/** How many of those that came are kept here, and how many are not: there is room for one of each token and way. */
export function useConversionsThatCame(
  walletId: string,
  came: readonly unknown[]
): { readonly kept: number; readonly missed: number } {
  const here = new Set(triesIn(useDrawn(walletId, 'conversions') ?? []));
  const kept = came.filter((value) => triesOf(value).some((id) => here.has(id))).length;
  return { kept, missed: came.length - kept };
}
