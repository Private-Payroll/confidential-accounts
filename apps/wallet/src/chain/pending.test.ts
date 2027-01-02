// @vitest-environment jsdom
/** The record of a payment on its way: sealed before it is sent, changed only as its ends allow, and holding a second one back. */
import { newSecret } from 'midnight-identity';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aBrowserWith } from '../testing/open-wallet.js';
import { allKept, aSecondTab, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import { letGoOfUnread, openSendsFrom, readSends, sendRecordsFor, understoodSend } from './pending.js';
import {
  askedOf,
  type AtThePress,
  isAskedAbout,
  isToCheck,
  madeAgainSince,
  type PendingOutcome,
  type PendingSend,
  recordOf,
  type SendDraft,
  sendsIn
} from './send-record.js';

const DAY_MS = 86_400_000;
const PAYEE = 'mn_addr_stagenet1recipient';
const PAYMENT = { recipientBech32: PAYEE, stars: 25_000_000n };
const SENT = { name: 'sent', at: 1 } as const;
const FAILED = { name: 'failed', at: 1, reason: 'the chain said no' } as const;
const REFUSED = { name: 'failed', at: 1, reason: 'the node said no', atTheDoor: true } as const;
const UNSEEN = { name: 'sent', at: 2, unseen: true } as const;
const NEVER = { name: 'never', at: 3 } as const;
const UNCONFIRMED = { name: 'unconfirmed', at: 4 } as const;
const LET_GO = { name: 'let-go', at: 5 } as const;
const NONE: AtThePress = new Map();

const draft = (key = 'aa11', over: Partial<SendDraft> = {}): SendDraft => ({
  identifiers: [key, `${key}-b`],
  kind: 'unshielded',
  ...PAYMENT,
  feeSpecks: 681_461_485_385_268n,
  ttlAt: Date.now() + 60 * 60 * 1000,
  parts: [1],
  feeSpent: ['7'],
  fromBlock: '1200',
  ...over
});

const secret = newSecret();
const id = walletIdOf(secret);
const records = sendRecordsFor(secret, 3);
const kept = async () => (await readSends(secret)).records;
const keysKept = async () => (await kept()).map((r) => r.key);

let browser: TestBrowser;
beforeEach(async () => {
  vi.restoreAllMocks();
  browser = await aBrowserWith(secret);
});

interface RawSend {
  readonly key: IDBValidKey;
  readonly row: Readonly<Record<string, unknown>>;
}
/** The rows of payments as the browser holds them, read past the store. */
async function rawSends(): Promise<readonly RawSend[]> {
  const keys = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
  const rows = await browser.raw<RawSend['row'][]>('midnight-wallet', 'records', 'readonly', (s) => s.getAll());
  return keys.flatMap((key, i) =>
    Array.isArray(key) && key[1] === WalletKinds.sends.name ? [{ key, row: rows[i] ?? {} }] : []
  );
}
/** Changes the one payment's row past the store, and loads the page again with the wallet open. */
async function rawSendEdited(over: Readonly<Record<string, unknown>>): Promise<void> {
  const [only] = await rawSends();
  if (only === undefined) throw new Error('no payment is kept');
  await browser.raw('midnight-wallet', 'records', 'readwrite', (s) => s.put({ ...only.row, ...over }, only.key));
  await loadedAgain(browser);
  await walletStore().openRoot(id);
}

describe('the record of a payment', () => {
  it('is read back exact, belongs to one wallet, and says nothing to who holds the device', async () => {
    await records.write(draft(), NONE);
    const [record] = await kept();
    expect(record).toMatchObject({ key: 'aa11', identifiers: ['aa11', 'aa11-b'], account: 3, stars: '25000000' });
    expect(record?.outcome).toBeNull();
    const theirs = newSecret();
    await walletStore().openRoot(await aWalletHere({ secret: theirs }));
    expect(await readSends(theirs)).toEqual({ records: [], unread: [] });
    // RED WHEN: the payee, the amount or the transaction can be read without the wallet's key.
    const all = await allKept(browser);
    for (const told of [PAYEE, '25000000', 'aa11']) expect(all).not.toContain(told);
  });

  it('is kept for one day past the hour of its payment, said at every write', async () => {
    const ttlAt = Date.now() + 60 * 60 * 1000;
    const until = Math.ceil((ttlAt + DAY_MS) / DAY_MS) * DAY_MS;
    await records.write(draft('aa11', { ttlAt }), NONE);
    expect((await rawSends())[0]?.row['until']).toBe(until);
    await records.settle('aa11', SENT);
    await understoodSend(secret, 'aa11');
    expect((await rawSends())[0]?.row['until']).toBe(until);
  });

  it('is settled once, and Understood marks it and leaves it there', async () => {
    await records.write(draft(), NONE);
    await understoodSend(secret, 'aa11');
    // RED WHEN: a payment with no outcome can be hidden.
    expect((await kept())[0]?.understood).toBe(false);
    await records.settle('aa11', SENT);
    await records.settle('aa11', FAILED);
    expect((await kept())[0]?.outcome).toEqual(SENT);
    await understoodSend(secret, 'aa11');
    expect((await kept())[0]).toMatchObject({ understood: true, outcome: SENT });
  });

  it('is dropped by the next payment once settled, understood and past its day, and never before all three', async () => {
    const old = Date.now() - 3 * DAY_MS;
    for (const key of ['over', 'unseen', 'open'])
      await records.write(draft(key, { ttlAt: old, recipientBech32: key }), NONE);
    await records.write(draft('young', { recipientBech32: 'young' }), NONE);
    for (const key of ['over', 'unseen', 'young']) await records.settle(key, SENT);
    for (const key of ['over', 'open', 'young']) await understoodSend(secret, key);
    const [open] = (await kept()).filter((r) => r.key === 'open');
    const row = { kind: WalletKinds.sends, sub: ['open'], value: { ...open, understood: true }, until: old };
    await walletStore()
      .of(id)
      .change([row], () => ({ put: [row], answer: undefined }));
    await records.write(draft('next'), NONE);
    // RED WHEN: time alone takes away a payment the chain has not settled, or one nobody has seen the end of.
    expect((await keysKept()).sort()).toEqual(['next', 'open', 'unseen', 'young']);
  });

  it('is refused for a payment the chain could never be asked about', async () => {
    await expect(records.write(draft('x', { identifiers: [] }), NONE)).rejects.toThrow(/no identifier/u);
    expect(await kept()).toEqual([]);
  });
});

describe('a record as this version of the wallet writes it', () => {
  /** Kept as text: a payment may be on its way in somebody's browser on the day a later version is loaded. */
  const WRITTEN = `{
    "key": "aa11", "identifiers": ["aa11", "aa11-b"], "account": 3, "kind": "unshielded",
    "recipientBech32": "mn_addr_stagenet1recipient", "stars": "25000000", "feeSpecks": "681461485385268",
    "submittedAt": 1798500000000, "ttlAt": 1798503600000, "outcome": null, "understood": false
  }`;
  /** The same, with the part its money sits in, the DUST its fee is paid from and the block it was made at. */
  const WRITTEN_NOW = WRITTEN.replace(
    '"outcome"',
    '"parts": [1], "feeSpent": ["77"], "fromBlock": "9", "again": [], "outcome"'
  );

  it.each([
    ['without its fee and its block', WRITTEN],
    ['with them', WRITTEN_NOW]
  ])('is still read %s, and still stops the same payment', async (_, written) => {
    const value: unknown = JSON.parse(written);
    const row = { kind: WalletKinds.sends, sub: ['aa11'], value, until: 1_798_590_000_000 };
    await walletStore()
      .of(id)
      .change([row], () => ({ put: [row], answer: undefined }));
    // RED WHEN: a field added later is asked for, so a whole record reads as damaged and stops every payment.
    expect(await readSends(secret)).toEqual({ records: [value], unread: [] });
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
  });

  it('holds these fields and no other', async () => {
    await records.write(draft(), NONE);
    const wrote: unknown = JSON.parse(WRITTEN_NOW);
    expect(Object.keys((await kept())[0] ?? {}).sort()).toEqual(Object.keys(wrote ?? {}).sort());
  });
});

describe('the same payment, to one person for one amount', () => {
  it('is refused at the press and at the write while it has no outcome, and another one is not', async () => {
    await records.write(draft(), NONE);
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
    await expect(records.write(draft('bb22'), new Map([['aa11', null]]))).rejects.toMatchObject({ code: 'on-its-way' });
    expect(await keysKept()).toEqual(['aa11']);
    expect(await records.atThePress({ ...PAYMENT, stars: 25_000_001n })).toEqual(NONE);
    expect(await records.atThePress({ ...PAYMENT, recipientBech32: 'mn_addr_stagenet1other' })).toEqual(NONE);
  });

  it('may be made again once the first ended before the press', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', SENT);
    const before = await records.atThePress(PAYMENT);
    expect([...before.keys()]).toEqual(['aa11']);
    await records.write(draft('bb22'), before);
    expect(await kept()).toHaveLength(2);
  });

  it('stops at one that left and landed after the press, understood or not, and not at one that failed', async () => {
    const before = await records.atThePress(PAYMENT);
    await records.write(draft('failed'), before);
    await records.settle('failed', FAILED);
    await records.write(draft('landed'), before);
    await records.settle('landed', SENT);
    await understoodSend(secret, 'landed');
    // RED WHEN: an old confirm screen pays again what another tab paid and the person has already seen.
    await expect(records.write(draft('second'), before)).rejects.toMatchObject({ code: 'already-sent' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2 * 60 * 60 * 1000);
    await expect(records.write(draft('second'), before)).rejects.toMatchObject({ code: 'already-sent' });
    expect((await keysKept()).sort()).toEqual(['failed', 'landed']);
  });

  it('written from two tabs at once is written once', async () => {
    const tab = await aSecondTab(browser, secret);
    const theirs = tab.sendRecordsFor(secret, 0);
    const [here, there] = [await records.atThePress(PAYMENT), await theirs.atThePress(PAYMENT)];
    const both = await Promise.allSettled([records.write(draft('here'), here), theirs.write(draft('there'), there)]);
    // RED WHEN: the look is made outside the transaction that writes, so both tabs find nothing.
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'on-its-way' } });
    expect(await kept()).toHaveLength(1);
    tab.store.close();
  });

  it('is still refused in a wallet kept here again after its site data was cleared', async () => {
    await records.write(draft(), NONE);
    await browser.clearSiteData();
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'gone' });
    await walletStore().landWallet({ root: secret, arrived: 'made', seen: [] });
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
  });
});

