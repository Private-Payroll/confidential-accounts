/** A company's seat directory replayed from every filing the service served, as a device or the service believes it. */
import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';

import { applyFiling } from './directory-filing-applied.js';
import {
  type AccountHeld,
  type Directory,
  type DirectoryFiling,
  type DirectoryRefusalCode,
  DirectoryRefused,
  emptyDirectory,
  type EntryJudge
} from './seat-directory.js';

/** The directory as replayed, every version not applied with why, and the replay at the version asked to be kept. */
export interface DirectoryReplayed {
  readonly dir: Directory;
  readonly refused: ReadonlyMap<number, DirectoryRefusalCode>;
  /** The replay as it stood after the version `goOn.keepAt` names, when it was asked for and the replay reached it. */
  readonly kept?: DirectoryReplayKept;
}

/**
 * A replay as it stood after its first `upTo` filings. It depends on nothing after them, so a replay of the same filings
 * judged the same way goes on from it.
 */
export interface DirectoryReplayKept {
  readonly upTo: number;
  readonly dir: Directory;
  readonly refused: ReadonlyMap<number, DirectoryRefusalCode>;
}

/**
 * The directory replayed with every version not applied and why. `goOn.from` is a replay kept after the first filings of
 * these same filings judged the same way, which the caller vouches for; `goOn.keepAt` asks for the replay at that version.
 */
export const directoryReplayed = (
  company: string,
  filings: readonly DirectoryFiling[],
  label: CompanyLabel,
  account: AccountAddress,
  judge: EntryJudge,
  now?: AccountHeld,
  asAnchored?: (version: number) => AccountHeld | null | undefined,
  goOn: { readonly from?: DirectoryReplayKept; readonly keepAt?: number } = {}
): DirectoryReplayed => {
  const from = goOn.from !== undefined && goOn.from.upTo <= filings.length ? goOn.from : undefined;
  let dir = from?.dir ?? emptyDirectory(company);
  const refused = new Map<number, DirectoryRefusalCode>(from?.refused ?? []);
  const upTo = from?.upTo ?? 0;
  let kept: DirectoryReplayKept | undefined;
  const keepHere = (at: number) => {
    if (goOn.keepAt === at) kept = { upTo: at, dir, refused: new Map(refused) };
  };
  keepHere(upTo);
  filings.forEach((f, i) => {
    if (f?.version !== i + 1) throw new DirectoryRefused('not-the-next-version');
    if (i < upTo) return;
    try {
      const held = asAnchored?.(f.version);
      if (held === null) throw new DirectoryRefused('below-quorum');
      dir = applyFiling(dir, f, {
        label,
        account,
        chain: null,
        judge,
        ...(held !== undefined ? { anchored: held } : now === undefined ? {} : { now })
      });
    } catch (e) {
      if (!(e instanceof DirectoryRefused)) throw e;
      refused.set(f.version, e.code);
      dir = { ...dir, version: f.version };
    }
    keepHere(f.version);
  });
  return { dir, refused, ...(kept === undefined ? {} : { kept }) };
};

/**
 * The directory a device or the service believes from every filing served, versions 1, 2, 3 without a gap. A version
 * the records anchor is judged against who held the account at its anchor (`asAnchored`), a later one against `now`.
 */
export const believedDirectory = (
  company: string,
  filings: readonly DirectoryFiling[],
  label: CompanyLabel,
  account: AccountAddress,
  judge: EntryJudge,
  now?: AccountHeld,
  asAnchored?: (version: number) => AccountHeld | null | undefined
): Directory => directoryReplayed(company, filings, label, account, judge, now, asAnchored).dir;
