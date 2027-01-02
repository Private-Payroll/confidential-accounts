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
 * A replay as it stood after its first `upTo` filings. It depends on no later filing, so another replay of the same
 * filings, judged the same way, can go on from it.
 */
export interface DirectoryReplayKept {
  readonly upTo: number;
  readonly dir: Directory;
  readonly refused: ReadonlyMap<number, DirectoryRefusalCode>;
}

/**
 * `dir` with a note of the filing key of an entry this device could not open. It is noted only while the device lacks
 * one of the company's keys; a device that holds them all notes nothing, so an entry it cannot open stays refused.
 */
const withUnopened = (dir: Directory, f: DirectoryFiling, code: DirectoryRefusalCode, judge: EntryJudge): Directory =>
  code === 'entry-not-opened' && f.change.kind === 'claim' && judge.by === 'a-member' && judge.lacksAKey?.(dir) === true
    ? { ...dir, unopened: [...(dir.unopened ?? []), f.change.entry.statement.signingKey.toLowerCase()] }
    : dir;

/**
 * `dir` after a change was applied. Once the device lacks no key, for instance because a change replaced a key nobody
 * held, the list of unopened entries is dropped.
 */
const withNoneToOpen = (dir: Directory, judge: EntryJudge): Directory => {
  if (dir.unopened === undefined || judge.by !== 'a-member' || judge.lacksAKey?.(dir) !== false) return dir;
  const { unopened: _opened, ...rest } = dir;
  return rest;
};

/**
 * Replays the directory and says which versions were not applied, and why. `goOn.from` is an earlier replay of the same
 * filings, judged the same way by the caller's word; `goOn.keepAt` asks for a copy at that version.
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
      const taken = applyFiling(dir, f, {
        label,
        account,
        chain: null,
        judge,
        ...(held !== undefined ? { anchored: held } : now === undefined ? {} : { now })
      });
      dir = withNoneToOpen(taken, judge);
    } catch (e) {
      if (!(e instanceof DirectoryRefused)) throw e;
      refused.set(f.version, e.code);
      dir = { ...withUnopened(dir, f, e.code, judge), version: f.version };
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