describe('a record that cannot be opened', () => {
  it('stops every payment until the person lets it go by the name it is stored under', async () => {
    await records.write(draft(), NONE);
    await rawSendEdited({ value: { iv: new Uint8Array(12), sealed: new Uint8Array(40) } });
    const other = { ...PAYMENT, recipientBech32: 'mn_addr_stagenet1other' };
    // RED WHEN: a row that does not open reads as none.
    await expect(records.atThePress(other)).rejects.toMatchObject({ code: 'unread' });
    await expect(records.write(draft('bb22', other), NONE)).rejects.toMatchObject({ code: 'unread' });
    const { unread } = await readSends(secret);
    expect(unread).toMatchObject([{ newer: false }]);
    if (unread[0] === undefined) throw new Error('nothing to let go');
    await letGoOfUnread(secret, unread[0].stored);
    expect(await records.atThePress(other)).toEqual(NONE);
    expect(await rawSends()).toEqual([]);
  });

  it('stays when a newer wallet wrote it, and says to reload', async () => {
    await records.write(draft(), NONE);
    await rawSendEdited({ v: 99 });
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'newer' });
    const [row] = (await readSends(secret)).unread;
    expect(row?.newer).toBe(true);
    await expect(letGoOfUnread(secret, row?.stored ?? never())).rejects.toMatchObject({ code: 'newer' });
    expect(await rawSends()).toHaveLength(1);
  });

  it('is not let go when it is a payment that opens', async () => {
    await records.write(draft(), NONE);
    const [found] = await walletStore()
      .of(id)
      .read([{ kind: WalletKinds.sends, under: [] }]);
    await letGoOfUnread(secret, found?.[0]?.sub ?? never());
    expect(await keysKept()).toEqual(['aa11']);
  });
});

