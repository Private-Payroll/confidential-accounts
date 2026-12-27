import { x25519 } from '@noble/curves/ed25519.js';
import type { SeatOpening } from 'midnight-identity/profile/records-key';
import { fromHex, randomBytes, seal, signingPublicKeyOf, toHex, unseal, wrapKey } from 'vaults-core/core/crypto.js';
import { MADE_ON_THE_DEVICE } from 'vaults-core/core/founding-request.js';
import { inboxPublicKey } from 'vaults-core/core/sealed-records.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';

import {
  counterOf,
  creationIn,
  type Keyring,
  KeyringDidNotOpen,
  KeyringNotSealed,
  metadataFrom,
  metadataOf,
  openKeyring,
  type OwedDirectoryEntry,
  type PendingSeat,
  sealKeyring,
  seatsOf,
  type ServedKeys,
  servedKeysOpenedFrom,
  tidiedWith,
  unreadNamesOf,
  withCreation,
  withNewSeat,
  withoutCreation,
  withPaidBy,
  withPayeeJoinKept,
  withPendingSeat,
  withPin
} from './keyring-blob.js';
import { aCreation, LABEL, labelOf } from './saved-entries.test-support.js';

/* Saved keys count their own writes inside the seal, since the service can hand back an older copy, and are read seat
 * by seat; the parts that open nothing can be listed without a secret beside them. */

const KEY = toHex(randomBytes(32));
const OTHER = toHex(randomBytes(32));
const HEX = (b: string) => b.repeat(32);

const openingOf = (b: string): SeatOpening => ({
  publicKey: HEX(b),
  scope: HEX(b),
  blinding: HEX(b),
  walletKey: { tag: 'schnorr', value: HEX(b) },
  salt: HEX(b)
});
const aSeat = () => ({
  signerId: 'sig_1',
  signingSecret: HEX('11'),
  wrappingSecret: HEX('22'),
  blinding: HEX('33'),
  scope: HEX('44'),
  opening: openingOf('55')
});
const anOwedEntry = (): OwedDirectoryEntry => ({
  person: 'usr_a',
  company: LABEL,
  signed: {
    committeeKey: { tag: 'schnorr', value: HEX('81') },
    entry: { account: 'acc_A', signingKey: HEX('0b'), wrappingKey: HEX('0c'), seat: HEX('0d'), signature: HEX('0e') }
  },
  opening: openingOf('82')
});
const aKeyring = (): Keyring => ({
  accounts: { acc_A: aSeat() },
  pendingSeats: {
    [HEX('71')]: {
      accountId: 'acc_B',
      signingPublicKey: HEX('71'),
      signingSecret: HEX('72'),
      wrappingSecret: HEX('73'),
      blinding: HEX('74'),
      scope: HEX('75')
    }
  },
  paidBy: [`co_${'b'.repeat(64)}`],
  creations: { acc_A: aCreation('acc_A') },
  directoryEntriesOwed: { acc_A: anOwedEntry() }
});
/** Saved keys sealed from `value` as written, then opened, as a wallet reads them. */
const openedWhole = (value: unknown) => openKeyring(seal(JSON.stringify(value), KEY), KEY);
const openedFrom = (value: unknown): Keyring => openedWhole(value).keyring;

/** Every key at any depth of a value. */
const keysIn = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.flatMap(keysIn);
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => [k, ...keysIn(x)]);
};

