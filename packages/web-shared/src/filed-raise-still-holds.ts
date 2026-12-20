/* Whether a proposal written down and not yet on the chain may still reach it, by the chain's own time, and only while
 * the seat that filed it still sits, so a removed seat cannot keep refiling to hold a person or an address. */
import type { CompanyRecordsHere } from './run-rebuilt-here.js';

type DirectoryRead = Awaited<ReturnType<CompanyRecordsHere['directory']>>;

/** The signing keys of the seats the directory names, not retired, whose seat the chain holds now. */
export const sittingSigningKeysIn = (here: DirectoryRead, onTheChain: ReadonlySet<string>): ReadonlySet<string> =>
  new Set(
    here.dir.seats
      .filter((x) => x.retired === null && onTheChain.has(String(x.seat).toLowerCase()))
      .map((x) => String(x.signingKey).toLowerCase())
  );

/**
 * The records of `filed` whose raise still holds by the chain's time, as `holdsAt` judges it; a record that does not
 * say when it was written holds nothing.
 * @returns 'time-not-read' when that time cannot be read while a dated record waits, so the caller refuses.
 */
export const raisesStillHolding = async <T extends { readonly raiseBy?: string }>(
  filed: readonly T[],
  chainTime: (() => Promise<number>) | undefined,
  holdsAt: (raiseBy: string, atMs: number) => boolean
): Promise<readonly T[] | 'time-not-read'> => {
  const dated = filed.filter((x) => x.raiseBy !== undefined);
  if (dated.length === 0) return [];
  const at =
    chainTime === undefined
      ? undefined
      : await chainTime().catch(() => {
          /* A chain time not read is refused by the caller with words to try again, never let through. */
          return undefined;
        });
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) return 'time-not-read';
  return dated.filter((x) => holdsAt(x.raiseBy!, at));
};
