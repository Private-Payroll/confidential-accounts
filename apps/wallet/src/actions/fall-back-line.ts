/**
 * The one line a window ends with when a call did not go through the service the company chose, or when the person's
 * own DUST paid its fee.
 */
export const FELL_BACK: Readonly<Record<string, string>> = Object.freeze({
  'own-dust': 'act.fell-back.own-dust',
  unread: 'act.fell-back.unread',
  'unread,own-dust': 'act.fell-back.unread-own-dust',
  unreached: 'act.fell-back.unreached',
  'unreached,own-dust': 'act.fell-back.unreached-own-dust'
});
/* The order the reasons are listed in, so that each combination makes one key of `FELL_BACK`. */
export const FELL_ORDER = ['unread', 'unreached', 'own-dust'] as const;
/** One reason a window's call went another way than the company chose, or cost the person a fee. */
export type FellBack = (typeof FELL_ORDER)[number];

/**
 * The line for the reasons given, or none when there are none. `unread` and `unreached` never come together: a choice
 * that could not be read names no service to reach.
 */
export const fellBackLine = (fell: ReadonlySet<FellBack>): string | undefined =>
  FELL_BACK[FELL_ORDER.filter((x) => fell.has(x)).join(',')];
