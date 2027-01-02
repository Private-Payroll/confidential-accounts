/**
 * A run whose raise changed it and whose new entry was lost, so the company's records do not name it as it is now. The
 * seat that raised it enters it again; every other seat is told whose it is to enter.
 */
import { type KeysHeld } from 'vaults-core/core/company-key.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { proposalFilingRefusal } from 'vaults-core/core/proposal-filing.js';
import { isLiveRound } from 'vaults-core/core/retry-cover.js';
import { runFilingRefusal } from 'vaults-core/core/run-filing.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { type ManifestEntryBody, proposalEntry, runEntry } from 'vaults-core/midnight/record-manifest.js';
import { heldStandingOf } from 'vaults-core/midnight/records-held.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';

import { mayEnterItsOwnHere, mayNoLongerFile, signerSaid } from './own-filing-unentered.js';
import { payrollRoundsHere, type RoundIdentity } from './payroll-rounds-here.js';
import type { RecordsEntered } from './record-entered-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import { RecordWithheld } from './sealed-store-refusals.js';
import {
  type DirectoryHere,
  type DirectoryRead,
  kindAsked,
  type Listed,
  listedHere,
  namedHere
} from './vault-page-doors.js';

/** What a seat's own device enters its run with: its filing key, the company's keys, its one filing call and the signers' names. */
export interface OwnRunsEntered {
  readonly own: Hex;
  readonly keys: KeysHeld;
  readonly entered: RecordsEntered;
  /** What the company calls the signer who files with a key, or null when no signer it believes does. */
  readonly called: (signingKey: string) => Promise<string | null>;
  readonly nowInSeconds?: () => bigint;
}

/**
 * The first served run whose present bytes no entry names, though the records do name the run; with the newest version
 * they name.
 */
const unnamedRunIn = (
  here: DirectoryHere,
  runs: readonly SealedRun[]
): { readonly run: SealedRun; readonly filer: Hex; readonly newest: number } | null => {
  const { company } = here.dir;
  const named = new Set(namedHere(here, 'run', 'run'));
  for (const run of runs) {
    if (!named.has(run.id) || runFilingRefusal(company, run) !== null) continue;
    const filer = run.filedBy!.publicKey.toLowerCase() as Hex;
    const read = { store: 'run' as const, kind: 'run', id: run.id, digest: runEntry(company, run, 1).digest };
    const s = heldStandingOf(here.records, read, filer);
    if (s.standing === 'not-entered') return { run, filer, newest: s.newest };
  }
  return null;
};

const isSignedBy = (company: string, p: SealedProposal, own: Hex): boolean =>
  p.filedBy?.publicKey.toLowerCase() === own.toLowerCase() && proposalFilingRefusal(company, p) === null;

/**
 * The entries that name `run` as its raise left it, or null where it may be older than the records' own. Runs carry no
 * version, so its youngest proposal dates it: that must be this seat's, and any other that raised it older and over.
 */
const entriesOfTheRaise = (
  here: DirectoryHere,
  run: SealedRun,
  newest: number,
  { proposals, named }: { readonly proposals: Listed<SealedProposal>; readonly named: ReadonlySet<string> },
  d: Pick<OwnRunsEntered, 'own' | 'keys' | 'nowInSeconds'>,
  identity: RoundIdentity
): readonly ManifestEntryBody[] | null => {
  const { company } = here.dir;
  /* One left out for the key it was sealed under may have raised this run, and does not say so here. */
  if (run.status !== 'proposed' || proposals.leftOut.size > 0) return null;
  const nowInSeconds = d.nowInSeconds?.() ?? BigInt(Math.floor(Date.now() / 1000));
  const rounds = payrollRoundsHere(proposals, company, d.keys, { identity, nowInSeconds }).filter(
    (r) => r.runId === run.id
  );
  const filed = new Map(proposals.map((p) => [p.id, p] as const));
  const writtenAt = (id: string): number => Date.parse(filed.get(id)!.createdAt);
  const listed = run.proposalIds ?? [];
  if (listed.length === 0 || listed.some((id) => !rounds.some((r) => r.id === id))) return null;
  const last = listed.reduce((a, b) => (writtenAt(b) > writtenAt(a) ? b : a));
  const raise = filed.get(last)!;
  if (!isSignedBy(company, raise, d.own)) return null;
  const after = rounds
    .filter((r) => !listed.includes(r.id) && (named.has(r.id) || isSignedBy(company, filed.get(r.id)!, d.own)))
    .some((r) => isLiveRound(r) || !(writtenAt(r.id) < writtenAt(last)));
  if (after) return null;
  const entry = runEntry(company, run, newest + 1);
  return named.has(last) ? [entry] : [entry, proposalEntry(company, raise)];
};

