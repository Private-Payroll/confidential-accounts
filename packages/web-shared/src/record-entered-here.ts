/**
 * The entries of what this device files: a record is believed only as the anchor holds its entry, so each is sent with
 * its filing, and kept on this page until the anchor holds it, to be entered again at this device's next anchor.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { RefusedBecause } from 'vaults-core/core/refused-because.js';
import type { RunToFile } from 'vaults-core/core/run-filing.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  ENTRIES_AT_ONCE,
  entryIdOf,
  type ManifestEntry,
  type ManifestEntryBody,
  recordKeyOf,
  runEntry,
  signManifestEntry,
  SUPERSEDED
} from 'vaults-core/midnight/record-manifest.js';
import type { HeadersPage, ProofsAsk, ProofsGiven, RecordName, TreeHeader } from 'vaults-core/midnight/record-tree.js';

import { inParts } from './company-view-batch.js';

/**
 * The company's manifest, as the service takes entries and says the newest version entered of a record. Nothing a device
 * believes: a version the service misstates is refused when the entry is entered.
 */
export interface ManifestService {
  newest(accountId: string, records: readonly RecordName[]): Promise<readonly number[]>;
  enter(accountId: string, entries: readonly ManifestEntry[]): Promise<void>;
}

/**
 * The manifest of whichever view of the company `held` holds now, read at each ask: what is entered through it moves
 * that view's baseline, and a view opened again after a send is followed.
 */
export const manifestFollowing = (held: { current(): { readonly manifest: ManifestService } }): ManifestService =>
  Object.freeze<ManifestService>({
    newest: (accountId, records) => held.current().manifest.newest(accountId, records),
    enter: (accountId, entries) => held.current().manifest.enter(accountId, entries)
  });

/**
 * The company's record tree, as the service serves it: a page of headers after a batch, one header kept, and one read's
 * proofs against one root in one request. Nothing it answers is believed until this device has checked it.
 */
export interface TreeService {
  headersAfter(accountId: string, seq: number, limit: number): Promise<HeadersPage>;
  /** `entries`: the entries its changes name, kept with it by this device, for a service that no longer holds them. */
  fileHeader(accountId: string, header: TreeHeader, entries?: readonly ManifestEntry[]): Promise<void>;
  /**
   * The same header filed again as a repair, sent without the check before a write and never ending the step's read. True
   * when the service kept it; false when it refused it or its answer is not known, and then nothing of it is taken as ours.
   */
  refileHeader?(accountId: string, header: TreeHeader, entries?: readonly ManifestEntry[]): Promise<boolean>;
  /** Null when the service keeps no header that makes the root asked. */
  proofs(accountId: string, ask: ProofsAsk): Promise<ProofsGiven | null>;
  /** Every entry newer than its record's leaf at `root`, as the service says; null when it keeps no header making that root. */
  pending(accountId: string, root: Hex): Promise<readonly unknown[] | null>;
}

/** A filing to enter: an entry, signed already where its record carries it, or a run, whose version is one above its entries so far. */
export type Filed = ManifestEntry | ManifestEntryBody | { readonly store: 'run'; readonly run: RunToFile };

/**
 * Thrown when a filing was kept by its store and its entry was not. `again` is
 * what puts it in the company's records, when that is not filing it again.
 */
export class FiledNotEntered extends Error {
  constructor(
    readonly why: string,
    options?: { cause?: unknown; again?: string }
  ) {
    super(
      `this was filed, and its entry in the company's records was not kept (${why}), so no other device believes it as ` +
        `the newest version yet. ${options?.again ?? 'Reload the page and do it again: its entry is made again on the way.'}`,
      options?.cause === undefined ? undefined : { cause: options.cause }
    );
    this.name = 'FiledNotEntered';
  }
}

/** Thrown before anything is sent by a seat that files nothing now: it is leaving, or who is leaving was not read. */
export class SeatFilesNothingNow extends RefusedBecause {
  readonly nothingWasSent = true as const;
  constructor(
    readonly why: string,
    readonly again: string,
    options?: ErrorOptions
  ) {
    super(`${why}.`, `Nothing was filed. ${again}`, options);
    this.name = 'SeatFilesNothingNow';
  }
}

/** The entries of what this seat files, bound to a company and the seat filing for it. */
export interface RecordsEntered {
  /** Enters what its store already holds and the company's records do not name: a repair, never how a filing is made. */
  enter(filed: readonly Filed[]): Promise<void>;
  /** The entries of what is about to be filed, signed, to be sent in the filing's own request (`filedWithItsEntries`). */
  signed(filed: readonly Filed[]): Promise<readonly ManifestEntry[]>;
  /** Keeps on this page the entries of a filing the service answered as filed, until the anchor holds them. */
  kept(entries: readonly ManifestEntry[]): void;
}

