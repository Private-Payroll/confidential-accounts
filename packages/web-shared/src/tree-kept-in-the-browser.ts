/** The record tree this device keeps of a company, in the wallet's store, never the service's. */
import { sha256 } from '@noble/hashes/sha2.js';
import { type CacheOfOne, isFields, type RecordsOfOne, StorageError } from 'midnight-identity/store';
import { type Hex, HEX64 as HEAD_HEX, toHex, utf8 } from 'vaults-core/core/crypto.js';
import { isManifestEntry } from 'vaults-core/core/filings-checked.js';
import type { ManifestEntry } from 'vaults-core/midnight/record-manifest.js';
import { type CheckedHead, isTreeLeaf, treeHeaderReadable } from 'vaults-core/midnight/record-tree.js';

import { refusedBeforeSending } from './hand-over.js';
import {
  InFlightKeysNotOpen,
  type InFlightOpener,
  openInFlight,
  sealInFlight,
  slotFor
} from './in-flight-on-this-device.js';
import { PAYROLL_CACHES, PayrollKinds } from './kinds-in-the-wallets-store.js';
import {
  BEFORE_KEPT,
  type CheckedHeads,
  type CheckedHeadsStore,
  type HeadersKeptStore,
  type HeadsBeforeStart,
  type KeptHeader,
  type KeptNow,
  keptOver,
  type KeptRecoveryWindow,
  RECENT_KEPT,
  type RecoveryWindowsKeptStore,
  type StartedFrom,
  type TreeKept,
  type UnnamedNotesKeptStore,
  withRuns
} from './tree-kept-here.js';

const isInteger = (n: unknown): n is number => Number.isSafeInteger(n);
const isHead = (h: unknown): h is Hex => typeof h === 'string' && HEAD_HEX.test(h);

const isStartedFrom = (x: unknown): x is StartedFrom =>
  isFields(x) &&
  (x.by === 'vouched' || x.by === 'latest') &&
  isInteger(x.seq) &&
  x.seq >= 0 &&
  isHead(x.head) &&
  (x.run === undefined || isHead(x.run)) &&
  (x.at === undefined || Number.isFinite(x.at));

/** A kept window as read back: believed in its shape only, else read as nothing kept. */
const keptWindowOf = (x: unknown): KeptRecoveryWindow | null => {
  if (!isFields(x) || !isHead(x.head) || !isInteger(x.seq)) return null;
  if (x.unread !== undefined)
    return typeof x.unread === 'string' ? { head: x.head, seq: x.seq, seconds: null, unread: x.unread } : null;
  return x.seconds === null || (isInteger(x.seconds) && x.seconds > 0)
    ? { head: x.head, seq: x.seq, seconds: x.seconds }
    : null;
};

/** A run of heads before a device's start, whole: a first batch, at least one head, and the head it is tied to at or after its last. */
const isHeadsBeforeStart = (x: unknown): x is HeadsBeforeStart =>
  isFields(x) &&
  isInteger(x.from) &&
  x.from >= 0 &&
  Array.isArray(x.heads) &&
  x.heads.length > 0 &&
  x.heads.every(isHead) &&
  isFields(x.tied) &&
  isInteger(x.tied.seq) &&
  isHead(x.tied.head) &&
  x.tied.seq >= x.from + x.heads.length - 1;

const isCheckedHead = (x: unknown): x is CheckedHead =>
  isFields(x) &&
  isInteger(x.seq) &&
  x.seq >= -1 &&
  isHead(x.head) &&
  isHead(x.root) &&
  isInteger(x.dirVersion) &&
  x.dirVersion >= 0;

/** A header kept, as read back: believed in its shape only, and checked like any header given. */
const keptHeaderOf = (company: string, x: unknown): KeptHeader | null =>
  isFields(x) &&
  treeHeaderReadable(x.header) &&
  Array.isArray(x.entries) &&
  Array.isArray(x.leaves) &&
  x.entries.every((e): e is ManifestEntry => isManifestEntry(company, e)) &&
  x.leaves.every(isTreeLeaf)
    ? { header: x.header, entries: x.entries, leaves: x.leaves }
    : null;

const { heads: HEADS, latest: LATEST, windows: WINDOWS, unnamed: UNNAMED } = PAYROLL_CACHES;
const { headers: kind } = PayrollKinds;

/** The name a cached row is kept under: a digest, so the company is not named in the clear. */
const named = (company: string, ...rest: readonly string[]): string =>
  toHex(sha256(utf8(JSON.stringify([company, ...rest]))));

