// @vitest-environment node
/** The rules by which no conversion is paid twice, each with the wallet open in two tabs. */
import { sampleRawTokenType, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { WalletKinds } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { ClosedRequest, LostRequest, redeemRequest, wrapRequest } from 'native-token-converter';
import { toHex } from 'vaults-core/core/crypto.js';
import { canNoLongerLand, INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { NETWORK } from '../../config.js';
import { privateAddressOf, publicAddressOf } from './a-chain-with-the-converter.test-support.js';
import { aWalletInAStore, type WalletInAStore } from './a-wallet-in-a-store.test-support.js';
import {
  AnotherConversionOpen,
  AnotherUnderThisPayment,
  ConversionNotReadHere,
  type ConversionsKept,
  conversionsKept,
  type ConversionToKeep
} from './kept.js';

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const TOKEN = sampleRawTokenType();
const OURS = privateAddressOf(ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(1)));
const aPayment = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const aWrap = (
  over: { token?: string; amount?: bigint; payment?: string; account?: number } = {}
): ConversionToKeep => {
  const { token = TOKEN, amount = 60n, payment = aPayment(), account = 0 } = over;
  return { payment, account, request: wrapRequest({ networkId: NETWORK, token, amount, to: OURS }) };
};

let wallet: WalletInAStore;
let here: ConversionsKept;
let there: ConversionsKept;
const inATab = async () => conversionsKept((await wallet.tab()).records);
beforeEach(async () => {
  wallet = await aWalletInAStore();
  here = await inATab();
  there = await inATab();
});
afterEach(() => {
  vi.useRealTimers();
  wallet.browser.close();
});

const place = (one: ConversionToKeep) => ({
  kind: WalletKinds.conversions,
  sub: [NETWORK, one.request.kind, one.request.token]
});
const putInItsPlace = async (one: ConversionToKeep, value: unknown) => {
  const { records } = await wallet.tab();
  await records.change([place(one)], () => ({ put: [{ ...place(one), value }], answer: undefined }));
};

it('is there for every tab before anything of it is built, and says nothing of itself without the wallet', async () => {
  const one = aWrap();
  await here.begin(one);
  /* RED WHEN: a tab that closes at once leaves no record of what it began. */
  expect(await there.at(one.request)).toMatchObject({ ...one, txIds: [], landsBy: null, ended: null });
  const rows = await wallet.browser.raw<unknown[]>('midnight-wallet', 'records', 'readonly', (s) => s.getAll());
  const keys = await wallet.browser.raw<IDBValidKey[]>('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
  const text = JSON.stringify([rows, keys]);
  /* RED WHEN: whoever holds the device reads who converts what. */
  for (const secret of [TOKEN, OURS, one.payment, one.request.nonce]) expect(text).not.toContain(secret);
});

it('asked again under the same payment, it is the same request, in either tab and once it has landed', async () => {
  const one = aWrap();
  const again = aWrap({ payment: one.payment });
  await here.begin(one);
  /* RED WHEN: a page that lost its answer has the same payment made twice, by a request of its own each. */
  expect((await there.begin(again)).request).toEqual(one.request);
  await here.save(one.request, 'aa');
  await here.over(one.request, ['aa'], 'landed');
  expect(await there.begin(again)).toMatchObject({ request: one.request, txIds: ['aa'], ended: 'landed' });
});

it('refuses the same payment for another amount, account, token or direction', async () => {
  const one = aWrap();
  const { payment } = one;
  await here.begin(one);
  const back = redeemRequest({ networkId: NETWORK, token: TOKEN, amount: 60n, to: publicAddressOf('ab'.repeat(32)) });
  /* RED WHEN: a page has something else made than what the person approved under this payment. */
  for (const other of [
    aWrap({ payment, amount: 61n }),
    aWrap({ payment, account: 1 }),
    aWrap({ payment, token: sampleRawTokenType() }),
    { payment, account: 0, request: back }
  ])
    await expect(there.begin(other)).rejects.toBeInstanceOf(AnotherUnderThisPayment);
});

it('keeps one that may still land from another of the same token, and never says it is not there', async () => {
  const one = aWrap();
  const next = aWrap();
  await here.begin(one);
  await here.save(one.request, 'aa');
  /* RED WHEN: a second conversion takes the place of the first, whose landing is then found by nobody. */
  await expect(there.begin(next)).rejects.toMatchObject({ kept: { payment: one.payment, txIds: ['aa'] } });
  await expect(there.begin(next)).rejects.toBeInstanceOf(AnotherConversionOpen);
  await expect(there.attempts(next.request)).rejects.toBeInstanceOf(ClosedRequest);
  await expect(there.save(next.request, 'bb')).rejects.toBeInstanceOf(ClosedRequest);
  expect(await here.at(one.request)).toMatchObject({ txIds: ['aa'], ended: null });
  /* Another token, and the other direction, are kept apart. */
  await expect(there.begin(aWrap({ token: sampleRawTokenType() }))).resolves.toBeDefined();
});

it('gives the place of one that was never tried to the next, and refuses its late save', async () => {
  const one = aWrap();
  const next = aWrap();
  await here.begin(one);
  /* RED WHEN: a window closed during the proof stops that token for good. */
  await expect(there.begin(next)).resolves.toMatchObject({ payment: next.payment });
  /* RED WHEN: the first window goes on after its place was given away, and both are paid. */
  await expect(here.save(one.request, 'aa')).rejects.toBeInstanceOf(ClosedRequest);
  expect(await here.at(one.request)).toMatchObject({ payment: next.payment, txIds: [] });
});

it('keeps the try of either tab, and until when the last of them can land', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  const one = aWrap();
  await here.begin(one);
  await Promise.all([here.save(one.request, 'aa'), there.save(one.request, 'bb')]);
  const at = await here.at(one.request);
  /* RED WHEN: a save that comes second drops the first, whose payment is then looked for by nobody. */
  expect([...(at?.txIds ?? [])].sort()).toEqual(['aa', 'bb']);
  expect(at?.landsBy).toBe(1_000_000 + INTENT_LIFETIME_MS);
  vi.setSystemTime(1_600_000);
  await there.save(one.request, 'dd');
  const latest = 1_600_000 + INTENT_LIFETIME_MS;
  expect((await here.at(one.request))?.landsBy).toBe(latest);
  /* RED WHEN: a second try is let go on the time of the first, while it can still land. */
  expect(canNoLongerLand((await here.at(one.request))?.landsBy ?? 0, 1_000_001 + INTENT_LIFETIME_MS + 300_000)).toBe(
    false
  );
  vi.setSystemTime(500_000);
  await here.save(one.request, 'cc');
  /* RED WHEN: a clock set back lets go of a try that can still land. */
  expect((await there.at(one.request))?.landsBy).toBe(latest);
});

it('closes at once when its only try never left, and not while another may land', async () => {
  const one = aWrap();
  await here.begin(one);
  await here.save(one.request, 'aa');
  await there.save(one.request, 'bb');
  /* RED WHEN: a no in one window lets go of what the other has sent. */
  expect(await here.notSent(one.request, 'aa')).toBe(false);
  expect(await there.at(one.request)).toMatchObject({ txIds: ['bb'], ended: null });
  expect(await there.notSent(one.request, 'bb')).toBe(true);
  /* RED WHEN: after a plain no the token waits half an hour for nothing. */
  expect(await here.at(one.request)).toMatchObject({ txIds: [], landsBy: null, ended: 'not-sent' });
  await expect(here.save(one.request, 'cc')).rejects.toBeInstanceOf(ClosedRequest);
  await expect(here.begin(aWrap())).resolves.toBeDefined();
});

it('is not let go by a look that did not ask for every try', async () => {
  const one = aWrap();
  await here.begin(one);
  await here.save(one.request, 'aa');
  await there.save(one.request, 'bb');
  /* RED WHEN: a try saved after the look began is forgotten, and a second conversion is started beside it. */
  expect(await here.over(one.request, ['aa'], 'never-landed')).toBe(false);
  expect(await here.over(one.request, ['aa', 'bb'], 'never-landed')).toBe(true);
  expect(await there.over(one.request, ['aa', 'bb'], 'landed')).toBe(false);
  /* RED WHEN: how it ended is not kept, or is written over by a later look. */
  expect(await there.at(one.request)).toMatchObject({ ended: 'never-landed' });
});

it('refuses a record that cannot be read, and writes nothing over it', async () => {
  const one = aWrap();
  await here.begin(one);
  const kept = await here.at(one.request);
  for (const damaged of [
    { ...kept, request: { kind: 'wrap' } },
    { ...kept, txIds: ['aa'] },
    { ...kept, ended: 'paid' }
  ]) {
    await putInItsPlace(one, damaged);
    /* RED WHEN: a record nobody can read counts as none, and what it stood for is paid again. */
    await expect(here.at(one.request)).rejects.toBeInstanceOf(ConversionNotReadHere);
    await expect(here.begin(aWrap())).rejects.toBeInstanceOf(ConversionNotReadHere);
    await expect(here.attempts(one.request)).rejects.toBeInstanceOf(ConversionNotReadHere);
    await expect(here.save(one.request, 'aa')).rejects.toBeInstanceOf(ConversionNotReadHere);
    const { records } = await wallet.tab();
    const [[row] = []] = await records.read([place(one)]);
    expect(row?.whole === true && row.value).toEqual(damaged);
  }
});

it('refuses one whose record is gone, and never makes it again', async () => {
  const one = aWrap();
  await here.begin(one);
  const { records } = await wallet.tab();
  await records.change([place(one)], () => ({ drop: [place(one)], answer: undefined }));
  /* RED WHEN: a payment whose record was lost is sent as one that was never tried. */
  await expect(here.attempts(one.request)).rejects.toBeInstanceOf(LostRequest);
  await expect(here.save(one.request, 'aa')).rejects.toBeInstanceOf(LostRequest);
  expect(await here.at(one.request)).toBeNull();
});

it('is still there when the wallet was forgotten and has come back', async () => {
  const one = aWrap();
  await here.begin(one);
  await here.save(one.request, 'aa');
  const { store } = await wallet.tab();
  await store.forgetWallet(wallet.id);
  const back = wallet.browser.tab();
  await back.landWallet({
    root: wallet.secret,
    arrived: 'made',
    passkeys: [testPasskey('cred-2')],
    records: [],
    seen: []
  });
  await back.openRoot(wallet.id);
  /* RED WHEN: a wallet taken out and put back pays again for what may still land. */
  await expect(conversionsKept(back.of(wallet.id)).begin(aWrap())).rejects.toBeInstanceOf(AnotherConversionOpen);
});