describe('saved keys count their writes inside the seal', () => {
  it('each write is sealed one on from the keys it was made from, and opens to what was written', () => {
    const first = sealKeyring(aKeyring(), KEY);
    /* RED WHEN: a write carries no count, or not one more than the keys it was made from. */
    expect(first.written.counter).toBe(1);
    const opened = openKeyring(first.sealed, KEY).keyring;
    expect(counterOf(opened)).toBe(1);
    expect(opened.accounts).toEqual(aKeyring().accounts);
    const second = sealKeyring({ ...opened, paidBy: [] }, KEY);
    expect(counterOf(openKeyring(second.sealed, KEY).keyring)).toBe(2);
    /* RED WHEN: the count is kept outside the sealed text, where the service could change it. */
    expect(JSON.parse(unseal(second.sealed, KEY)).counter).toBe(2);
  });

  it('saved keys written before writes were counted read as count 0, and their first write is 1', () => {
    const older = seal(JSON.stringify({ accounts: {} }), KEY);
    /* RED WHEN: keys with no count are refused, or read as anything but 0. */
    expect(counterOf(openKeyring(older, KEY).keyring)).toBe(0);
    expect(sealKeyring(openKeyring(older, KEY).keyring, KEY).written.counter).toBe(1);
  });

  it('a count that is not a whole number from 0, keys another key sealed, and text that is not a keyring are refused', () => {
    /* RED WHEN: a guessed count lets an older copy pass for a newer one. */
    for (const counter of [-1, 1.5, '3', null]) {
      expect(
        () => openKeyring(seal(JSON.stringify({ accounts: {}, counter }), KEY), KEY).keyring,
        String(counter)
      ).toThrow(KeyringDidNotOpen);
    }
    /* RED WHEN: keys sealed under another person's or another wallet's key are read. */
    expect(() => openKeyring(seal(JSON.stringify({ accounts: {} }), OTHER), KEY).keyring).toThrow(KeyringDidNotOpen);
    for (const text of ['[]', '"x"', '{"accounts":[]}', '{}']) {
      expect(() => openKeyring(seal(text, KEY), KEY).keyring, text).toThrow(KeyringDidNotOpen);
    }
  });

  it('what devices once believed of a roster is not written again', () => {
    const withOld = { ...aKeyring(), rostersBelieved: {} };
    const { written } = sealKeyring(withOld, KEY);
    /* RED WHEN: a field no longer kept is sealed into the saved keys again. */
    expect(written).not.toHaveProperty('rostersBelieved');
  });
});

describe('saved keys are read seat by seat as they open', () => {
  const malformed: readonly (readonly [string, unknown])[] = [
    ['not a record', 'sig_2'],
    ['a seat with no signing secret', { ...aSeat(), signingSecret: undefined }],
    ['a signer id that is not text', { ...aSeat(), signerId: 7 }],
    [
      'rights that are not flags',
      { ...aSeat(), rights: { mayRaise: 'yes', mayApprove: true, mayHold: true, everyVault: true, vaults: [] } }
    ],
    [
      'an inviter with no statement',
      { ...aSeat(), invitedBy: { committeeKey: { tag: 'schnorr', value: HEX('81') }, opening: openingOf('82') } }
    ],
    [
      'an invitation naming no role',
      {
        ...aSeat(),
        invited: {
          terms: { company: 'acc_B', invitation: HEX('0f'), person: 'usr_b', name: 'Ravi', role: 'boss' },
          signedBy: HEX('14'),
          signature: HEX('15')
        }
      }
    ],
    ['an opening with no wallet key', { ...aSeat(), opening: { ...openingOf('55'), walletKey: undefined } }],
    ['a seat number that is text', { ...aSeat(), seat: '2' }],
    ['a registry mark written as text', { ...aSeat(), registry: { leaf: HEX('63'), written: 'yes' } }]
  ];

  it.each(malformed)('opens every other seat, and keeps saved keys holding %s unread and named', (_shape, seat) => {
    const { keyring, unread } = openedWhole({ accounts: { acc_A: aSeat(), acc_B: seat } });
    /* RED WHEN: one malformed seat keeps every other company's seat from opening, or is opened as if it read. */
    expect(keyring.accounts).toEqual({ acc_A: aSeat() });
    expect(unreadNamesOf(unread)).toEqual([{ part: 'accounts', name: 'acc_B' }]);
    /* RED WHEN: a later write drops or rewrites the entry that did not read. */
    const again = sealKeyring(withPaidBy(keyring, LABEL), KEY, unread);
    expect(JSON.parse(unseal(again.sealed, KEY)).accounts.acc_B).toEqual(JSON.parse(JSON.stringify(seat)));
  });

  it('opens a whole seat field for field, every part it may carry kept, and a seat saved with no scope as it is', () => {
    const invited = {
      terms: {
        company: 'acc_A',
        invitation: HEX('0f'),
        person: 'usr_a',
        name: 'Priya',
        role: 'admin',
        vaults: [HEX('c1')],
        leaf: HEX('10'),
        invite: { address: HEX('c2'), salt: HEX('c3'), scope: HEX('c4'), threshold: '2' },
        proposal: HEX('c5'),
        replaces: { invitation: HEX('11'), signedBy: HEX('12'), signature: HEX('13') }
      },
      signedBy: HEX('14'),
      signature: HEX('15')
    };
    const seat = {
      ...aSeat(),
      rights: { mayRaise: true, mayApprove: true, mayHold: false, everyVault: false, vaults: [HEX('c1')] },
      invitedBy: {
        committeeKey: { tag: 'schnorr', value: HEX('81') },
        statement: anOwedEntry().signed.entry,
        opening: openingOf('82')
      },
      invited,
      seat: 2,
      registry: { leaf: HEX('63'), written: true, sent: { index: 4, at: 'now' } }
    };
    const { scope: _none, ...older } = aSeat();
    /* RED WHEN: opening drops or changes any part of a seat, or refuses one saved before seats carried a scope. */
    expect(openedFrom({ accounts: { acc_A: seat, acc_B: older } }).accounts).toEqual({ acc_A: seat, acc_B: older });
  });
});