/** Heads are kept a chunk to a row, so a row's size is bounded and only the chunks holding new heads are written again. */
const CHUNK = 1024;
const chunkKey = (company: string, i: number): string => named(company, String(i));

/** The latest row as read back, without its heads; null when it is not one. */
const latestRowOf = (l: unknown): (Omit<CheckedHeads, 'heads'> & { readonly count: number }) | null => {
  if (
    !isFields(l) ||
    !isCheckedHead(l.latest) ||
    !(l.fromZero === null || isCheckedHead(l.fromZero)) ||
    !isInteger(l.count) ||
    !(l.base === undefined || (isInteger(l.base) && l.base >= 0)) ||
    !(l.from === undefined || isStartedFrom(l.from))
  )
    return null;
  /* Heads kept whole, or before the start, that are not each what they should be are dropped: the read finds them again. */
  const recent =
    Array.isArray(l.recent) && l.recent.length <= RECENT_KEPT && l.recent.every(isCheckedHead) ? l.recent : undefined;
  const before =
    Array.isArray(l.before) && l.before.length <= BEFORE_KEPT && l.before.every(isHeadsBeforeStart)
      ? l.before
      : undefined;
  return {
    count: l.count,
    latest: l.latest,
    fromZero: l.fromZero,
    ...(l.base === undefined ? {} : { base: l.base }),
    ...(l.from === undefined ? {} : { from: l.from }),
    ...(recent === undefined ? {} : { recent }),
    ...(before === undefined ? {} : { before })
  };
};

/** What a write is weighed against, from the latest row as it stands. */
const keptNowIn = (row: Readonly<Record<string, unknown>> | null): KeptNow | null =>
  row === null || !isCheckedHead(row.latest)
    ? null
    : {
        latest: row.latest,
        fromZero: isCheckedHead(row.fromZero) ? row.fromZero : null,
        ...(isInteger(row.base) ? { base: row.base } : {}),
        ...(isStartedFrom(row.from) ? { from: row.from } : {}),
        ...(Array.isArray(row.before) && row.before.every(isHeadsBeforeStart) ? { before: row.before } : {})
      };

const checkedHeadsIn = (cache: CacheOfOne): CheckedHeadsStore => ({
  read: async (company) =>
    (await cache.step<CheckedHeads | null>([HEADS, LATEST], 'readonly', ({ rows, read, done }) => {
      read(rows(LATEST).get(named(company)), (found) => {
        const row = latestRowOf(found);
        done(null);
        if (row === null) return;
        const { count, ...latest } = row;
        const heads: unknown[] = [];
        const next = (i: number): void => {
          if (i * CHUNK >= count) {
            const whole = heads.slice(0, count);
            done(whole.length === count && whole.every(isHead) ? { ...latest, heads: whole } : null);
            return;
          }
          read(rows(HEADS).get(chunkKey(company, i)), (chunk) => {
            if (Array.isArray(chunk)) for (const head of chunk) heads.push(head);
            next(i + 1);
          });
        };
        next(0);
      });
    })) ?? null,
  write: async (company, given) => {
    await cache.step<void>([HEADS, LATEST], 'readwrite', ({ rows, read, done }) => {
      /* Weighed against the store as it stands in this transaction, so a read that began before another wrote cannot write it back. */
      read(rows(LATEST).get(named(company)), (found) => {
        done();
        const row = isFields(found) ? found : null;
        const kept = keptOver(keptNowIn(row), given);
        if (kept === 'nothing') return;
        if (!('whole' in kept)) {
          if (row !== null) rows(LATEST).put(withRuns(row, kept.runs), named(company));
          return;
        }
        const { heads, latest, fromZero, base, from, recent, before } = kept.whole;
        const count = isInteger(row?.count) ? row.count : 0;
        /* Written from the first head not kept yet (the last, where a recovery moved back), or all where they start elsewhere. */
        const sameStart = (isInteger(row?.base) ? row.base : 0) === (base ?? 0);
        const first = sameStart ? Math.floor(Math.max(0, Math.min(count, heads.length - 1)) / CHUNK) : 0;
        for (let i = first; i * CHUNK < heads.length; i += 1)
          rows(HEADS).put(heads.slice(i * CHUNK, (i + 1) * CHUNK), chunkKey(company, i));
        rows(LATEST).put(
          {
            latest,
            fromZero,
            count: heads.length,
            ...(base === undefined ? {} : { base }),
            ...(from === undefined ? {} : { from }),
            ...(recent === undefined ? {} : { recent }),
            ...(before === undefined ? {} : { before })
          },
          named(company)
        );
      });
    });
  }
});

