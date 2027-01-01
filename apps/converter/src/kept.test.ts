import { NETWORK } from 'midnight-identity/network';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { type ConverterRequest, LostRequest, OpenRequests } from 'native-token-converter';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { allKept, keepAsked, keepOver, lastTried, requestsAt } from './kept.js';
import type { Conversion } from './wallets/wallet.js';

const TOKEN = 'ab'.repeat(32);
const OTHER = 'cd'.repeat(32);
const DATABASE = 'token-converter';

let browser: TestBrowser;
beforeEach(() => {
  browser = testBrowser();
  vi.stubGlobal('indexedDB', browser.factory);
});

const asked = (more: Partial<Conversion> = {}): Conversion => ({
  id: '11'.repeat(32),
  wallet: 'ours',
  way: 'in',
  token: TOKEN,
  amount: 300n,
  startedAt: 1_000,
  ...more
});
const SECOND = '22'.repeat(32);

const requestFor = (nonce: string, more: Partial<ConverterRequest> = {}): ConverterRequest => ({
  kind: 'wrap',
  networkId: NETWORK,
  converter: 'ee'.repeat(32),
  token: TOKEN,
  amount: '300',
  to: 'mn_shield-addr_preprod1xyz',
  nonce,
  ...more
});
const lacePlace = { wallet: 'lace', way: 'in', token: TOKEN } as const;
const written = (key: IDBValidKey, value: unknown) =>
  browser.raw(DATABASE, 'payments', 'readwrite', (s) => s.put(value, key));
const everyRow = (): Promise<unknown[]> => browser.raw(DATABASE, 'payments', 'readonly', (s) => s.getAll());