describe('what of saved keys does not read is kept as it was', () => {
  const PARTS = [
    'accounts',
    'pendingSeats',
    'formerSeats',
    'creations',
    'creationsSetAside',
    'directoryEntriesOwed',
    'seatInvitationsKept',
    'roleChangesKept',
    'payeeJoinsKept',
    'pins'
  ] as const;
  const withOneBrokenEach = (): Record<string, unknown> => ({
    ...aKeyring(),
    ...Object.fromEntries(PARTS.map((part) => [part, { ...(aKeyring()[part] ?? {}), broken: 'not one' }])),
    paidBy: 'not a list',
    laterField: { kept: true }
  });

  it('opens every entry that reads in every part, and names each one that does not', () => {
    const { keyring, unread } = openedWhole(withOneBrokenEach());
    /* RED WHEN: an entry of any part that does not read is opened, dropped unnamed, or stops the rest opening. */
    expect(keyring.accounts).toEqual(aKeyring().accounts);
    expect(keyring.creations).toEqual(aKeyring().creations);
    expect(keyring.directoryEntriesOwed).toEqual(aKeyring().directoryEntriesOwed);
    const byPart = (a: { part: string }, b: { part: string }) => a.part.localeCompare(b.part);
    expect([...unreadNamesOf(unread)].sort(byPart)).toEqual(
      [
        ...PARTS.map((part) => ({ part, name: 'broken' })),
        { part: 'paidBy', name: null },
        { part: 'laterField', name: null }
      ].sort(byPart)
    );
  });

  it('writes every part that did not read back exactly as it was, through every later write', () => {
    const first = openedWhole(withOneBrokenEach());
    const written = sealKeyring(withNewSeat(first.keyring, 'acc_C', aSeat()), KEY, first.unread);
    const second = openKeyring(written.sealed, KEY);
    const again = JSON.parse(unseal(sealKeyring(second.keyring, KEY, second.unread).sealed, KEY));
    /* RED WHEN: a write drops, rewrites or moves any entry or part that did not read. */
    for (const part of PARTS) expect(again[part].broken, part).toBe('not one');
    expect(again.paidBy).toBe('not a list');
    expect(again.laterField).toEqual({ kept: true });
    expect(second.keyring.accounts.acc_C).toEqual(aSeat());
  });

  it('refuses, by name and sealing nothing, a write over an entry kept unread', () => {
    const { keyring, unread } = openedWhole({ accounts: { acc_A: aSeat(), acc_B: 'not one' } });
    /* RED WHEN: a new seat is written over the entry that did not read, losing it. */
    expect(() => sealKeyring(withNewSeat(keyring, 'acc_B', aSeat()), KEY, unread)).toThrow(KeyringNotSealed);
    expect(() => sealKeyring(withNewSeat(keyring, 'acc_B', aSeat()), KEY, unread)).toThrow(/accounts acc_B/u);
  });

  it('lets a pin made again take the place of a pin that did not read, and only then drops it', () => {
    const account = '6d'.repeat(32);
    const { keyring, unread } = openedWhole({ accounts: { acc_A: aSeat() }, pins: { [LABEL]: 'not one' } });
    /* RED WHEN: a company whose pin did not read can never be pinned again, locking its person out of it. */
    const pinned = sealKeyring(withPin(keyring, LABEL, account, 'restored', 'now'), KEY, unread);
    expect(JSON.parse(unseal(pinned.sealed, KEY)).pins[LABEL]).toMatchObject({ account, from: 'restored' });
    expect(unreadNamesOf(pinned.unread)).toEqual([]);
    /* RED WHEN: a write that pins nothing drops the pin that did not read. */
    const other = sealKeyring(withPaidBy(keyring, LABEL), KEY, unread);
    expect(JSON.parse(unseal(other.sealed, KEY)).pins[LABEL]).toBe('not one');
    expect(unreadNamesOf(other.unread)).toEqual([{ part: 'pins', name: LABEL }]);
  });

  it('refuses, by name and sealing nothing, a write holding an entry that would not read back', () => {
    const notACount = { ...aSeat(), seat: Number.NaN };
    /* RED WHEN: an entry that would not open as written is sealed, to be found unread at the next open. */
    expect(() => sealKeyring(withNewSeat(aKeyring(), 'acc_B', notACount), KEY)).toThrow(KeyringNotSealed);
    expect(() => sealKeyring(withNewSeat(aKeyring(), 'acc_B', notACount), KEY)).toThrow(/accounts acc_B/u);
  });
});

