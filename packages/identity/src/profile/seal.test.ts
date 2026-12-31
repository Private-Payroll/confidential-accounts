import { beforeEach, describe, expect, it } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import { type TestBrowser, testBrowser, testPasskey } from '../store/browser-store.test-support.js';
import { WalletKinds, type WalletStore } from '../store/index.js';
import { GIVEN_NAME, REGISTRY } from './attributes.js';
import { emptyProfile, type Profile, relabel, selfAssert } from './model.js';
import { changeProfile, loadProfile, startProfileAfresh } from './store.js';

const NOW = 1_755_000_000_000;
const named =
  (name: string) =>
  (now: Profile): Profile =>
    selfAssert(now, REGISTRY, GIVEN_NAME, name, name, NOW);
const namesIn = (profile: Profile) => profile.held.map((held) => held.label);

let browser: TestBrowser;
let store: WalletStore;
let id: string;
beforeEach(async () => {
  browser = testBrowser();
  store = browser.tab();
  id = await store.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
});

const onDisk = async (): Promise<string> => {
  const rows = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAll());
  return JSON.stringify(rows, (_k, v: unknown) =>
    ArrayBuffer.isView(v) ? Buffer.from(v.buffer).toString('latin1') : v
  );
};
const rowEdited = async (value: unknown): Promise<void> => {
  const keys = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
  const key = keys.find((k) => Array.isArray(k) && k[1] === 'profile');
  if (key === undefined) throw new Error('no profile is kept');
  await browser.raw('midnight-wallet', 'records', 'readwrite', (s) => s.put(value, key));
};

describe("a wallet's profile", () => {
  it('is none before it is saved, then exactly what was saved, and never readable on the disk', async () => {
    expect(await loadProfile(store.of(id))).toEqual({ of: 'none' });
    const saved = await changeProfile(store.of(id), named('Sarah'), NOW);
    expect(await loadProfile(store.of(id))).toEqual({ of: 'profile', profile: saved });
    // RED WHEN: a person's name lies on the disk as text
    expect(await onDisk()).not.toContain('Sarah');
  });

  it('TWO TABS CHANGE IT AND BOTH CHANGES STAY', async () => {
    await changeProfile(store.of(id), named('First'), NOW);
    const other = browser.tab();
    await other.openRoot(id);
    await Promise.all([
      changeProfile(store.of(id), named('Here'), NOW),
      changeProfile(other.of(id), (now) => relabel(now, now.held[0]?.id ?? '', 'Renamed there', NOW), NOW)
    ]);
    const kept = await loadProfile(store.of(id));
    // RED WHEN: a tab writes back the whole profile it once read, over the other's change
    expect(kept.of === 'profile' && [...namesIn(kept.profile)].sort()).toEqual(['Here', 'Renamed there']);
  });

  it('that cannot be read is said to be so, and is never written over', async () => {
    await changeProfile(store.of(id), named('Sarah'), NOW);
    await rowEdited({ v: 1, value: new Uint8Array(40) });
    const damaged = await onDisk();
    expect(await loadProfile(store.of(id))).toEqual({ of: 'unopenable', code: 'damaged' });
    // RED WHEN: a read that finds damage lets the next change destroy what may still be put right
    await expect(changeProfile(store.of(id), named('New'), NOW)).rejects.toMatchObject({ code: 'damaged' });
    expect(await onDisk()).toBe(damaged);
  });

  it('that cannot be read is started afresh when the person says so, and nothing else kept here is touched', async () => {
    const pieces = { kind: WalletKinds.pieces, value: { rebuiltAt: 1, pieces: [] } };
    await store.of(id).change([pieces], () => ({ put: [pieces], answer: undefined }));
    await changeProfile(store.of(id), named('Sarah'), NOW);
    await rowEdited({ v: 1, value: new Uint8Array(40) });
    // A full disk is no reason to stay shut out: it is a removal.
    browser.fill('for-good');
    await startProfileAfresh(store.of(id));
    browser.fill('freed');
    expect(await loadProfile(store.of(id))).toEqual({ of: 'none' });
    // RED WHEN: starting the details afresh takes the note of the pieces, or the wallet, with them
    const [kept] = await store.of(id).read([{ kind: WalletKinds.pieces }]);
    expect(kept?.map((row) => row.whole && row.value)).toEqual([pieces.value]);
    expect(store.wallets().map((w) => w.id)).toEqual([id]);
    await changeProfile(store.of(id), named('Again'), NOW);
    expect(await loadProfile(store.of(id))).toMatchObject({ of: 'profile' });
  });

  it('that a newer wallet wrote, or that opens after all, is not started afresh', async () => {
    const saved = await changeProfile(store.of(id), named('Sarah'), NOW);
    await startProfileAfresh(store.of(id));
    // RED WHEN: details that another tab put right meanwhile are deleted
    expect(await loadProfile(store.of(id))).toEqual({ of: 'profile', profile: saved });
    await rowEdited({ v: 99, value: new Uint8Array(40) });
    const newer = await onDisk();
    // RED WHEN: an older tab deletes what an updated wallet wrote
    await expect(startProfileAfresh(store.of(id))).rejects.toMatchObject({ code: 'newer' });
    expect(await onDisk()).toBe(newer);
  });

  it('that is not one this wallet knows is not read as an empty one', async () => {
    const row = { kind: WalletKinds.profile, value: { held: 7 } };
    await store.of(id).change([row], () => ({ put: [row], answer: undefined }));
    expect(await loadProfile(store.of(id))).toMatchObject({ of: 'unopenable' });
  });

  it("is each wallet's own, and goes with it", async () => {
    await changeProfile(store.of(id), named('Mine'), NOW);
    const other = await store.landWallet({
      root: newSecret(),
      arrived: 'made',
      passkeys: [testPasskey('first')],
      seen: [id]
    });
    expect(await loadProfile(store.of(other))).toEqual({ of: 'none' });
    await changeProfile(store.of(other), named('Theirs'), NOW);
    await store.forgetWallet(id);
    const kept = await loadProfile(store.of(other));
    expect(kept.of === 'profile' && namesIn(kept.profile)).toEqual(['Theirs']);
    // RED WHEN: a forget leaves a person's details behind
    const keys = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
    expect(keys.filter((k) => Array.isArray(k) && k[0] === id)).toEqual([]);
  });

  it('that a change leaves as it is needs no room on the disk', async () => {
    const saved = await changeProfile(store.of(id), named('Sarah'), NOW);
    browser.fill('for-good');
    // RED WHEN: a line that is there already is told as not written down because the disk is full
    await expect(changeProfile(store.of(id), (now) => now, NOW)).resolves.toEqual(saved);
  });

  it('that a change refuses is left as it was, and the refusal is handed on', async () => {
    await expect(
      changeProfile(store.of(id), (now) => relabel(now, 'nobody', 'x', NOW), NOW)
    ).rejects.not.toHaveProperty('code', 'damaged');
    expect(await loadProfile(store.of(id))).toEqual({ of: 'none' });
    expect(emptyProfile(NOW).held).toEqual([]);
  });
});