describe('a payment with our wallet', () => {
  it('is kept until it is over, and its token is remembered after', async () => {
    expect(await allKept()).toEqual({ unfinished: [], notRead: [], converted: [] });
    await keepAsked(asked());
    await keepAsked(asked({ id: SECOND, token: OTHER, startedAt: 2_000 }));
    expect((await allKept()).unfinished).toEqual([asked({ id: SECOND, token: OTHER, startedAt: 2_000 }), asked()]);
    await keepOver(asked());
    const { unfinished, converted } = await allKept();
    expect(unfinished.map(({ token }) => token)).toEqual([OTHER]);
    expect([...converted].sort()).toEqual([TOKEN, OTHER].sort());
  });

  it('is kept with nothing in it that says who is paid', async () => {
    await keepAsked(asked());
    /* RED WHEN: a payment with our wallet is kept with an address, or with a field nobody listed here. */
    expect(await everyRow()).toEqual([{ amount: '300', startedAt: 1_000, over: false }]);
  });

  it('stops another of its token, that way, in that wallet, and nothing else', async () => {
    await keepAsked(asked());
    /* RED WHEN: a second payment starts in the place of one that may still arrive. */
    await expect(keepAsked(asked({ id: SECOND }))).rejects.toMatchObject({ name: 'AnotherUnfinished' });
    await keepAsked(asked({ id: SECOND, way: 'back' }));
    await keepOver(asked());
    await keepAsked(asked({ id: SECOND }));
    expect((await allKept()).unfinished).toHaveLength(2);
  });

  it('is kept once where two tabs start one at the same moment', async () => {
    const both = await Promise.allSettled([keepAsked(asked()), keepAsked(asked({ id: SECOND }))]);
    /* RED WHEN: two tabs each believe that theirs is the only one. */
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('is never kept again under a number that was used, even once it is over', async () => {
    await keepAsked(asked());
    await keepOver(asked());
    /* RED WHEN: a payment that ended is asked for a second time under its own number. */
    await expect(keepAsked(asked())).rejects.toMatchObject({ name: 'AnotherUnfinished' });
  });

  it('is not told as kept where the browser has no space', async () => {
    await keepAsked(asked());
    browser.fill('for-good');
    await expect(keepAsked(asked({ id: SECOND, token: OTHER }))).rejects.toMatchObject({ code: 'full' });
    expect((await allKept()).unfinished).toHaveLength(1);
  });
});

describe('a record that cannot be read', () => {
  it.each([
    ['nothing in it', undefined],
    ['an amount that is no number', { amount: '3e2', startedAt: 1, over: false }],
    ['no word on whether it is over', { amount: '300', startedAt: 1 }],
    ['an address beside it', { amount: '300', startedAt: 1, over: true, lace: {} }]
  ])('with %s stops its token and is said', async (_what, row) => {
    await allKept();
    await written([NETWORK, 'ours', 'in', TOKEN, SECOND], row);
    /* RED WHEN: a payment that cannot be read is taken for none, and another is started in its place. */
    expect(await allKept()).toMatchObject({ unfinished: [], notRead: [{ wallet: 'ours', way: 'in', token: TOKEN }] });
    await expect(keepAsked(asked())).rejects.toMatchObject({ name: 'RecordNotRead' });
    await keepAsked(asked({ token: OTHER }));
  });

  it('under a key nobody can read stops everything', async () => {
    await allKept();
    await written([NETWORK, 'ours', 'in', 'a token'], { amount: '300', startedAt: 1, over: false });
    await expect(allKept()).rejects.toMatchObject({ name: 'RecordNotRead' });
  });

  it("of another network is not this one's", async () => {
    await allKept();
    await written(['mainnet', 'ours', 'in', TOKEN, SECOND], null);
    expect((await allKept()).notRead).toEqual([]);
  });
});

describe("a request of Lace's", () => {
  const store = (now?: () => number) => new OpenRequests(requestsAt(lacePlace, now));

  it('is kept by the rules of the converter library, with when it was last tried', async () => {
    const request = requestFor(SECOND);
    let time = 5_000;
    const requests = store(() => time);
    await requests.open(request);
    expect(await lastTried(lacePlace, SECOND)).toBeNull();
    time = 6_000;
    await requests.save(request, 'tx-1');
    time = 7_000;
    expect(await requests.attempts(request)).toEqual(['tx-1']);
    expect(await lastTried(lacePlace, SECOND)).toBe(6_000);
    expect((await allKept()).unfinished).toEqual([asked({ id: SECOND, wallet: 'lace', startedAt: 5_000 })]);
    expect(await requests.close(request, ['tx-1'])).toBe(true);
    expect((await allKept()).unfinished).toEqual([]);
    await expect(requests.save(request, 'tx-2')).rejects.toMatchObject({ name: 'ClosedRequest' });
  });

  it('is refused beside another that is unfinished, and once it was lost', async () => {
    await store().open(requestFor(SECOND));
    await expect(store().open(requestFor('33'.repeat(32)))).rejects.toMatchObject({ name: 'AnotherUnfinished' });
    /* RED WHEN: a request whose record is gone is taken for one that was never tried. */
    await expect(store().attempts(requestFor('44'.repeat(32)))).rejects.toBeInstanceOf(LostRequest);
  });

  it.each([
    ['another token', { token: OTHER }],
    ['another number', { nonce: '55'.repeat(32) }],
    ['another amount', { amount: '9' }],
    ['another network', { networkId: 'mainnet' }],
    ['the other way', { kind: 'redeem' as const }]
  ])('is not read where what is kept is for %s', async (_what, more) => {
    await allKept();
    const request = requestFor(SECOND);
    await written([NETWORK, 'lace', 'in', TOKEN, SECOND], {
      amount: '300',
      startedAt: 1,
      over: false,
      lace: { request: { ...request, ...more }, txIds: [], triedAt: null }
    });
    await expect(store().attempts(request)).rejects.toMatchObject({ name: 'RecordNotRead' });
    await expect(store().stillOpen()).rejects.toMatchObject({ name: 'RecordNotRead' });
  });
});
