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
    threshold: 2,
    rebuiltAt,
    pieces: [
      { holder: 'drive', label: 'drive', lastVerified },
      { holder: 'safe', label: 'safe', lastVerified: null }
    ],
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

describe('names', () => {
  const { meet, leaves } = WalletKinds.names;
  const here = { wallet: 'Company', accounts: { 1: 'Rent', 2: '  ' }, lastUsed: 1 };

  it('that are here stay, and each that is missing is taken', () => {
    const coming = { wallet: 'Old', accounts: { 1: 'Old rent', 2: 'Pay', 3: 'Tax' } };
    /* RED WHEN: an older file takes back a name that was changed since, or a missing name does not come. */
    expect(meet(here, coming)).toEqual({ ...here, accounts: { 1: 'Rent', 2: 'Pay', 3: 'Tax' } });
    expect(meet({ wallet: null, accounts: {}, lastUsed: 4 }, coming)).toEqual({ ...coming, lastUsed: 4 });
  });

  it('that bring nothing new leave the row as it is', () => {
    for (const nothing of [{ wallet: 'Old', accounts: { 1: 'Old rent' } }, { wallet: ' ', accounts: 7 }, 'nonsense'])
      expect(meet(here, nothing)).toBe(here);
    expect(meet('nonsense', here)).toEqual(here);
  });

  it('leave without which subwallet was used last, and not at all where nothing is named', () => {
    expect(leaves.what(here)).toEqual({ wallet: 'Company', accounts: { 1: 'Rent' } });
    for (const none of [{ wallet: null, accounts: {}, lastUsed: 3 }, 'nonsense'])
      expect(leaves.what(none)).toBeUndefined();
  });
});

it('sends to another device every payment whose end is not known or not told, whatever the clock says', () => {
  const { what } = WalletKinds.sends.leaves;
  const payment = (outcome: object | null, understood = false) => ({ key: 'a', ttlAt: 1, outcome, understood });
  const ends = {
    none: payment(null),
    unconfirmed: payment({ name: 'unconfirmed', at: 5 }, true),
    unseen: payment({ name: 'sent', at: 5, unseen: true }),
    overrules: payment({ name: 'sent', at: 5, overrules: true }),
    never: payment({ name: 'never', at: 5 }),
    letGo: payment({ name: 'let-go', at: 5 }),
    madeAnEarlierOneAgain: { ...payment({ name: 'sent', at: 5 }, true), again: ['b'] },
    refusedByTheNode: payment({ name: 'failed', at: 5, reason: 'refused', atTheDoor: true }, true)
  };
  /* RED WHEN: a payment that may have landed after its hour can be made a second time on the new device. */
  for (const row of Object.values(ends)) expect(what(row)).toBe(row);
  const over = [
    payment({ name: 'sent', at: 5 }),
    payment({ name: 'failed', at: 5, reason: 'refused' }),
    payment({ name: 'sent', at: 5, overrules: true }, true),
    payment({ name: 'never', at: 5 }, true),
    payment({ name: 'let-go', at: 5 }, true)
  ];
  for (const row of over) expect(what(row)).toBeUndefined();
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
    lastVerified: 'never' as const,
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
    const older = { ...plan('x', 1, [piece(11, 'drive'), piece(33, 'sister')], { partial: true }), supersededAt: 9 };
    const here = plan('y', 9, cut, { superseded: [older] });
    const cards = [piece(22, 'Drive ', { lastVerified: 50 }), piece(33, 'sister')];
    const met = meet(here, plan('x', 50, cards, { partial: true }));
    expect(met).toMatchObject({
      setId: 'y',
      superseded: [
        {
          setId: 'x',
          pieces: [
            { which: 11, holder: 'drive' },
            { which: 33, holder: 'sister' },
            { which: 22, holder: 'Drive  (2)' }
          ]
        }
      ]
    });
    expect(Reflect.get(Object(met), 'superseded')).toHaveLength(1);
  });

  it('that cannot be read whole never takes a good one off the screens', () => {
    const here = plan('x', 1, cut);
    const nameless = { ...plan('z', 1, [{ which: 1, holder: 'bank' }, piece(2, 'aunt')]), supersededAt: 2 };
    for (const bad of [plan('y', 9, cut, { superseded: [7] }), plan('y', 9, cut, { superseded: [nameless] })])
      /* RED WHEN: a person reads that no pieces were placed after opening a file whose plan was damaged. */
      expect(meet(here, bad)).toBe(here);
    const twice = plan('y', 9, [piece(1, 'bank'), piece(2, 'Bank')]);
    expect(meet(here, twice)).toBe(here);
    /* A set in force here that no cut makes gives way, and what else the row names stays named. */
    const { superseded: _none, ...good } = here;
    const met = meet({ ...twice, superseded: [{ ...good, supersededAt: 9 }] }, plan('w', 20, cut));
    /* RED WHEN: pieces that still work are named nowhere after a file is opened. */
    expect(met).toMatchObject({ setId: 'w', superseded: [{ setId: 'x' }, { setId: 'y' }] });
    /* One that is damaged here in an older set alone keeps the rest of itself. */
    expect(meet({ ...here, superseded: [7] }, plan('y', 9, cut))).toMatchObject({
      setId: 'y',
      superseded: [{ setId: 'x' }]
    });
  });
});