/** The rows of the headers kept: the company's, each batch's of those signed here, and the one of the last header checked. */
function headersIn(records: RecordsOfOne, openerFor: OpenerFor): HeadersKeptStore {
  const opened = (company: string): InFlightOpener => {
    const me = openerFor(company);
    if (me === null) throw new InFlightKeysNotOpen();
    return me;
  };
  /* A row's name and its seal are made of the same parts, so a header moved to another row does not open there. */
  const rowOf = (me: InFlightOpener, company: string, ...parts: readonly string[]) => ({
    kind,
    sub: [slotFor(me, kind, company), ...parts.map((_, i) => slotFor(me, kind, company, ...parts.slice(0, i + 1)))]
  });
  const keep = async (company: string, parts: readonly string[], kept: KeptHeader): Promise<void> => {
    const me = opened(company);
    const row = rowOf(me, company, ...parts);
    const value = sealInFlight(me, kind, row.sub, kept);
    await records.change([row], () => ({ put: [{ ...row, value }], answer: undefined }));
  };
  const SIGNED = 'signed';
  const CHECKED = 'checked';
  return {
    signed: async (company, kept) => {
      const digest = toHex(sha256(utf8(JSON.stringify(kept.header))));
      try {
        await keep(company, [SIGNED, String(kept.header.seq), digest], kept);
      } catch (cause) {
        const full = cause instanceof StorageError && cause.code === 'full';
        throw refusedBeforeSending(
          new Error(
            "this browser could not keep its copy of what you signed for the company's records, so nothing was sent. " +
              (full
                ? 'It is out of space. Free some space, then try again.'
                : 'Close other tabs of this site and reload the page, then try again.'),
            { cause }
          )
        );
      }
    },
    checked: async (company, kept) => {
      /* A page reads a company before the wallet has released its key: the header is kept at the first read after that. */
      if (openerFor(company) === null) return;
      try {
        await keep(company, [CHECKED], kept);
      } catch (cause) {
        console.warn('A checked header was not kept here. The records it is of are read all the same.', cause);
      }
    },
    at: async (company, seq) => {
      try {
        const me = opened(company);
        const { sub } = rowOf(me, company, SIGNED, String(seq));
        const found = await records.read([{ kind, under: sub }, rowOf(me, company, CHECKED)]);
        return found.flat().flatMap((row) => {
          try {
            if (!row.whole) throw row.why;
            const header = keptHeaderOf(company, openInFlight(me, kind, row.sub, row.value));
            return header?.header.seq === seq ? [header] : [];
          } catch (cause) {
            console.warn('A header kept here could not be read, so it cannot be filed again from here.', cause);
            return [];
          }
        });
      } catch (cause) {
        console.warn('The headers kept here could not be read, so none can be filed again from here.', cause);
        return [];
      }
    }
  };
}

const windowsIn = (cache: CacheOfOne): RecoveryWindowsKeptStore => ({
  read: async (company) =>
    keptWindowOf(
      await cache.step<unknown>([WINDOWS], 'readonly', ({ rows, read, done }) => {
        read(rows(WINDOWS).get(named(company)), done);
      })
    ),
  write: async (company, kept) => {
    await cache.step<void>([WINDOWS], 'readwrite', ({ rows, done }) => {
      rows(WINDOWS).put(kept, named(company));
      done();
    });
  }
});

const unnamedIn = (cache: CacheOfOne): UnnamedNotesKeptStore => ({
  lookedIn: async (company, notes) => {
    const found = notes.map((): string | null => null);
    await cache.step<void>([UNNAMED], 'readonly', ({ rows, read, done }) => {
      notes.forEach((note, i) => {
        read(rows(UNNAMED).get(named(company, note)), (kept) => {
          found[i] = typeof kept === 'string' ? kept : null;
        });
      });
      done();
    });
    return found;
  },
  keep: async (company, notes, lookedIn) => {
    await cache.step<void>([UNNAMED], 'readwrite', ({ rows, done }) => {
      for (const note of notes) rows(UNNAMED).put(lookedIn, named(company, note));
      done();
    });
  }
});

/** The person's own key for a company, or null while their wallet has released none here. */
type OpenerFor = (company: string) => InFlightOpener | null;

/**
 * The record tree as `records` keeps it. The headers are records, sealed under the person's key for the company; the rest
 * are caches: one not read or not kept is read again from the chain and the service, and refuses nothing.
 */
export const treeKeptHere = (records: RecordsOfOne, openerFor: OpenerFor): TreeKept => ({
  checked: checkedHeadsIn(records.cache),
  headers: headersIn(records, openerFor),
  windows: windowsIn(records.cache),
  unnamed: unnamedIn(records.cache)
});