describe('the parts of saved keys that open nothing', () => {
  it('lists the creations, the companies that pay, the owed entries and the sealed seats, with no secret anywhere in them', () => {
    const meta = metadataOf({ ...aKeyring(), counter: 5 });
    expect(meta.counter).toBe(5);
    expect(Object.keys(meta.creations)).toEqual(['acc_A']);
    expect(meta.creations['acc_A']!.request.founding.seat.leaf).toBe(HEX('63'));
    expect(meta.paidBy).toEqual([`co_${'b'.repeat(64)}`]);
    expect(meta.pendingSeats).toEqual([{ accountId: 'acc_B', signingPublicKey: HEX('71') }]);
    expect(meta.directoryEntriesOwed['acc_A']!.person).toBe('usr_a');
    /* RED WHEN: a seat's secret, blinding, scope or opening reaches what a page may list. */
    const names = keysIn(meta);
    for (const secret of [
      'accounts',
      'signingSecret',
      'wrappingSecret',
      'blinding',
      'scope',
      'opening',
      'secret',
      'salt'
    ]) {
      expect(names, secret).not.toContain(secret);
    }
    /* RED WHEN: no secret value appears under some other name. */
    const text = JSON.stringify(meta);
    for (const value of [
      HEX('11'),
      HEX('22'),
      HEX('33'),
      HEX('44'),
      HEX('55'),
      HEX('72'),
      HEX('73'),
      HEX('74'),
      HEX('82')
    ]) {
      expect(text.includes(value), value).toBe(false);
    }
  });

  it('a field added to a creation later stays out until it is listed as one that may be shown', () => {
    const k = aKeyring();
    const more = { ...aCreation('acc_A'), seatSecret: HEX('99') };
    const withMore = { ...k, creations: { acc_A: more } };
    /* RED WHEN: what may be shown is made by removing what may not, so a new field is shown unread. */
    expect(JSON.stringify(metadataOf(withMore))).not.toContain(HEX('99'));
  });

  it('a field added at any depth of a creation or an owed entry stays out, and what may be shown still is', () => {
    const EXTRA = HEX('5e');
    /** The same value with an `extra` field added to every object at every depth, arrays included. */
    const withExtra = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(withExtra);
      if (typeof v !== 'object' || v === null) return v;
      return { ...Object.fromEntries(Object.entries(v).map(([key, x]) => [key, withExtra(x)])), extra: EXTRA };
    };
    const creation = {
      ...aCreation('acc_A'),
      deploy: { account: HEX('c0'), tx: 'REVQ', builtAt: 1 },
      signed: [{ tx: 'U0lH', signature: { tag: 'schnorr', value: HEX('0a') }, builtAt: 2 }]
    };
    const { opening: _held, ...shown } = anOwedEntry();
    const owed = {
      ...shown,
      invited: {
        terms: {
          company: 'acc_A',
          invitation: HEX('0f'),
          person: 'usr_a',
          name: 'Priya',
          role: 'admin',
          leaf: HEX('10'),
          replaces: { invitation: HEX('11'), signedBy: HEX('12'), signature: HEX('13') }
        },
        signedBy: HEX('14'),
        signature: HEX('15')
      }
    };
    const meta = metadataOf(
      openedFrom({
        accounts: {},
        creations: { acc_A: withExtra(creation) },
        directoryEntriesOwed: { acc_A: withExtra(owed) }
      })
    );
    /* RED WHEN: a field inside a creation or an owed entry, at any depth, reaches what a page may list unread. */
    expect(JSON.stringify(meta)).not.toContain(EXTRA);
    expect(keysIn(meta)).not.toContain('extra');
    /* RED WHEN: filtering drops what a page lists and acts on. */
    expect(meta.creations['acc_A']).toEqual(creation);
    expect(meta.directoryEntriesOwed['acc_A']).toEqual(owed);
  });
});

