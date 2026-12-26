/** One fee at a time per fee payer: the lane each waits in, and the refusal for one behind a fee that takes too long. */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { OUR_PAYER_ANSWERS_WITHIN_MS } from 'vaults-core/midnight/payer-time.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';

/** The clock a lane is judged by; only a test passes another. */
export interface LaneClock {
  readonly now: () => number;
  readonly overdueAfterMs: number;
}
/* Overdue when its person stops waiting for it: whoever is behind it would only wait as long in turn. */
export const REAL_CLOCK: LaneClock = { now: () => Date.now(), overdueAfterMs: OUR_PAYER_ANSWERS_WITHIN_MS };

/** The fee a payer is busy with. */
export interface Running {
  readonly what: string;
  readonly startedAt: number;
  readonly clock: LaneClock;
  overdue: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** A fee waiting its turn, and how to turn it away. */
export interface Queued {
  readonly refuse: (e: Error) => void;
  gaveUp: boolean;
}

/** One lane per fee payer: `tail` settles when everything queued so far is done, `running` is under way, `queued` waits. */
interface Lane {
  tail: Promise<void>;
  running: Running | null;
  readonly queued: Set<Queued>;
}

/** The lane each payer's fees go through (`ChainLedger.inItsTurn` says why); weak, so an unheld fee payer is not kept. */
export const lanes = new WeakMap<FeePayer, Lane>();

export const laneOf = (payer: FeePayer): Lane => {
  let lane = lanes.get(payer);
  if (!lane) {
    lane = { tail: Promise.resolve(), running: null, queued: new Set() };
    lanes.set(payer, lane);
  }
  return lane;
};

export const isOverdue = (r: Running): boolean => r.overdue || r.clock.now() - r.startedAt >= r.clock.overdueAfterMs;

export const secondsOf = (r: Running): number => Math.max(0, Math.floor((r.clock.now() - r.startedAt) / 1000));

/** Told to whoever asked for the later fee; it names no company, and nothing of theirs was started. */
export const busyWithAnotherFee = (r: Running): string =>
  `the fee payer is busy with another fee, asked for ${secondsOf(r)} seconds ago, longer than a fee should take. ` +
  'No fee was paid and nothing was sent. Try again in a minute.';

/** Turns away everything queued behind a fee that has become overdue. */
export const refuseQueued = (lane: Lane, r: Running): void => {
  for (const q of lane.queued) {
    q.gaveUp = true;
    q.refuse(new FeeNotPaid(busyWithAnotherFee(r)));
  }
  lane.queued.clear();
};
