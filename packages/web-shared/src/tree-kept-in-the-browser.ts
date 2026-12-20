/** The record tree this device keeps of a company, in the browser's own database, never the service's. */
import { type Hex, HEX64 as HEAD_HEX } from '../../../src/core/crypto.js';
import type { ManifestEntry } from '../../../src/midnight/record-manifest.js';
import { type CheckedHead, isTreeLeaf, treeHeaderReadable } from '../../../src/midnight/record-tree.js';
import { isManifestEntry } from '../../../src/server/filings-checked.js';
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

/** A value read back from the database, whose fields are read as unknown until each is checked. */
const isRecord = (x: unknown): x is Readonly<Record<string, unknown>> => typeof x === 'object' && x !== null;
const isInteger = (n: unknown): n is number => Number.isSafeInteger(n);
const isHead = (h: unknown): h is Hex => typeof h === 'string' && HEAD_HEX.test(h);

const isStartedFrom = (x: unknown): x is StartedFrom =>
  isRecord(x) &&
  (x.by === 'vouched' || x.by === 'latest') &&
  isInteger(x.seq) &&
  x.seq >= 0 &&
  isHead(x.head) &&
  (x.run === undefined || isHead(x.run)) &&
  (x.at === undefined || Number.isFinite(x.at));

/** A kept window as read back: believed in its shape only, else read as nothing kept. */
const keptWindowOf = (x: unknown): KeptRecoveryWindow | null => {
  if (!isRecord(x) || !isHead(x.head) || !isInteger(x.seq)) return null;
  if (x.unread !== undefined)
    return typeof x.unread === 'string' ? { head: x.head, seq: x.seq, seconds: null, unread: x.unread } : null;
  return x.seconds === null || (isInteger(x.seconds) && x.seconds > 0)
    ? { head: x.head, seq: x.seq, seconds: x.seconds }
    : null;
};

/** A run of heads before a device's start, whole: a first batch, at least one head, and the head it is tied to at or after its last. */
const isHeadsBeforeStart = (x: unknown): x is HeadsBeforeStart =>
  isRecord(x) &&
  isInteger(x.from) &&
  x.from >= 0 &&
  Array.isArray(x.heads) &&
  x.heads.length > 0 &&
  x.heads.every(isHead) &&
  isRecord(x.tied) &&
  isInteger(x.tied.seq) &&
  isHead(x.tied.head) &&
  x.tied.seq >= x.from + x.heads.length - 1;

const isCheckedHead = (x: unknown): x is CheckedHead =>
  isRecord(x) &&
  isInteger(x.seq) &&
  x.seq >= -1 &&
  isHead(x.head) &&
  isHead(x.root) &&
  isInteger(x.dirVersion) &&
  x.dirVersion >= 0;

/** A header kept, as read back: believed in its shape only, and checked like any header given. */
const keptHeaderOf = (company: string, x: unknown): KeptHeader | null =>
  isRecord(x) &&
  treeHeaderReadable(x.header) &&
  Array.isArray(x.entries) &&
  Array.isArray(x.leaves) &&
  x.entries.every((e): e is ManifestEntry => isManifestEntry(company, e)) &&
  x.leaves.every(isTreeLeaf)
    ? { header: x.header, entries: x.entries, leaves: x.leaves }
    : null;

const DATABASE = 'record-tree-kept';
const HEADS = 'checked-heads';
const LATEST = 'checked-latest';
const HEADERS = 'kept-headers';
const WINDOWS = 'kept-recovery-windows';
const UNNAMED = 'kept-unnamed-notes';
/** A store no code reads or writes; an upgrade drops it from a browser that still holds it. */
const DROPPED = 'kept-directory-changes';

const pad = (n: number) => String(n).padStart(12, '0');

/**
 * The record tree kept in the browser's database, a chunk of heads to a row and one transaction a write; a database that
 * cannot be opened, read or written keeps nothing new and refuses nothing, and a failed write is undone whole.
 */
