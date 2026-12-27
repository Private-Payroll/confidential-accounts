/**
 * The one plain line a wallet window ends with when a call did not go as the company chose, or its fee was paid from the
 * person's own DUST, and why. Each mix of reasons has one line.
 */
export const FELL_BACK: Readonly<Record<string, string>> = Object.freeze({
  'own-dust': 'act.fell-back.own-dust',
  unread: 'act.fell-back.unread',
  'unread,own-dust': 'act.fell-back.unread-own-dust',
  unreached: 'act.fell-back.unreached',
  'unreached,own-dust': 'act.fell-back.unreached-own-dust'
});
/* The order the reasons are named in, so each mix of them is one key of `FELL_BACK`. */
export const FELL_ORDER = ['unread', 'unreached', 'own-dust'] as const;
/** One reason a window's call went another way than the company chose, or cost the person a fee. */
export type FellBack = (typeof FELL_ORDER)[number];

/**
 * The one plain line for the reasons a window fell back for. An unread choice names no service of the company's to reach,
 * so it never mixes with one that was not reached; every other mix has a line.
 */
export const fellBackLine = (fell: ReadonlySet<FellBack>): string | undefined =>
  FELL_BACK[FELL_ORDER.filter((x) => fell.has(x)).join(',')];
