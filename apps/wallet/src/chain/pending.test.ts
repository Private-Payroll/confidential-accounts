// @vitest-environment jsdom
/** The record of a payment on its way: sealed before it is sent, settled by the chain alone, and holding a second one back. */
import { newSecret } from 'midnight-identity';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aBrowserWith } from '../testing/open-wallet.js';
import { allKept, aSecondTab, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import {
  letGoOfUnread,
  outcomeOfAnswer,
  readSends,
  type ResolutionDoors,
  resolvePendingSends,
  type SendDraft,
  sendRecordsFor,
  throwawaySendRecords,
  understoodSend
} from './pending.js';
import { answerFromTransactions, isKnownStatus, ownPartOf } from './seen-on-the-chain.js';

const askIndexer = vi.hoisted(() => vi.fn());
vi.mock('@midnightntwrk/wallet-sdk-indexer-client/effect', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  QueryRunner: { runPromise: askIndexer }
}));

const DAY_MS = 86_400_000;
const PAYEE = 'mn_addr_stagenet1recipient';
const PAYMENT = { recipientBech32: PAYEE, stars: 25_000_000n };
const SENT = { name: 'sent', at: 1 } as const;
const FAILED = { name: 'failed', at: 1, reason: 'the chain said no' } as const;
const NONE: ReadonlySet<string> = new Set();

const draft = (key = 'aa11', over: Partial<SendDraft> = {}): SendDraft => ({
  identifiers: [key, `${key}-b`],
  kind: 'unshielded',
  ...PAYMENT,
  feeSpecks: 681_461_485_385_268n,
  ttlAt: Date.now() + 60 * 60 * 1000,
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

  it('is still read, and still stops the same payment', async () => {
    const value: unknown = JSON.parse(WRITTEN);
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
    const wrote: unknown = JSON.parse(WRITTEN);
    expect(Object.keys((await kept())[0] ?? {}).sort()).toEqual(Object.keys(wrote ?? {}).sort());
  });
});

