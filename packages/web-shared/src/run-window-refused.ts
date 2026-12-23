/** A run refused before it is built because its payment window closes later after its raise than the account allows. */
import { CLOCK_AHEAD_SECONDS, RUN_WINDOW_CAP_SECONDS } from 'vaults-core/core/proposal-filing.js';

import type { GovernedCallDeps } from './governed-call-builder.js';

/** A run whose payment window closes past the account's cap from its raise; nothing was built or sent. */
export class RunWindowTooLong extends Error {
  readonly nothingWasSent = true;
  constructor(
    readonly closesAt: string,
    readonly latest: number
  ) {
    super(
      `this run's payment window closes at ${new Date(Number(closesAt) * 1000).toISOString()}, and the chain takes a run ` +
        `only when its window closes within ${RUN_WINDOW_CAP_SECONDS / 86_400} days of its raise, by ` +
        `${new Date(latest * 1000).toISOString()} if raised now. Nothing was built or sent. Raise it with an earlier end.`
    );
    this.name = 'RunWindowTooLong';
  }
}

/**
 * Refuses a run whose window closes past the account's cap from this device's clock, less a clock running ahead.
 * @throws RunWindowTooLong when it does.
 */
export const refuseARunWindowPastTheCap = (deps: Pick<GovernedCallDeps, 'now'>, closesAt: string): void => {
  const latest = Math.floor((deps.now ?? Date.now)() / 1000) + RUN_WINDOW_CAP_SECONDS - CLOCK_AHEAD_SECONDS;
  if (BigInt(closesAt) > BigInt(latest)) throw new RunWindowTooLong(closesAt, latest);
};