/** Files through `send` with the signed entries of what is `filed`, in the one request, and keeps them once it is answered. */
export const filedWithItsEntries = async <T>(
  entered: Pick<RecordsEntered, 'signed' | 'kept'>,
  filed: readonly Filed[],
  send: (entries: readonly ManifestEntry[]) => Promise<T>
): Promise<T> => {
  const entries = await entered.signed(filed);
  const answered = await send(entries);
  entered.kept(entries);
  return answered;
};

/* Per company, every entry this page signed, by its id, until the anchor holds it. */
const kept = new Map<string, Map<Hex, ManifestEntry>>();

/** Every entry this page signed for `accountId` and has not let go of, in the order it signed them. */
export const enteredOnThisPage = (accountId: string): readonly ManifestEntry[] => [
  ...(kept.get(accountId)?.values() ?? [])
];

/** A record's number, as one name: every entry of one version of one record shares it. */
export const numberOf = (e: ManifestEntryBody): string => `${recordKeyOf(e)}@${e.version}`;

/** The entry this page signed at each number for `accountId`, the last one where it signed more than one. */
export const enteredHereByNumber = (accountId: string): ReadonlyMap<string, ManifestEntry> =>
  new Map(enteredOnThisPage(accountId).map((e) => [numberOf(e), e]));

/** Lets go of every entry this page signed for `accountId` that `held` says the company's records now hold. */
export const letGoOfEntered = (accountId: string, held: (e: ManifestEntry) => boolean): void => {
  const mine = kept.get(accountId);
  if (mine === undefined) return;
  for (const [id, e] of mine) if (held(e)) mine.delete(id);
};

const isSigned = (f: Filed): f is ManifestEntry => 'filedBy' in f;

/** The entries of `filed`, each signed by this seat, a run's one above the newest entry the service names of it. */
const signedHere = async (
  manifest: ManifestService,
  accountId: string,
  signingSecret: Hex,
  filed: readonly Filed[]
): Promise<ManifestEntry[]> => {
  const runs = filed.flatMap((f) => ('run' in f ? [f.run.id] : []));
  const names = [...new Set(runs)].map((id) => ({ store: 'run' as const, kind: 'run', id }));
  const versions = await inParts(names, (part) => manifest.newest(accountId, part));
  const newest = new Map(names.map((r, i) => [r.id, versions[i]!] as const));
  return filed.map((f) => {
    if (!('run' in f)) return isSigned(f) ? f : signManifestEntry(accountId, f, signingSecret);
    const version = (newest.get(f.run.id) ?? 0) + 1;
    newest.set(f.run.id, version);
    return signManifestEntry(accountId, runEntry(accountId, f.run, version), signingSecret);
  });
};

/**
 * The entries of what one seat files for a company, over the manifest of its view. `stops` says why this seat files
 * nothing more, or null, or throws `SeatFilesNothingNow` where that is not known: what a leaving seat files is past its boundary.
 */
export const recordsEnteredFor = (
  manifest: ManifestService,
  accountId: string,
  signingSecret: Hex,
  stops?: () => Promise<string | null>
): RecordsEntered => {
  const refusedWhileLeaving = async (): Promise<void> => {
    const leaving = (await stops?.()) ?? null;
    if (leaving !== null) throw new SeatFilesNothingNow(leaving, 'A signer who stays files it under their own seat.');
  };
  const keep = (entries: readonly ManifestEntry[]): void => {
    const mine = kept.get(accountId) ?? kept.set(accountId, new Map()).get(accountId)!;
    for (const e of entries) mine.set(entryIdOf(e), e);
  };
  return {
    signed: async (filed) => {
      await refusedWhileLeaving();
      return signedHere(manifest, accountId, signingSecret, filed);
    },
    kept: keep,
    enter: async (filed) => {
      if (filed.length === 0) return;
      try {
        await refusedWhileLeaving();
        const signed = await signedHere(manifest, accountId, signingSecret, filed);
        /* Kept before it is sent: the store already has the filing, so an entry the service then drops is entered again. */
        keep(signed);
        for (let i = 0; i < signed.length; i += ENTRIES_AT_ONCE)
          await manifest.enter(accountId, signed.slice(i, i + ENTRIES_AT_ONCE));
      } catch (e) {
        if (e instanceof SeatFilesNothingNow) throw new FiledNotEntered(e.why, { cause: e, again: e.again });
        /* A later version of the record entered first: this one was superseded, and filing it again can never enter it. */
        throw new FiledNotEntered(
          messageOf(e),
          messageOf(e).includes(SUPERSEDED)
            ? {
                cause: e,
                again:
                  'It was superseded and will never be anchored: read the record again for the version that stands.'
              }
            : { cause: e }
        );
      }
    }
  };
};

/** The entries of what a seat files through a store's reach, signed with its secret. */
export const enteredThrough = (
  joined: {
    readonly manifest: ManifestService;
    readonly company: string;
    readonly stops?: () => Promise<string | null>;
  },
  signingSecret: Hex
): RecordsEntered => recordsEnteredFor(joined.manifest, joined.company, signingSecret, joined.stops);