function never(): never {
  throw new Error('no row was found');
}

describe('how the end of a payment may change', () => {
  const after = async (...ends: readonly (PendingOutcome | 'understood')[]) => {
    await records.write(draft(), NONE);
    for (const end of ends) await (end === 'understood' ? understoodSend(secret, 'aa11') : records.settle('aa11', end));
    return (await kept())[0];
  };

  it.each([
    ['one the node called final, by a failure', [UNSEEN, FAILED], FAILED],
    ['one the node called final, by its landing', [UNSEEN, SENT], SENT],
    ['one that never went through, by its landing', [NEVER, SENT], { ...SENT, overrules: true }],
    ['one not confirmed, by its landing', [UNCONFIRMED, SENT], SENT],
    ['one not confirmed, by the person', [UNCONFIRMED, LET_GO], LET_GO],
    ['one the person let go, by its landing', [UNCONFIRMED, LET_GO, SENT], { ...SENT, overrules: true }],
    ['one the person let go, by a failure', [UNCONFIRMED, LET_GO, FAILED], FAILED]
  ])('%s', async (_, ends, last) => {
    /* RED WHEN: what the chain itself says no longer takes the place of what was only concluded. */
    expect((await after(...ends))?.outcome).toEqual(last);
  });

  it.each([
    ['the chain said it landed', SENT, [FAILED, NEVER, UNCONFIRMED, LET_GO, UNSEEN]],
    ['the network refused it', FAILED, [SENT, NEVER, UNCONFIRMED, LET_GO, UNSEEN]],
    ['the node called it final', UNSEEN, [NEVER, UNCONFIRMED, LET_GO]],
    ['it never went through', NEVER, [UNCONFIRMED, LET_GO, UNSEEN]]
  ])('is not changed by a lesser word once %s', async (_, end, later) => {
    /* RED WHEN: a second tab, or a late press, writes over an end that says more. */
    expect((await after(end, ...later))?.outcome).toEqual(end);
  });

  it('shows one the person had understood once more when it is told otherwise, and not when it is told the same', async () => {
    /* RED WHEN: a person who was told that a payment never went through is never told that it did. */
    expect(await after(NEVER, 'understood', SENT)).toMatchObject({ understood: false, outcome: { overrules: true } });
    await records.write(draft('bb22', { recipientBech32: 'other' }), NONE);
    await records.settle('bb22', UNSEEN);
    await understoodSend(secret, 'bb22');
    await records.settle('bb22', SENT);
    expect((await kept()).find(({ key }) => key === 'bb22')).toMatchObject({ understood: true, outcome: SENT });
  });

  it('keeps one not confirmed on the screen, where the only button is that it may be paid again', async () => {
    /* RED WHEN: Understood hides it, and the same payment is then refused with nothing left to press. */
    expect((await after(UNCONFIRMED, 'understood'))?.understood).toBe(false);
  });

  it('has its DUST looked for from its own block until it has an end, and no longer', async () => {
    const lookedFor = () => openSendsFrom(id).get(3);
    await records.write(draft('aa11', { fromBlock: '40' }), NONE);
    await vi.waitFor(() => expect(lookedFor()).toBe(40n));
    await records.settle('aa11', UNCONFIRMED);
    /* RED WHEN: a card nobody answers makes each pass over the DUST longer than the last, for weeks. */
    await vi.waitFor(() => expect(lookedFor()).toBeUndefined());
  });
});

