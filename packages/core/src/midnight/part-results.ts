/** The result of each part of a transaction that a block applied only in part, as the indexer serves them. */

/** What the indexer serves of one part of a transaction that a block applied only in part. */
export interface PartResult {
  readonly id: number;
  readonly success: boolean;
}

/** Whether a part of such a transaction applied, undefined where no result is served for it: part 0 always did. */
export const partApplied = (results: readonly PartResult[], id: number): boolean | undefined =>
  id === 0 ? true : results.find((part) => part.id === id)?.success;

/**
 * Each part result the indexer serves, leaving out any without a whole-number id and a true or false success; null
 * where it serves no list.
 */
export const partResultsIn = (segments: unknown): PartResult[] | null =>
  Array.isArray(segments)
    ? segments
        .filter(
          (g: { id?: unknown; success?: unknown } | null): g is PartResult =>
            Number.isInteger(g?.id) && typeof g?.success === 'boolean'
        )
        .map(({ id, success }) => ({ id, success }))
    : null;