describe('a malformed entry of what a page may list', () => {
  it('is left out of what a page lists, beside the entries that read, and the saved keys still open', () => {
    const { start: _gone, ...noStart } = aCreation('acc_B').request.founding;
    const broken = { ...aCreation('acc_B'), request: { ...aCreation('acc_B').request, founding: noStart } };
    const k = openedFrom({
      accounts: { acc_A: aSeat() },
      creations: { acc_A: aCreation('acc_A'), acc_B: broken },
      directoryEntriesOwed: { acc_A: anOwedEntry(), acc_B: { ...anOwedEntry(), company: 'acc_B' } }
    });
    /* RED WHEN: a creation or an owed entry missing a part, or with a part of the wrong kind, reaches a page. */
    expect(Object.keys(metadataOf(k).creations)).toEqual(['acc_A']);
    expect(Object.keys(metadataOf(k).directoryEntriesOwed)).toEqual(['acc_A']);
    const again = metadataFrom({ ...metadataOf(k), creations: { ...metadataOf(k).creations, acc_B: broken } });
    expect(Object.keys(again.creations)).toEqual(['acc_A']);
  });

  it("reads a creation's request by the rules the service makes a company by, and leaves out one it would refuse", () => {
    const request = aCreation('acc_B').request;
    const founding = { ...request.founding, start: { payKeyCommitment: 'not a commitment' } };
    const refused = { ...aCreation('acc_B'), request: { ...request, founding } };
    expect(MADE_ON_THE_DEVICE.safeParse(aCreation('acc_A').request).success).toBe(true);
    const k = openedFrom({ accounts: {}, creations: { acc_A: aCreation('acc_A'), acc_B: refused } });
    /* RED WHEN: the device keeps a request by a looser shape of its own than the one the service checks. */
    expect(Object.keys(metadataOf(k).creations)).toEqual(['acc_A']);
  });
});