describe('the same payment, after each end of the first', () => {
  const PASSES: readonly (readonly [string, readonly PendingOutcome[]])[] = [
    ['the chain refused it', [FAILED]],
    ['it never went through', [NEVER]],
    ['the person let it go', [UNCONFIRMED, LET_GO]]
  ];

  it.each(PASSES)('may be made again, from an older press too, once %s', async (_, ends) => {
    const older = await records.atThePress(PAYMENT);
    await records.write(draft(), older);
    for (const end of ends) await records.settle('aa11', end);
    /* RED WHEN: a person whose money is still here can never pay with it again. */
    await records.write(draft('bb22'), older);
    expect((await keysKept()).sort()).toEqual(['aa11', 'bb22']);
  });

  it('is refused while the first is not confirmed, at the press and at the write', async () => {
    const older = await records.atThePress(PAYMENT);
    await records.write(draft(), older);
    await records.settle('aa11', UNCONFIRMED);
    /* RED WHEN: silence alone frees a person to pay twice. */
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'not-confirmed' });
    await expect(records.write(draft('bb22'), older)).rejects.toMatchObject({ code: 'not-confirmed' });
  });

  it('is refused from an older press once the node called the first final, and allowed from a new one', async () => {
    const older = await records.atThePress(PAYMENT);
    await records.write(draft(), older);
    await records.settle('aa11', UNSEEN);
    await expect(records.write(draft('bb22'), older)).rejects.toMatchObject({ code: 'already-sent' });
    await records.write(draft('bb22'), await records.atThePress(PAYMENT));
    expect(await keysKept()).toHaveLength(2);
  });

  it.each([
    ['told as never gone through', [NEVER]],
    ['let go', [UNCONFIRMED, LET_GO]]
  ])('is refused once the first, %s, has landed after all, until the person has seen that', async (_, ends) => {
    await records.write(draft(), NONE);
    for (const end of ends) await records.settle('aa11', end);
    const pressed = await records.atThePress(PAYMENT);
    const tab = await aSecondTab(browser, secret);
    await tab.sendRecordsFor(secret, 3).settle('aa11', SENT);
    /* RED WHEN: another tab hears of the landing as the second is confirmed and proved, and the second leaves. */
    await expect(records.write(draft('bb22'), pressed)).rejects.toMatchObject({ code: 'landed-after-all' });
    /* RED WHEN: a press just after the landing pays again, the card that says so still unseen. */
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'landed-after-all' });
    await understoodSend(secret, 'aa11');
    await records.write(draft('bb22'), await records.atThePress(PAYMENT));
    expect(await keysKept()).toHaveLength(2);
    tab.store.close();
  });

  it('may be made again where an earlier version of the wallet had hidden the first', async () => {
    await records.write(draft(), NONE);
    const [first] = await kept();
    const value = { ...first, outcome: UNCONFIRMED, understood: true };
    const row = { kind: WalletKinds.sends, sub: ['aa11'], value, until: Date.now() + DAY_MS };
    await walletStore()
      .of(id)
      .change([row], () => ({ put: [row], answer: undefined }));
    /* RED WHEN: a person who had pressed Understood before is refused with nothing on the screen to press. */
    expect([...(await records.atThePress(PAYMENT)).keys()]).toEqual(['aa11']);
  });

  it('let go in one tab as the other hears that it landed, ends as landed in either order', async () => {
    const tab = await aSecondTab(browser, secret);
    const theirs = tab.sendRecordsFor(secret, 3);
    await records.write(draft(), NONE);
    await records.settle('aa11', UNCONFIRMED);
    await Promise.all([records.settle('aa11', LET_GO), theirs.settle('aa11', SENT)]);
    expect((await kept())[0]?.outcome).toMatchObject(SENT);
    await records.write(draft('bb22', { recipientBech32: 'other' }), NONE);
    await records.settle('bb22', UNCONFIRMED);
    await Promise.all([theirs.settle('bb22', SENT), records.settle('bb22', LET_GO)]);
    /* RED WHEN: the later write wins, and a payment that landed is offered once more. */
    expect((await kept()).find(({ key }) => key === 'bb22')?.outcome).toMatchObject(SENT);
    tab.store.close();
  });
});

