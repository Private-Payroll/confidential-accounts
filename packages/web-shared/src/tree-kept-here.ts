/** What this device keeps of a company's record tree, the kinds its stores hold, and a store kept in this page's memory. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  type CheckedHead,
  leafHashOf,
  type TreeHeader,
  type TreeLeaf,
  ZERO
} from 'vaults-core/midnight/record-tree.js';

/** The heads this device checked of a company's record tree, kept on the device so the service cannot serve them back older. */
export interface CheckedHeads {
  readonly latest: CheckedHead;
  /** The last head this device checked forward from the company's first batch; null until it has. */
  readonly fromZero: CheckedHead | null;
  /** Every head this device checked on the chain's line, in seq order from `base`: none a recovery gave up. */
  readonly heads: readonly Hex[];
  /** The seq of the first of `heads`: 0 from the company's first batch; the head this device started from otherwise. */
  readonly base?: number;
  /** Where this device started checking, when not from the company's first batch (`StartedFrom`). */
  readonly from?: StartedFrom;
  /** The last heads this device checked, each whole, oldest first and at most `RECENT_KEPT`, for a recovery to resume from. */
  readonly recent?: readonly CheckedHead[];
  /**
   * The runs of heads before `base` this device found, so a later read need not read those headers again while each run's
   * tied head is still one the account's history shows or this device started from.
   */
  readonly before?: readonly HeadsBeforeStart[];
  /** In a write only, never kept or read back: the latest a recovery moved this device back from (`keptAfter`). */
  readonly gaveUp?: CheckedHead;
}

/** Heads of batches before a device's start, from `from` on, followed through the headers to the head `tied`. */
export interface HeadsBeforeStart {
  readonly from: number;
  readonly heads: readonly Hex[];
  readonly tied: { readonly seq: number; readonly head: Hex };
}

/** How many runs of heads before its start a device keeps for one company: the newest, past that. */
export const BEFORE_KEPT = 256;

/** How many of the heads it checked last a device keeps whole, for a recovery resuming from one of them. */
export const RECENT_KEPT = 64;

/**
 * Where a device new to a company started checking, when not from the first batch: the newest head an approved run
 * vouched for (`vouched`), or the header before the latest for a company one key holds (`latest`).
 */
export interface StartedFrom {
  readonly by: 'vouched' | 'latest';
  readonly seq: number;
  readonly head: Hex;
  readonly run?: string;
  readonly at?: number;
}

/** Where a device keeps what it checked, one company at a time. */
export interface CheckedHeadsStore {
  read(company: string): Promise<CheckedHeads | null>;
  write(company: string, heads: CheckedHeads): Promise<void>;
}

/** A header kept on this device, with what any device needs to check it: its changes' entries and its older leaves. */
export interface KeptHeader {
  readonly header: TreeHeader;
  readonly entries: readonly ManifestEntry[];
  readonly leaves: readonly TreeLeaf[];
}

/** Where a device keeps headers, one company at a time. */
export interface HeadersKeptStore {
  /** Keeps a header this device signed, with what checking it needs, before it is filed or sent. @throws `nothingWasSent` when it cannot be kept */
  signed(company: string, kept: KeptHeader): Promise<void>;
  /** Keeps the last header this device checked, in place of the one before it; one that cannot be kept refuses nothing. */
  checked(company: string, kept: KeptHeader): Promise<void>;
  /** Every header this device kept for the company at `seq`: those it signed, and the last it checked. */
  at(company: string, seq: number): Promise<readonly KeptHeader[]>;
}

/**
 * The recovery window this wallet read as of the records it checked last (`head`, `seq`), null when none is in force, or
 * why it did not open here (`unread`); a recovery, asking the service nothing, holds the one kept for its batch.
 */
export interface KeptRecoveryWindow {
  readonly head: Hex;
  readonly seq: number;
  readonly seconds: number | null;
  readonly unread?: string;
}

/** Where a device keeps the recovery window it read, one company at a time. */
export interface RecoveryWindowsKeptStore {
  read(company: string): Promise<KeptRecoveryWindow | null>;
  write(company: string, kept: KeptRecoveryWindow): Promise<void>;
}

/**
 * What each vault note no readable record named was last looked for in, so it is not looked for again in the same
 * records; only spares work, since a note is named the moment a record names it.
 */
export interface UnnamedNotesKeptStore {
  /** What each of `notes` was last looked for in, or null for a note not kept. */
  lookedIn(company: string, notes: readonly string[]): Promise<readonly (string | null)[]>;
  keep(company: string, notes: readonly string[], lookedIn: string): Promise<void>;
}