/**
 * Enters the run this seat raised whose entry was lost, one version above the newest the records name, so the read is
 * made again; false when there is none it may enter. A seat that is leaving enters nothing (`FiledNotEntered`).
 */
async function ownRunEntered(
  here: DirectoryHere,
  runs: readonly SealedRun[],
  d: OwnRunsEntered | undefined,
  reads: {
    readonly proposals: () => Promise<Listed<SealedProposal>>;
    readonly directory: DirectoryRead;
    readonly identity: RoundIdentity;
  }
): Promise<boolean> {
  const found = unnamedRunIn(here, runs);
  if (d === undefined || found === null) return false;
  const { run, filer, newest } = found;
  const read = runEntry(here.dir.company, run, newest + 1);
  if (!mayEnterItsOwnHere(here, d.own, filer, 'run', companyRecordKey('run', run.id), read)) return false;
  const [proposals, theirs] = await Promise.all([reads.proposals(), reads.directory(kindAsked('proposal'))]);
  const named = new Set(namedHere(theirs, 'proposal', 'proposal'));
  const entries = entriesOfTheRaise(here, run, newest, { proposals, named }, d, reads.identity);
  if (entries === null) return false;
  await d.entered.enter(entries);
  return true;
}

/** Why the runs are not read while one is served as bytes no entry names, naming who enters it; null for any other refusal. */
async function unenteredRunSaid(
  here: DirectoryHere,
  runs: readonly SealedRun[],
  d: Pick<OwnRunsEntered, 'own' | 'called'> | undefined
): Promise<{ readonly id: string; readonly why: string } | null> {
  const found = unnamedRunIn(here, runs);
  if (found === null) return null;
  const { run, filer, newest } = found;
  const what = `the payroll run for ${run.period} was given as the company's records do not name it`;
  const who = signerSaid(here, filer, await d?.called(filer), 'the signer who raised it');
  const gone = mayNoLongerFile(here, filer, 'run', companyRecordKey('run', run.id), newest + 1);
  /* Only that seat's own entry names it, so nobody is told to wait for one it can no longer make, or to file it again. */
  if (gone !== null)
    return {
      id: run.id,
      why:
        `${what}: ${who} raised it, its entry was never kept, and that seat may not file runs (${gone}), so ` +
        'nobody can enter it and no payroll run is raised, approved or paid until it is put right. Tell whoever runs ' +
        "the company's service"
    };
  if (d?.own.toLowerCase() === filer) {
    return {
      id: run.id,
      why:
        `${what}. Your own seat filed it, and this wallet cannot tell that it is the newest, so it is not entered ` +
        'again. Open the company again in a minute; if it happens again, the service is giving an older copy of the run'
    };
  }
  return {
    id: run.id,
    why:
      `${what}: ${who} raised it and its entry was never kept. It is entered the next time ${who} opens a payroll run ` +
      'in their own wallet to raise, approve or pay it, and nobody else can enter it'
  };
}

/** What the company's runs are listed from; without `ownRuns`, as on a page, nothing is entered on the way. */
export interface RunsRead {
  readonly runs: () => Promise<readonly SealedRun[]>;
  readonly directory: DirectoryRead;
  readonly proposals?: () => Promise<readonly SealedProposal[]>;
  readonly roundsOnChain?: CompanyRecordsHere['roundsOnChain'];
  readonly roundIdentity?: RoundIdentity;
  readonly ownRuns?: OwnRunsEntered;
}

/**
 * The company's runs as the service lists them, refused as withheld when one the records name is left out or is not as
 * named (`listedHere`); one this seat raised and may enter again is entered, and the list read once more.
 */
export async function runsListedEntering(
  records: RunsRead,
  proposals: (() => Promise<Listed<SealedProposal>>) | undefined
): Promise<Listed<SealedRun>> {
  const listed = async () => {
    const [runs, here] = await Promise.all([records.runs(), records.directory(kindAsked('run'))]);
    return { runs, here, list: () => listedHere(here, 'run', runs, 'payroll run') };
  };
  const { runs, here, list } = await listed();
  try {
    return list();
  } catch (e) {
    if (!(e instanceof RecordWithheld)) throw e;
    const { roundIdentity: identity, ownRuns, directory } = records;
    if (
      proposals !== undefined &&
      identity !== undefined &&
      (await ownRunEntered(here, runs, ownRuns, { proposals, directory, identity }))
    )
      return (await listed()).list();
    const said = await unenteredRunSaid(here, runs, ownRuns);
    throw said === null ? e : new RecordWithheld(`payroll run (${said.id})`, said.why);
  }
}