/** Every end a payment can have, and whether it still travels to another device once the person has seen it. */
const ENDS: Readonly<Record<PendingOutcome['name'], readonly PendingOutcome[]>> = {
  sent: [SENT, UNSEEN, { ...SENT, overrules: true }, { ...UNSEEN, overrules: true }],
  failed: [FAILED, REFUSED],
  never: [NEVER],
  unconfirmed: [UNCONFIRMED, { ...UNCONFIRMED, feeGone: true }],
  'let-go': [LET_GO]
};

describe('what the store says of a payment and what the wallet says of it', () => {
  const { isReadable, leaves } = WalletKinds.sends;
  const goes = (record: object): boolean => leaves.what(record) !== undefined;
  const each = [null, ...Object.values(ENDS).flat()].flatMap((outcome) =>
    [false, true].map((understood) => ({ ...recordOf(draft(), 0), outcome, understood }))
  );

  it.each(each)('agree on $outcome, seen: $understood', async (record) => {
    await records.write(draft(), NONE);
    /* RED WHEN: a payment whose end this wallet still asks for stays behind, and the new device makes it again. */
    if (isAskedAbout(record)) expect(goes(record)).toBe(true);
    /* RED WHEN: a new end is over for the wallet and not for the store. Two are asked about no more and still go. */
    const { outcome, understood } = record;
    const isToldOtherwise = outcome?.name === 'sent' && outcome.overrules === true && !understood;
    expect(goes(record)).toBe(isAskedAbout(record) || isToldOtherwise || outcome?.name === 'unconfirmed');
    expect(isReadable(record)).toBe(true);
    const [found] = await walletStore()
      .of(id)
      .read([{ kind: WalletKinds.sends, under: [] }]);
    const rows = (found ?? []).map((row) => ({ ...row, whole: true as const, value: record }));
    expect(sendsIn(rows).records).toHaveLength(1);
  });
});