describe('the same payment, to one person for one amount', () => {
  it('is refused at the press and at the write while it has no outcome, and another one is not', async () => {
    await records.write(draft(), NONE);
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
    await expect(records.write(draft('bb22'), new Set(['aa11']))).rejects.toMatchObject({ code: 'on-its-way' });
    expect(await keysKept()).toEqual(['aa11']);
    expect(await records.atThePress({ ...PAYMENT, stars: 25_000_001n })).toEqual(NONE);
    expect(await records.atThePress({ ...PAYMENT, recipientBech32: 'mn_addr_stagenet1other' })).toEqual(NONE);
  });

  it('may be made again once the first ended before the press', async () => {
    await records.write(draft(), NONE);
    await records.settle('aa11', SENT);
    const before = await records.atThePress(PAYMENT);
    expect([...before]).toEqual(['aa11']);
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

  it('is refused the same way in a rehearsal, which writes nothing to the store', async () => {
    const pretend = throwawaySendRecords();
    await pretend.write(draft(), await pretend.atThePress(PAYMENT));
    await expect(pretend.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'on-its-way' });
    await pretend.settle('aa11', SENT);
    expect([...(await pretend.atThePress(PAYMENT))]).toEqual(['aa11']);
    expect(await rawSends()).toEqual([]);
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

describe('what one chain answer means — shared by the engine and the home screen', () => {
  const record = { ttlAt: 1_000_000 };
  it("found SUCCESS is sent; found anything else is failed, in the chain's word", () => {
    expect(outcomeOfAnswer(record, { found: true, status: 'SUCCESS' }, 0)?.name).toBe('sent');
    const failed = outcomeOfAnswer(record, { found: true, status: 'FAILURE' }, 0);
    expect(failed?.name).toBe('failed');
    /* RED WHEN: the person reads the chain's own status, or a part's number, in place of what became of the money. */
    expect(failed?.name === 'failed' && failed.reason).toBe(
      'The network refused this payment, so the money was not sent. The network fee may still have been used. Before you send it again, check that the address and amount are right.'
    );
    expect(outcomeOfAnswer(record, { found: true, status: 'PARTIAL_SUCCESS' }, 0)?.name).toBe('failed');
  });

  it('not found BEFORE the TTL decides nothing — the middle keeps being watched', () => {
    expect(outcomeOfAnswer(record, { found: false }, 999_999)).toBeNull();
    expect(outcomeOfAnswer(record, { found: false }, 1_000_000 + LANDS_BY_MARGIN_MS)).toBeNull();
  });

  it('not found PAST the TTL (plus margin) ends as not confirmed, never as failed', () => {
    /* RED WHEN: silence is told as "did not go through", so a payment that may have landed is sent again. */
    expect(outcomeOfAnswer(record, { found: false }, 1_000_001 + LANDS_BY_MARGIN_MS, 5)).toEqual({
      name: 'unconfirmed',
      at: 5
    });
  });

  it('NO answer at all is not "not found" — silence never becomes failed', () => {
    /* No answer means every ask threw, which says nothing about the chain even long past the deadline. */
    expect(outcomeOfAnswer(record, null, 1_000_001 + LANDS_BY_MARGIN_MS)).toBeNull();
  });
});

describe('a payment the chain never showed', () => {
  const silentPast = (ttlAt: number): ResolutionDoors => ({
    status: () => Promise.resolve({ found: false }),
    newestBlockTime: () => Promise.resolve(ttlAt + 2 * LANDS_BY_MARGIN_MS),
    now: Date.now
  });
  const ended = async (ttlAt = Date.now() - 60_000): Promise<void> => {
    await records.write(draft('aa11', { ttlAt }), NONE);
    await resolvePendingSends(secret, silentPast(ttlAt));
  };

  it('ends past its deadline as not confirmed, never as failed', async () => {
    await ended();
    expect((await kept())[0]?.outcome?.name).toBe('unconfirmed');
  });

  it('is settled as the chain says when it is shown before its deadline', async () => {
    await records.write(draft(), NONE);
    const shows = (status: string): ResolutionDoors => ({
      ...silentPast(0),
      status: () => Promise.resolve({ found: true, status })
    });
    await resolvePendingSends(secret, shows('FAILURE'));
    expect((await kept())[0]?.outcome?.name).toBe('failed');
  });

  it('stops the same payment until Understood, and an older press for good; then it may be paid on purpose', async () => {
    const older = await records.atThePress(PAYMENT);
    await ended();
    await expect(records.atThePress(PAYMENT)).rejects.toMatchObject({ code: 'not-confirmed' });
    await expect(records.write(draft('bb22'), older)).rejects.toMatchObject({ code: 'not-confirmed' });
    await understoodSend(secret, 'aa11');
    await expect(records.write(draft('bb22'), older)).rejects.toMatchObject({ code: 'already-sent' });
    // RED WHEN: somebody can never pay this person this amount again.
    await records.write(draft('bb22'), await records.atThePress(PAYMENT));
    expect((await keysKept()).sort()).toEqual(['aa11', 'bb22']);
  });
});

describe('an indexer that takes a question and never answers', () => {
  it('is given up after a while, so the next payment is still looked at', async () => {
    await records.write(draft('hangs'), NONE);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await records.write(draft('answered', { recipientBech32: 'mn_addr_stagenet1other' }), NONE);
    const order = await keysKept();
    const asked: string[] = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // The first record asked about hangs, whichever it is; the block and the other one answer.
      askIndexer.mockImplementation((_query: unknown, variables: { transactionId?: string }) => {
        const { transactionId } = variables;
        if (transactionId === undefined) return Promise.resolve({ block: null });
        asked.push(transactionId);
        if (transactionId.startsWith(order[0] ?? '')) return new Promise(() => undefined);
        const landed = { __typename: 'RegularTransaction', transactionResult: { status: 'SUCCESS' } };
        return Promise.resolve({ transactions: [landed] });
      });
      const looking = resolvePendingSends(secret);
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      // RED WHEN: a question has no end, so one that hangs keeps every later record from being settled.
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.waitFor(() => expect(asked).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(10_000);
      expect((await looking).map((r) => r.key)).toEqual([order[1]]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('resolution runs by itself and believes only answers', () => {
  const chainSays = (status: ResolutionDoors['status']): ResolutionDoors => ({
    status,
    newestBlockTime: async () => Date.now(),
    now: Date.now
  });

  it('settles what the chain confirms, leaves the silent one alone', async () => {
    await records.write(draft('found1'), NONE);
    await records.write(draft('quiet1', { recipientBech32: 'mn_addr_stagenet1other' }), NONE);
    const settled = await resolvePendingSends(
      secret,
      chainSays(async (asked) => (asked === 'found1' ? { found: true, status: 'SUCCESS' } : { found: false }))
    );
    expect(settled.map((r) => r.key)).toEqual(['found1']);
    expect((await kept()).filter((r) => r.outcome === null).map((r) => r.key)).toEqual(['quiet1']);
  });

  it('an indexer that cannot be reached resolves NOTHING — even past the TTL', async () => {
    await records.write(draft('aa11', { ttlAt: Date.now() - DAY_MS }), NONE);
    const down = chainSays(() => Promise.reject(new Error('the indexer is down')));
    expect(await resolvePendingSends(secret, down)).toEqual([]);
    expect((await kept())[0]?.outcome).toBeNull();
  });

  it('a second identifier answers when the first is silent', async () => {
    await records.write(draft('dead1', { identifiers: ['dead1', 'live2'] }), NONE);
    const settled = await resolvePendingSends(
      secret,
      chainSays(async (asked) => {
        if (asked === 'dead1') throw new Error('no answer');
        return { found: true, status: 'SUCCESS' };
      })
    );
    expect(settled[0]?.outcome?.name).toBe('sent');
  });

  it('one that cannot be settled now does not stop the next, and says why in the console', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await records.write(draft('first'), NONE);
    await records.write(draft('second', { recipientBech32: 'mn_addr_stagenet1other' }), NONE);
    let asked = 0;
    const settled = await resolvePendingSends(secret, {
      ...chainSays(async () => {
        asked += 1;
        // The browser is full for the first of the two and has room again for the second.
        browser.fill(asked === 1 ? 'for-good' : 'freed');
        return { found: true, status: 'SUCCESS' };
      })
    });
    expect(settled).toHaveLength(1);
    expect((await kept()).filter((r) => r.outcome === null)).toHaveLength(1);
    expect(warned.mock.calls[0]?.[1]).toMatchObject({ code: 'full' });
  });
});

describe('an answer this wallet cannot read resolves nothing', () => {
  const ttl = { ttlAt: 1_000_000 };

  it('THE PIN: an unrecognised status is the null case — keep watching', () => {
    expect(outcomeOfAnswer(ttl, { found: true, status: '%future added value' }, 0)).toBeNull();
    expect(outcomeOfAnswer(ttl, { found: true, status: 'SOMETHING_NEW' }, 0)).toBeNull();
    expect(outcomeOfAnswer(ttl, { found: true, status: '' }, 0)).toBeNull();
  });

  it('THE PIN: an unrecognised status stays unresolved even PAST the deadline', () => {
    /* RED WHEN: a status this wallet cannot read becomes a failure once enough time has passed. */
    expect(
      outcomeOfAnswer(ttl, { found: true, status: '%future added value' }, 2_000_000 + LANDS_BY_MARGIN_MS)
    ).toBeNull();
  });

  it('the three statuses this wallet HAS heard of still resolve', () => {
    expect(outcomeOfAnswer(ttl, { found: true, status: 'SUCCESS' }, 0)?.name).toBe('sent');
    expect(outcomeOfAnswer(ttl, { found: true, status: 'FAILURE' }, 0)?.name).toBe('failed');
    expect(outcomeOfAnswer(ttl, { found: true, status: 'PARTIAL_SUCCESS' }, 0)?.name).toBe('failed');
    expect(isKnownStatus('SUCCESS')).toBe(true);
    expect(isKnownStatus('%future added value')).toBe(false);
  });
});

describe('the segments are read OFF THE WIRE, not just handled once inside', () => {
  const regular = (status: string, segments: readonly { readonly id: number; readonly success: boolean }[] | null) => [
    {
      __typename: 'RegularTransaction',
      transactionResult: { status, segments }
    }
  ];

  it('THE PIN: a segment list on the wire reaches the answer', () => {
    /* RED WHEN: the segments the indexer answered are dropped on the way in. */
    const answer = answerFromTransactions(
      regular('PARTIAL_SUCCESS', [
        { id: 0, success: true },
        { id: 1, success: false }
      ])
    );
    expect(answer.found).toBe(true);
    expect(answer.found === true && answer.segments).toEqual([
      { id: 0, success: true },
      { id: 1, success: false }
    ]);
  });

  it('null segments from the server stay ABSENT, not an empty list', () => {
    const answer = answerFromTransactions(regular('FAILURE', null));
    expect(answer.found === true && answer.segments).toBeUndefined();
  });

  it('the status comes through verbatim, including one this wallet cannot read', () => {
    const answer = answerFromTransactions(regular('%future added value', null));
    expect(answer.found === true && answer.status).toBe('%future added value');
    /* An answer off the wire that the wallet cannot read resolves the record to nothing. */
    expect(outcomeOfAnswer({ ttlAt: 1_000_000 }, answer, 0)).toBeNull();
  });

  it('no RegularTransaction in the reply is "not found"', () => {
    expect(answerFromTransactions([]).found).toBe(false);
    expect(answerFromTransactions([{ __typename: 'SomethingElse' }]).found).toBe(false);
  });
});

describe("this wallet's own part of a transaction a fee payer added to", () => {
  const partly = (segments: readonly { id: number; success: boolean }[]) =>
    ({ found: true, status: 'PARTIAL_SUCCESS', segments }) as const;

  it("is read by its own number, never by the whole transaction's status", () => {
    const beside = partly([
      { id: 0, success: true },
      { id: 7, success: true },
      { id: 9, success: false }
    ]);
    /* RED WHEN: a deposit that landed beside a payer's failing part reads as failed. */
    expect(ownPartOf(beside, [7])).toBe('landed');
    expect(ownPartOf(beside, [9])).toBe('failed');
    /* RED WHEN: a payment whose parts are all this wallet's reads as sent though one of them failed. */
    expect(ownPartOf(beside)).toBe('failed');
  });

  it('is unread where the chain does not say how that part ended, and not yet where it shows nothing', () => {
    /* RED WHEN: a part the chain gave no result for, or two that ended differently, is taken as landed or failed. */
    expect(ownPartOf(partly([{ id: 9, success: false }]), [7])).toBe('unread');
    expect(ownPartOf({ found: true, status: 'PARTIAL_SUCCESS' }, [7])).toBe('unread');
    expect(
      ownPartOf(
        partly([
          { id: 7, success: true },
          { id: 9, success: false }
        ]),
        [7, 9]
      )
    ).toBe('unread');
    expect(ownPartOf({ found: false }, [7])).toBe('not-yet');
    expect(ownPartOf(null, [7])).toBe('unread');
  });
});

describe('a payment is over by the time of a block, never by this device', () => {
  it('is kept while no block past its deadline was read, however late the clock here says it is', async () => {
    await records.write(draft('aa11', { ttlAt: 1_000_000 }), NONE);
    const asked: string[] = [];
    const doors = (blockTime: () => Promise<number | null>): ResolutionDoors => ({
      newestBlockTime: async () => {
        asked.push('block');
        return blockTime();
      },
      status: async () => {
        asked.push('payment');
        return { found: false };
      },
      now: () => 9_000_000_000_000
    });
    /* RED WHEN: a device clock an hour fast ends a payment the chain can still take. */
    expect(
      await resolvePendingSends(
        secret,
        doors(async () => 1_000_000)
      )
    ).toEqual([]);
    expect(
      await resolvePendingSends(
        secret,
        doors(async () => null)
      )
    ).toEqual([]);
    const unread = async (): Promise<never> => {
      throw new Error('the indexer is down');
    };
    expect(await resolvePendingSends(secret, doors(unread))).toEqual([]);
    const over = await resolvePendingSends(
      secret,
      doors(async () => 1_000_001 + LANDS_BY_MARGIN_MS)
    );
    expect(over[0]?.outcome?.name).toBe('unconfirmed');
    /* RED WHEN: the payment is looked for before the block that ends it is read, so one that landed between is missed. */
    expect(asked.slice(0, 2)).toEqual(['block', 'payment']);
  });
});