describe('what an action changes in saved keys', () => {
  it('keeps, reads and drops a creation, and holds a new seat but never writes over one', () => {
    const k: Keyring = { accounts: {} };
    const kept = withCreation(k, aCreation('acc_C'));
    expect(creationIn(kept, 'acc_C')?.accountId).toBe('acc_C');
    expect(creationIn(withCreation(k, { ...aCreation('acc_C'), setAside: true }), 'acc_C')).toBeUndefined();
    expect(creationIn(withoutCreation(kept, 'acc_C'), 'acc_C')).toBeUndefined();
    const seated = withNewSeat(k, 'acc_C', aSeat());
    expect(seated.accounts['acc_C']?.signingSecret).toBe(HEX('11'));
    /* RED WHEN: a seat is written over the only copy of another seat's secrets for the same company. */
    expect(() => withNewSeat(seated, 'acc_C', { ...aSeat(), signingSecret: HEX('99') })).toThrow();
  });

  it('keeps a seat before its leaf is published under its signing public key, again without change, and never over another', () => {
    const pending: PendingSeat = {
      accountId: 'acc_C',
      signingPublicKey: signingPublicKeyOf(HEX('11')).toUpperCase(),
      signingSecret: HEX('11'),
      wrappingSecret: HEX('22'),
      blinding: HEX('33'),
      scope: HEX('44'),
      seat: 2
    };
    const k: Keyring = { accounts: {} };
    const kept = withPendingSeat(k, pending);
    const key = signingPublicKeyOf(HEX('11')).toLowerCase();
    expect(kept.pendingSeats).toEqual({ [key]: pending });
    /* RED WHEN: the same seat kept again is refused or changes the saved keys. */
    expect(withPendingSeat(kept, pending)).toBe(kept);
    /* RED WHEN: another seat is written over a seat kept under the same key, the only copy of a leaf maybe published. */
    expect(() => withPendingSeat(kept, { ...pending, blinding: HEX('99') })).toThrow(/not written over/u);
  });

  it('lists a company that pays this person once, beside every company listed before, and lists nothing that is not a company', () => {
    const A = labelOf(`co_${'a'.repeat(64)}`);
    const B = labelOf(`co_${'b'.repeat(64)}`);
    const k: Keyring = { accounts: {}, paidBy: [A, 'kept as it was'] };
    const listed = withPaidBy(k, B);
    /* RED WHEN: listing a company drops or reorders one listed before. */
    expect(listed.paidBy).toEqual([A, 'kept as it was', B]);
    /* RED WHEN: a company already listed is listed twice, or listing it again writes new saved keys. */
    expect(withPaidBy(listed, B)).toBe(listed);
    expect(withPaidBy({ accounts: {} }, A).paidBy).toEqual([A]);
    /* RED WHEN: something that is not a company's label is listed as a company that pays you. */
    expect(() => Reflect.apply(withPaidBy, undefined, [k, 'acc_1'])).toThrow(/not a company/u);
  });

  it('keeps a join as a payee under its invitation, again without change, never over another, and never for the page', () => {
    const A = `co_${'a'.repeat(64)}`;
    const kept = withPayeeJoinKept({ accounts: {} }, 'inv_1', { company: A, address: 'mn_shield-addr_one' });
    expect(kept.payeeJoinsKept).toEqual({ inv_1: { company: A, address: 'mn_shield-addr_one' } });
    /* RED WHEN: the same join kept again is refused or changes the saved keys. */
    expect(withPayeeJoinKept(kept, 'inv_1', { company: A, address: 'mn_shield-addr_one' })).toBe(kept);
    /* RED WHEN: another join is written over one kept under the same invitation, whose code may have been handed over. */
    expect(() => withPayeeJoinKept(kept, 'inv_1', { company: A, address: 'mn_shield-addr_two' })).toThrow(
      /not written over/u
    );
    /* RED WHEN: the address a join was paid at reaches what the page is shown of the saved keys. */
    expect(JSON.stringify(metadataOf(kept))).not.toContain('mn_shield-addr_one');
  });
});