/** What a write is weighed against: the store as it stands, without its heads. */
export type KeptNow = Pick<CheckedHeads, 'latest' | 'fromZero' | 'base' | 'from' | 'before'>;
/** Where a store's heads start: the seq of its first head and the start it names. */
const startOf = (h: Pick<CheckedHeads, 'base' | 'from'>): string => JSON.stringify([h.base ?? 0, h.from ?? null]);
/** The runs `was` kept for batches `now` has no run starting at, followed by every run `now` names; at most the newest `BEFORE_KEPT`. */
const runsMerged = (was: KeptNow['before'], now: KeptNow['before']): readonly HeadsBeforeStart[] | undefined => {
  const all = [...(was ?? []).filter((r) => !(now ?? []).some((n) => n.from === r.from)), ...(now ?? [])];
  return all.length === 0 ? undefined : all.slice(-BEFORE_KEPT);
};
/** `h` holding `before` as its heads before the start, or none. */
export const withRuns = <T extends { readonly before?: unknown }>(
  h: T,
  before: KeptNow['before']
): Omit<T, 'before'> & Pick<CheckedHeads, 'before'> => {
  const { before: _left, ...rest } = h;
  return before === undefined ? rest : { ...rest, before };
};

/**
 * What a write of checked heads leaves kept: never a later start over a check from the first batch, and for one start
 * never an older latest head than the one kept, unless a recovery moved the write back from it (`gaveUp`).
 */
export const keptOver = (
  was: KeptNow | null,
  given: CheckedHeads
): 'nothing' | { readonly runs: readonly HeadsBeforeStart[] | undefined } | { readonly whole: CheckedHeads } => {
  const { gaveUp, ...h } = given;
  if (was === null) return { whole: h };
  const fromTheFirst = (x: Pick<CheckedHeads, 'base' | 'from'>) => x.from === undefined && (x.base ?? 0) === 0;
  if (fromTheFirst(was) && was.fromZero !== null && !fromTheFirst(h)) return 'nothing';
  if (startOf(was) !== startOf(h)) return { whole: h };
  const runs = runsMerged(was.before, h.before);
  const movedBack = gaveUp !== undefined && gaveUp.head === was.latest.head;
  /* A write whose heads lack the kept latest came from a read that never checked it. */
  const checkedIt = h.heads.includes(was.latest.head);
  return !movedBack && (was.latest.seq > h.latest.seq || !checkedIt) ? { runs } : { whole: withRuns(h, runs) };
};
/** What a device keeps when it has no database of its own: this page, until it is closed. */
export const treeKeptInMemory = (): TreeKept => {
  const heads = new Map<string, CheckedHeads>();
  const signed = new Map<string, KeptHeader[]>();
  const last = new Map<string, KeptHeader>();
  const windows = new Map<string, KeptRecoveryWindow>();
  const unnamed = new Map<string, string>();
  return {
    unnamed: {
      lookedIn: async (company, notes) => notes.map((note) => unnamed.get(`${company}|${note}`) ?? null),
      keep: async (company, notes, lookedIn) => {
        for (const note of notes) unnamed.set(`${company}|${note}`, lookedIn);
      }
    },
    windows: {
      read: async (company) => windows.get(company) ?? null,
      write: async (company, k) => {
        windows.set(company, k);
      }
    },
    checked: {
      read: async (company) => heads.get(company) ?? null,
      write: async (company, h) => {
        const was = heads.get(company) ?? null;
        const kept = keptOver(was, h);
        if (kept !== 'nothing') heads.set(company, 'whole' in kept ? kept.whole : withRuns(was!, kept.runs));
      }
    },
    headers: {
      signed: async (company, k) => {
        signed.set(company, [...(signed.get(company) ?? []), k]);
      },
      checked: async (company, k) => {
        last.set(company, k);
      },
      at: async (company, seq) =>
        [...(signed.get(company) ?? []), ...(last.has(company) ? [last.get(company)!] : [])].filter(
          (k) => k.header.seq === seq
        )
    }
  };
};

/** What a device keeps checked heads in when it has no database of its own: this page, until it is closed. */
export const checkedHeadsInMemory = (): CheckedHeadsStore => treeKeptInMemory().checked;

/** Everything a device keeps of a company's record tree. */
export interface TreeKept {
  readonly checked: CheckedHeadsStore;
  readonly headers: HeadersKeptStore;
  readonly windows: RecoveryWindowsKeptStore;
  readonly unnamed: UnnamedNotesKeptStore;
}

/** What a header needs kept with it: its changes' entries and every older leaf on its records' chains that was given. */
export const keptWith = (
  header: TreeHeader,
  entries: (id: Hex) => ManifestEntry | undefined,
  older: (hash: Hex) => TreeLeaf | undefined
): KeptHeader => {
  const named = header.changes.map((c) => entries(c.leaf.entryId)).filter((e): e is ManifestEntry => e !== undefined);
  const leaves = new Map<Hex, TreeLeaf>();
  for (const c of header.changes) {
    for (let p = c.prior; p !== null && p.prior !== ZERO;) {
      const o = older(p.prior);
      if (o === undefined || leaves.has(p.prior) || leafHashOf(o) !== p.prior) break;
      leaves.set(p.prior, o);
      p = o;
    }
  }
  return { header, entries: named, leaves: [...leaves.values()] };
};
