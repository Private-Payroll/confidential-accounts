/** Where a row that arrives meets one that is here: a mark only goes up, and no set of pieces is lost. */
import { describe, expect, it } from 'vitest';

import { pieceIsLost, WalletKinds } from './index.js';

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

describe('a set of pieces that says which cut it is', () => {
  const { meet } = WalletKinds.pieces;
  interface Marks {
    readonly lastVerified?: number;
    readonly mark?: { readonly lost: boolean; readonly at: number };
  }
  const piece = (which: number, holder: string, marks: Marks = {}) => ({
    which,
    holder,
    label: holder,
    lastVerified: 'never',
    ...marks
  });
  const plan = (setId: string, rebuiltAt: number, pieces: readonly object[], more: object = {}) => ({
    setId,
    threshold: 2,
    rebuiltAt,
    pieces,
    superseded: [],
    ...more
  });
  const cut = [piece(11, 'drive'), piece(22, 'safe'), piece(33, 'sister')];
  const used = [piece(33, 'My sister', { lastVerified: 50 }), piece(11, 'the drive', { lastVerified: 50 })];

  it('is one with the pieces of it that are used, whatever they are called then', () => {
    for (const met of [
      meet(plan('x', 1, cut), plan('x', 50, used, { partial: true })),
      meet(plan('x', 50, used, { partial: true }), plan('x', 1, cut))
    ])
      /* RED WHEN: three pieces and the two of them that were used are counted as five. */
      expect(met).toEqual(
        plan('x', 50, [
          piece(11, 'drive', { lastVerified: 50 }),
          piece(22, 'safe'),
          piece(33, 'sister', { lastVerified: 50 })
        ])
      );
  });

  it('keeps the later mark of each piece, and one that is used after it was lost is found', () => {
    const lost = (at: number) => ({ mark: { lost: true, at } });
    const here = plan('x', 1, [piece(11, 'drive', lost(5)), piece(22, 'safe', { mark: { lost: false, at: 9 } })]);
    const coming = plan('x', 1, [piece(11, 'drive', { mark: { lost: false, at: 4 } }), piece(22, 'safe', lost(8))]);
    for (const met of [meet(here, coming), meet(coming, here)])
      expect(met).toMatchObject({ pieces: [{ mark: { lost: true, at: 5 } }, { mark: { lost: false, at: 9 } }] });
    expect(pieceIsLost(piece(1, 'a', lost(5)))).toBe(true);
    expect(pieceIsLost(piece(1, 'a', { ...lost(5), lastVerified: 6 }))).toBe(false);
    expect(pieceIsLost(piece(1, 'a', { mark: { lost: false, at: 5 } }))).toBe(false);
    expect(pieceIsLost(piece(1, 'a'))).toBe(false);
  });

  it('stays in force when pieces of another cut are used, unless it has too few left', () => {
    const others = plan('y', 50, [piece(7, 'bank'), piece(8, 'aunt')], { partial: true });
    /* RED WHEN: a whole set that is in place is put away for two old cards from a drawer. */
    expect(meet(plan('x', 1, cut), others)).toMatchObject({
      setId: 'x',
      superseded: [{ setId: 'y', supersededAt: 50, partial: true }]
    });
    const lost = { mark: { lost: true, at: 3 } };
    const short = plan('x', 1, [piece(11, 'drive', lost), piece(22, 'safe', lost), piece(33, 'sister')]);
    expect(meet(short, others)).toMatchObject({ setId: 'y', superseded: [{ setId: 'x' }] });
    /* A set cut later is in force, as ever. */
    expect(meet(plan('x', 1, cut), plan('y', 50, cut))).toMatchObject({ setId: 'y', superseded: [{ setId: 'x' }] });
  });

  it('finds its older place again, and a new piece of it never takes the name of another', () => {
    const older = { ...plan('x', 1, [piece(11, 'drive')], { partial: true }), supersededAt: 9 };
    const here = plan('y', 9, cut, { superseded: [older] });
    const met = meet(here, plan('x', 50, [piece(22, 'drive', { lastVerified: 50 })], { partial: true }));
    expect(met).toMatchObject({
      setId: 'y',
      superseded: [
        {
          setId: 'x',
          pieces: [
            { which: 11, holder: 'drive' },
            { which: 22, holder: 'drive (2)' }
          ]
        }
      ]
    });
    expect(Reflect.get(Object(met), 'superseded')).toHaveLength(1);
  });
});
