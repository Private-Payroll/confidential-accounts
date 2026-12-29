/** Where a row that arrives meets one that is here: a mark only goes up, and no set of pieces is lost. */
import { expect, it } from 'vitest';

import { WalletKinds } from './index.js';

it('keeps the higher mark, and never takes back that a copy was sealed under the newer key', () => {
  const { meet } = WalletKinds.marks;
  const low = { counter: 1, digest: 'a', under: 2 };
  const high = { counter: 2, digest: 'b' };
  for (const met of [meet(low, high), meet(high, low)]) expect(met).toEqual({ counter: 2, digest: 'b', under: 2 });
  /* RED WHEN: another copy at the same count takes the place of the one kept. */
  expect(meet({ counter: 2, digest: 'a' }, { counter: 2, digest: 'b', under: 2 })).toEqual({ counter: 2, digest: 'a' });
  expect(meet('nonsense', high)).toEqual(high);
  expect(meet(high, 'nonsense')).toEqual(high);
});

it('joins one set of pieces, its later checks kept, and keeps the older of two sets beside the newer', () => {
  const { meet } = WalletKinds.pieces;
  const plan = (rebuiltAt: number, lastVerified: number | 'never', superseded: readonly unknown[] = []) => ({
    threshold: 1,
    rebuiltAt,
    pieces: [{ holder: 'drive', lastVerified }],
    superseded
  });
  expect(meet(plan(1, 'never'), plan(1, 5))).toEqual(plan(1, 5));
  expect(meet(plan(1, 9), plan(1, 5))).toEqual(plan(1, 9));
  const [older, newer] = [plan(1, 3), plan(2, 'never')];
  const { superseded: _none, ...set } = older;
  for (const met of [meet(older, newer), meet(newer, older)])
    expect(met).toEqual(plan(2, 'never', [{ ...set, supersededAt: 2 }]));
  expect(meet(older, 'nonsense')).toEqual(older);
  expect(meet('nonsense', newer)).toEqual(newer);
});
