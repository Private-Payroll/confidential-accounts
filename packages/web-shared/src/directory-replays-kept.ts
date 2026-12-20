/** Replays of each company's directory, kept in this page's memory under what they were replayed from. */
import type { DirectoryReplayKept } from '../../../src/midnight/directory-replayed.js';

/**
 * A replay kept under what it was replayed from: `judged`, a digest of the judge's inputs, and `marks`, one per version
 * naming its filing's digest, who held the account and the leaf worked out; one differing in any is never used.
 */
export interface KeptReplay {
  readonly judged: string;
  readonly marks: readonly string[];
  readonly state: DirectoryReplayKept;
}

/** Where a page keeps replays of each company's directory, a few per company, the most recently used first. */
export interface DirectoryReplaysKept {
  /** The kept replay going furthest whose `judged` is this one and whose marks begin `marks`, or null. */
  longest(company: string, judged: string, marks: readonly string[]): KeptReplay | null;
  /** Keeps a replay, in place of one kept under the same judge's inputs and marks. */
  keep(company: string, kept: KeptReplay): void;
}

/** How many replays a page keeps of one company's directory: each reader of it, before and after its records are read. */
const REPLAYS_KEPT = 4;

/** Replays kept in this page's memory, never on disk, at most `REPLAYS_KEPT` a company, the least recently used going first. */
export const directoryReplaysInMemory = (): DirectoryReplaysKept => {
  const kept = new Map<string, KeptReplay[]>();
  const begins = (marks: readonly string[], k: KeptReplay): boolean =>
    k.marks.length <= marks.length && k.marks.every((m, i) => m === marks[i]);
  return {
    longest: (company, judged, marks) => {
      const all = kept.get(company) ?? [];
      let best: KeptReplay | null = null;
      for (const k of all)
        if (k.judged === judged && begins(marks, k) && (best === null || k.marks.length > best.marks.length)) best = k;
      if (best !== null) kept.set(company, [best, ...all.filter((k) => k !== best)]);
      return best;
    },
    keep: (company, k) => {
      const others = (kept.get(company) ?? []).filter(
        (x) => x.judged !== k.judged || x.marks.length !== k.marks.length || !begins(k.marks, x)
      );
      kept.set(company, [k, ...others].slice(0, REPLAYS_KEPT));
    }
  };
};