export const treeKeptHere = (factory?: IDBFactory): TreeKept => {
  const where = (): IDBFactory | null => {
    try {
      return factory ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB ?? null;
    } catch {
      return null; /* a browser that will not give its database keeps nothing, and every read checks from the start */
    }
  };
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const f = where();
      if (f === null) {
        reject(new Error('this browser keeps no database'));
        return;
      }
      const req = f.open(DATABASE, 5);
      req.onupgradeneeded = () => {
        for (const s of [HEADS, LATEST, HEADERS, WINDOWS, UNNAMED])
          if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
        if (req.result.objectStoreNames.contains(DROPPED)) req.result.deleteObjectStore(DROPPED);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(req.error ?? new Error("this browser would not open its record of the company's records"));
    });
  /** One transaction over `stores`: `act` reads and writes in it, and its answer is given once the whole transaction is done. */
  const step = async <T>(
    stores: readonly string[],
    mode: IDBTransactionMode,
    act: (tx: IDBTransaction, done: (v: T) => void) => void
  ): Promise<T> => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction([...stores], mode);
        let answer: T;
        act(tx, (v) => {
          answer = v;
        });
        tx.oncomplete = () => resolve(answer);
        tx.onerror = () => reject(tx.error ?? new Error('this browser did not keep it'));
        tx.onabort = () => reject(tx.error ?? new Error('this browser did not keep it'));
      });
    } finally {
      db.close();
    }
  };
  /** Heads are kept a chunk to a row, so a row's size is bounded and only the chunks holding new heads are written again. */
  const CHUNK = 1024;
  const chunkKey = (company: string, i: number) => `${company}|${pad(i)}`;
  const checked: CheckedHeadsStore = {
    read: async (company) => {
      try {
        return await step<CheckedHeads | null>([HEADS, LATEST], 'readonly', (tx, done) => {
          const latest = tx.objectStore(LATEST).get(company);
          latest.onsuccess = () => {
            const l: unknown = latest.result;
            if (
              !isRecord(l) ||
              !isCheckedHead(l.latest) ||
              !(l.fromZero === null || isCheckedHead(l.fromZero)) ||
              !isInteger(l.count) ||
              !(l.base === undefined || (isInteger(l.base) && l.base >= 0)) ||
              !(l.from === undefined || isStartedFrom(l.from))
            ) {
              done(null);
              return;
            }
            /* Heads kept whole that are not each a head checked are dropped, never believed: the read then follows no recovery from them. */
            const recent =
              Array.isArray(l.recent) && l.recent.length <= RECENT_KEPT && l.recent.every(isCheckedHead)
                ? l.recent
                : undefined;
            /* Heads before the start kept otherwise than whole are dropped, never believed: the read then finds them again. */
            const before =
              Array.isArray(l.before) && l.before.length <= BEFORE_KEPT && l.before.every(isHeadsBeforeStart)
                ? l.before
                : undefined;
            const started = {
              ...(l.base === undefined ? {} : { base: l.base }),
              ...(l.from === undefined ? {} : { from: l.from }),
              ...(recent === undefined ? {} : { recent }),
              ...(before === undefined ? {} : { before })
            };
            const count = l.count;
            const latestHead = l.latest;
            const fromZero = l.fromZero;
            const n = Math.ceil(count / CHUNK);
            const whole = (heads: readonly unknown[]) =>
              done(
                heads.length === count && heads.every(isHead)
                  ? {
                      latest: latestHead,
                      fromZero,
                      heads,
                      ...started
                    }
                  : null
              );
            if (n === 0) {
              whole([]);
              return;
            }
            const chunks: (unknown[] | undefined)[] = new Array(n).fill(undefined);
            for (let i = 0; i < n; i += 1) {
              const row = tx.objectStore(HEADS).get(chunkKey(company, i));
              row.onsuccess = () => {
                const got: unknown = row.result;
                chunks[i] = Array.isArray(got) ? got : [];
                if (chunks.every((c): c is unknown[] => c !== undefined)) whole(chunks.flat().slice(0, count));
              };
            }
          };
        });
      } catch {
        return null; /* nothing read is nothing kept: the read then checks from the company's first header */
      }
    },
    write: async (company, given) => {
      try {
        await step<void>([HEADS, LATEST], 'readwrite', (tx, done) => {
          const was = tx.objectStore(LATEST).get(company);
          was.onsuccess = () => {
            /* Weighed against the store as it stands in this transaction, so a read that began before another wrote cannot write it back. */
            const got: unknown = was.result;
            const row = isRecord(got) ? got : null;
            const now: KeptNow | null =
              row === null || !isCheckedHead(row.latest)
                ? null
                : {
                    latest: row.latest,
                    fromZero: isCheckedHead(row.fromZero) ? row.fromZero : null,
                    ...(isInteger(row.base) ? { base: row.base } : {}),
                    ...(isStartedFrom(row.from) ? { from: row.from } : {}),
                    ...(Array.isArray(row.before) && row.before.every(isHeadsBeforeStart) ? { before: row.before } : {})
                  };
            const kept = keptOver(now, given);
            if (kept === 'nothing') {
              done(undefined);
              return;
            }
            if (!('whole' in kept)) {
              if (row !== null) tx.objectStore(LATEST).put(withRuns(row, kept.runs), company);
              done(undefined);
              return;
            }
            const h = kept.whole;
            const count = row !== null && isInteger(row.count) ? row.count : 0;
            /*
             * Only chunks from the first head not kept yet (or the last, where a recovery moved back) are written, all of
             * them when the heads now start from another seq; rows past the heads' count are never read back.
             */
            const sameStart = (row !== null && isInteger(row.base) ? row.base : 0) === (h.base ?? 0);
            for (
              let i = sameStart ? Math.floor(Math.max(0, Math.min(count, h.heads.length - 1)) / CHUNK) : 0;
              i * CHUNK < h.heads.length;
              i += 1
            ) {
              tx.objectStore(HEADS).put(h.heads.slice(i * CHUNK, (i + 1) * CHUNK), chunkKey(company, i));
            }
            tx.objectStore(LATEST).put(
              {
                latest: h.latest,
                fromZero: h.fromZero,
                count: h.heads.length,
                ...(h.base === undefined ? {} : { base: h.base }),
                ...(h.from === undefined ? {} : { from: h.from }),
                ...(h.recent === undefined ? {} : { recent: h.recent }),
                ...(h.before === undefined ? {} : { before: h.before })
              },
              company
            );
            done(undefined);
          };
        });
      } catch {
        /* undone whole: what was kept before stays, and the next check carries on from it */
      }
    }
  };
  /** One header kept under `key`, beside any kept there before it (`add`) or in their place. */
  const keep = async (key: string, k: KeptHeader, add: boolean): Promise<void> => {
    try {
      await step<void>([HEADERS], 'readwrite', (tx, done) => {
        const was = tx.objectStore(HEADERS).get(key);
        was.onsuccess = () => {
          const before = add && Array.isArray(was.result) ? (was.result as unknown[]) : [];
          tx.objectStore(HEADERS).put([...before, structuredClone(k)], key);
          done(undefined);
        };
      });
    } catch {
      /* kept nowhere: a header the service no longer gives is then one this device cannot file again */
    }
  };
  const headers: HeadersKeptStore = {
    signed: (company, k) => keep(`${company}|signed|${pad(k.header.seq)}`, k, true),
    checked: (company, k) => keep(`${company}|checked`, k, false),
    at: async (company, seq) => {
      try {
        const rows = await step<unknown[]>([HEADERS], 'readonly', (tx, done) => {
          const got: (unknown[] | undefined)[] = [undefined, undefined];
          [`${company}|signed|${pad(seq)}`, `${company}|checked`].forEach((key, i) => {
            const r = tx.objectStore(HEADERS).get(key);
            r.onsuccess = () => {
              got[i] = Array.isArray(r.result) ? (r.result as unknown[]) : [];
              if (got.every((g) => g !== undefined)) done((got as unknown[][]).flat());
            };
          });
        });
        return rows
          .map((x) => keptHeaderOf(company, x))
          .filter((k): k is KeptHeader => k !== null && k.header.seq === seq);
      } catch {
        return []; /* nothing read is nothing kept: a header the service no longer gives is then not filed again */
      }
    }
  };
  const windows: RecoveryWindowsKeptStore = {
    read: async (company) => {
      try {
        return keptWindowOf(
          await step<unknown>([WINDOWS], 'readonly', (tx, done) => {
            const r = tx.objectStore(WINDOWS).get(company);
            r.onsuccess = () => done(r.result);
          })
        );
      } catch {
        return null; /* nothing read is nothing kept: a recovery then holds the longest window the range allows */
      }
    },
    write: async (company, k) => {
      try {
        await step<void>([WINDOWS], 'readwrite', (tx, done) => {
          tx.objectStore(WINDOWS).put(structuredClone(k), company);
          done(undefined);
        });
      } catch {
        /* not kept: the window kept before stays, and a recovery from another head holds the longest window the range allows */
      }
    }
  };
  const unnamed: UnnamedNotesKeptStore = {
    lookedIn: async (company, notes) => {
      try {
        return await step<readonly (string | null)[]>([UNNAMED], 'readonly', (tx, done) => {
          const found: (string | null)[] = notes.map(() => null);
          notes.forEach((note, i) => {
            const r = tx.objectStore(UNNAMED).get(`${company}|${note}`);
            r.onsuccess = () => {
              found[i] = typeof r.result === 'string' ? r.result : null;
            };
          });
          done(found);
        });
      } catch {
        return notes.map(() => null); /* nothing read is nothing kept: every note is looked for again */
      }
    },
    keep: async (company, notes, lookedIn) => {
      try {
        await step<void>([UNNAMED], 'readwrite', (tx, done) => {
          for (const note of notes) tx.objectStore(UNNAMED).put(lookedIn, `${company}|${note}`);
          done(undefined);
        });
      } catch {
        /* not kept: the notes are looked for again at the next read */
      }
    }
  };
  return { checked, headers, windows, unnamed };
};