describe('a payment the node refused at its door', () => {
  const one = async () => (await kept())[0];

  it('stays open: what the chain says of it later stands, also where the person has seen it refused', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', REFUSED);
    await understoodSend(secret, 'aa11');
    /* RED WHEN: a dishonest node's "refused" ends the watch, so a payment that lands after all is never told. */
    expect(isAskedAbout((await one())!)).toBe(true);
    await records.settle('aa11', SENT);
    expect(await one()).toMatchObject({ outcome: { name: 'sent', overrules: true }, understood: false });
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'landed-after-all' });
  });

  it('is asked about until well past its deadline, and then no more', async () => {
    const record = { ...recordOf(draft('aa11', { ttlAt: 1_000_000 }), 0), outcome: REFUSED };
    expect(isAskedAbout(record, 1_000_000)).toBe(true);
    /* RED WHEN: the chain is asked for ever about a payment that can land no more. */
    expect(isAskedAbout(record, 1_000_000 + 2 * 60 * 60_000)).toBe(false);
  });

  it('may be made again at once, with what the chain is to be asked first', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', REFUSED);
    const [record] = await kept();
    /* RED WHEN: one refused in another tab since the press is asked about by nobody before this one leaves. */
    await expect(records.write(draft('bb22'), NONE)).rejects.toMatchObject({ code: 'tried-since' });
    /* RED WHEN: an honest refusal holds the payment, or the second one goes with nobody asked about the first. */
    expect([...(await records.atThePress(PAYMENT))]).toEqual([['aa11', askedOf(record!)]]);
    await records.settle('aa11', UNCONFIRMED);
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'not-confirmed' });
  });
});

describe('a payment that came from another device', () => {
  const came = (outcome: PendingOutcome | null, understood = false): PendingSend => ({
    ...recordOf(draft('aa11', { ttlAt: Date.now() }), 0),
    outcome,
    understood
  });
  it('is to be checked before it is made again while it may have gone through, and no more once that is settled', () => {
    /* RED WHEN: one the node alone refused is left out, so nothing on the new device says that it may still land. */
    expect([null, REFUSED, UNSEEN, UNCONFIRMED].map((o) => isToCheck(came(o, true)))).toEqual([true, true, true, true]);
    /* RED WHEN: a payment whose end is known is listed among those to check. */
    expect([FAILED, SENT].map((o) => isToCheck(came(o)))).toEqual([false, false]);
    expect(isToCheck({ ...came(REFUSED), ttlAt: 0 })).toBe(false);
  });
});

describe('a payment made again', () => {
  const again = async () => madeAgainSince(await kept(), 'aa11')?.key;

  it('stands for the first from the moment it is written until it ends so that it too may be made again', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', NEVER);
    expect(await again()).toBeUndefined();
    await records.write(draft('bb22'), await records.atThePress(PAYMENT));
    /* RED WHEN: the first one's card goes on saying that it can be paid again while the second is on its way, or sent. */
    expect(await again()).toBe('bb22');
    await records.settle('bb22', REFUSED);
    /* RED WHEN: a person stays unpaid on the word of a second payment that failed. */
    expect(await again()).toBeUndefined();
    await records.settle('bb22', SENT);
    expect(await again()).toBe('bb22');
  });

  it('leaves no trace on the first when it is taken back before it left', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', NEVER);
    await records.write(draft('bb22'), await records.atThePress(PAYMENT));
    await records.takeBack('bb22');
    expect(await again()).toBeUndefined();
  });

  it("is kept past its own day while the first one's card is up, and goes once it is not", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await records.write(draft(), NONE);
      await records.settle('aa11', NEVER);
      await records.write(draft('bb22'), await records.atThePress(PAYMENT));
      await records.settle('bb22', SENT);
      await understoodSend(secret, 'bb22');
      vi.setSystemTime(Date.now() + 3 * 24 * 60 * 60_000);
      await records.write(draft('cc33', { stars: 1n }), NONE);
      /* RED WHEN: the second one's record goes a day after its end, and the first one's card says again that it can be paid. */
      expect(await again()).toBe('bb22');
      await understoodSend(secret, 'aa11');
      await records.write(draft('dd44', { stars: 2n }), NONE);
      expect((await keysKept()).sort()).toEqual(['cc33', 'dd44']);
    } finally {
      vi.useRealTimers();
    }
  });
});