describe('WHAT A WALLET READS FROM SAVED KEYS FOR A PAGE HOLDS NO SECRET', () => {
  const wrappingPublic = toHex(x25519.getPublicKey(fromHex(HEX('22'))));
  const viewingKey = toHex(randomBytes(32));
  const served = (over: Partial<ServedKeys> = {}): ServedKeys => ({
    accountId: 'acc_A',
    inboxPublicKey: inboxPublicKey(viewingKey, 'acc_A'),
    wrappedKeys: [{ signerId: 'sig_1', ...wrapKey(viewingKey, wrappingPublic) }],
    ...over
  });

  it("gives each seat's public halves and scope, and none of its secrets", () => {
    const seats = seatsOf(aKeyring());
    expect(seats).toEqual({
      acc_A: {
        signerId: 'sig_1',
        signingPublicKey: signingPublicKeyOf(HEX('11')).toLowerCase(),
        wrappingPublicKey: wrappingPublic,
        scope: HEX('44')
      }
    });
    /* RED WHEN: a seat's signing secret, wrapping secret or blinding is in what a page is given. */
    for (const secret of [HEX('11'), HEX('22'), HEX('33'), HEX('55')])
      expect(JSON.stringify(seats)).not.toContain(secret);
  });

  it("opens a company's viewing key only when it makes the company's inbox public key", () => {
    expect(servedKeysOpenedFrom(aKeyring(), [served()])).toEqual({ acc_A: viewingKey });
    /* RED WHEN: anything else wrapped to the seat is opened for the page: here a key whose inbox key the page made up. */
    const other = toHex(randomBytes(32));
    expect(
      servedKeysOpenedFrom(aKeyring(), [
        served({ wrappedKeys: [{ signerId: 'sig_1', ...wrapKey(other, wrappingPublic) }] })
      ])
    ).toEqual({});
    /* RED WHEN: a key is opened for a company this keyring holds no seat on, or for another seat's copy. */
    expect(servedKeysOpenedFrom(aKeyring(), [served({ accountId: 'acc_Z' })])).toEqual({});
    expect(
      servedKeysOpenedFrom(aKeyring(), [served({ wrappedKeys: [{ ...served().wrappedKeys[0]!, signerId: 'sig_2' }] })])
    ).toEqual({});
  });

  it("makes a page's asked changes to creations only where the saved keys agree, touching no seat", () => {
    const k = {
      ...aKeyring(),
      creations: {
        acc_A: aCreation('acc_A'),
        acc_S: {
          ...aCreation('acc_S'),
          deploy: { account: accountAddressFrom(HEX('c0')), tx: 'DEPLOY' },
          signed: [{ tx: 'x', signature: { tag: 'schnorr', value: HEX('aa') } }]
        }
      }
    };
    /* RED WHEN: a creation with nothing signed for it is not dropped as asked. */
    expect(tidiedWith(k, [{ record: 'acc_A', what: 'forget' }]).creations?.['acc_A']).toBeUndefined();
    /* RED WHEN: a creation something was signed for is dropped, so a deploy that may still land is forgotten. */
    expect(tidiedWith(k, [{ record: 'acc_S', what: 'forget' }])).toBe(k);
    /* RED WHEN: setting one aside loses its keys, its account or a seat, or still keeps the transactions it built. */
    const aside = tidiedWith(k, [{ record: 'acc_S', what: 'aside' }]);
    expect(aside.creations?.['acc_S']).toEqual({
      ...k.creations.acc_S,
      deploy: null,
      signed: null,
      account: HEX('c0'),
      setAside: true
    });
    /* RED WHEN: one set aside is dropped as never signed, and its account with it. */
    expect(tidiedWith(aside, [{ record: 'acc_S', what: 'forget' }])).toBe(aside);
    expect(aside.accounts).toEqual(k.accounts);
    expect(tidiedWith(k, [{ record: 'acc_none', what: 'aside' }])).toBe(k);
  });

  it('is read again on the page through the same allow-list, whatever a wallet answered', () => {
    const answered = {
      ...metadataOf(aKeyring()),
      accounts: { acc_A: aSeat() },
      creations: { acc_A: { ...aCreation('acc_A'), signingSecret: HEX('11') } }
    };
    const read = metadataFrom(answered);
    /* RED WHEN: a field the allow-list does not name, a seat's secret say, reaches the page's memory. */
    expect(JSON.stringify(read)).not.toContain(HEX('11'));
    expect(read.creations['acc_A']?.label).toBe(aCreation('acc_A').label);
  });
});
