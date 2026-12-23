/** One write at a time per fee payer: the lane each write waits in, and the refusal for a write behind an overdue one. */
import { WRITE_OVERDUE_AFTER_MS } from 'vaults-core/core/chain-write-bound.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';

/** The clock a lane is judged by; only a test passes another. */
export interface LaneClock {
  readonly now: () => number;
  readonly overdueAfterMs: number;
}
export const REAL_CLOCK: LaneClock = { now: () => Date.now(), overdueAfterMs: WRITE_OVERDUE_AFTER_MS };

/** The write a fee payer is busy with. */
export interface Running {
  readonly what: string;
  readonly startedAt: number;
  readonly clock: LaneClock;
  overdue: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** A write waiting its turn, and how to turn it away. */
export interface Queued {
  readonly what: string;
  readonly refuse: (e: Error) => void;
  gaveUp: boolean;
}

/** One lane per fee payer: `tail` settles when everything queued so far is done, `running` is under way, `queued` waits. */
interface Lane {
  tail: Promise<void>;
  running: Running | null;
  readonly queued: Set<Queued>;
}

/** The lane each fee payer's writes go through (`ChainLedger.write` says why); weak, so an unheld fee payer is not kept. */
export const lanes = new WeakMap<FeeSponsor, Lane>();

export const laneOf = (payer: FeeSponsor): Lane => {
  let lane = lanes.get(payer);
  if (!lane) {
    lane = { tail: Promise.resolve(), running: null, queued: new Set() };
    lanes.set(payer, lane);
  }
  return lane;
};

export const isOverdue = (r: Running): boolean => r.overdue || r.clock.now() - r.startedAt >= r.clock.overdueAfterMs;

export const secondsOf = (r: Running): number => Math.max(0, Math.floor((r.clock.now() - r.startedAt) / 1000));

// It reaches whoever made the later write, so it says their request did nothing, when to retry, and what would make it worse.
export const refusalBehindOverdueWrite = (what: string, r: Running): string =>
  `${what} was not started, and nothing was spent on it: this deployment's fee payer is still ` +
  `busy with an earlier write (${r.what}, running since ${new Date(r.startedAt).toISOString()}, ` +
  `${secondsOf(r)} seconds), longer than a write is expected to take. Nothing else is sent ` +
  'through that wallet until it finishes, so that no fee is recorded against the wrong ' +
  'company. Try this again once the health check no longer shows a write in flight - but if ' +
  'the earlier write was yours, find out first whether it reached the chain, because if it did, ' +
  'trying again does it a second time. Stopping the server does not undo a write that has ' +
  'already been sent, and a company being opened would then reach the chain with no record ' +
  'here, so whoever runs the server should find out whether it landed before stopping it.';

/** Turns away everything queued behind a write that has become overdue. */
export const refuseQueued = (lane: Lane, r: Running): void => {
  for (const q of lane.queued) {
    q.gaveUp = true;
    q.refuse(new Error(refusalBehindOverdueWrite(q.what, r)));
  }
  lane.queued.clear();
};
