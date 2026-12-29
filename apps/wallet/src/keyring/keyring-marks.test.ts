// @vitest-environment jsdom
/** The newest copy of saved keys this wallet has seen, in its store: it rises, never falls, and is one wallet's own. */
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { toHex } from 'vaults-core/core/crypto.js';
import { sealKeyring } from 'vaults-web-shared/keyring-blob.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { anActingChannel, anActRequest } from '../actions/a-company-reach.test-support.js';
import { runAction } from '../actions/run.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { allKept, loadedAgain } from '../testing/wallets-here.js';
import { openHeldKeyring } from './held-keyring.js';
import { keyringMarksFor } from './keyring-marks.js';
import { keyringSealKeyFor } from './seal-key.js';

const secret = newSecret();
const identity = identityFromSecret(secret);
const ASK = { requester: { origin: 'https://app.payroll.example', name: 'Payroll', rdns: 'a.b' }, person: 'usr_a' };
const digestOf = (n: number): string => String(n).repeat(64);
const copyAt = (count: number) =>
  sealKeyring({ accounts: {}, counter: count - 1 }, toHex(keyringSealKeyFor(identity, ASK))).sealed;
const opening = (count: number, sealed = copyAt(count)) =>
  openHeldKeyring({
    identity,
    ask: ASK,
    handedIn: { sealed, version: 7 },
    marks: keyringMarksFor(secret)
  });

const rowPutAt = (person: string, value: unknown): Promise<void> => {
  const row = { kind: WalletKinds.marks, sub: [person] };
  return walletStore()
    .of(walletIdOf(secret))
    .change([row], () => ({ put: [{ ...row, value }], answer: undefined }));
};

let browser: TestBrowser;
beforeEach(async () => {
  browser = await aBrowserWith(secret);
});

describe('a mark', () => {
  it('rises for one person at a time, and a copy that is not newer is refused', async () => {
    const { markOf, raise } = keyringMarksFor(secret);
    expect(markOf('usr_a')).toBeNull();
    await raise('usr_a', { counter: 3, digest: digestOf(3) });
    await raise('usr_b', { counter: 1, digest: digestOf(1) });
    // RED WHEN: a lower count replaces a higher one, or another copy at the same count replaces the one seen first.
    await expect(raise('usr_a', { counter: 2, digest: digestOf(2) })).rejects.toMatchObject({ why: 'older-keys' });
    await expect(raise('usr_a', { counter: 3, digest: digestOf(9) })).rejects.toMatchObject({ why: 'older-keys' });
    expect(markOf('usr_a')).toEqual({ person: 'usr_a', counter: 3, digest: digestOf(3) });
    expect(markOf('usr_b')?.counter).toBe(1);
  });

  it('is there after a reload, once the wallet is open again', async () => {
    await keyringMarksFor(secret).raise('usr_a', { counter: 3, digest: digestOf(3) });
    await loadedAgain(browser);
    // RED WHEN: a wallet that has not read its marks yet takes an old copy for the first one it ever saw.
    expect(() => keyringMarksFor(secret).markOf('usr_a')).toThrow(/has not read which saved keys/u);
    await walletStore().openRoot(walletIdOf(secret));
    expect(keyringMarksFor(secret).markOf('usr_a')?.counter).toBe(3);
  });

  it('keeps the word on the new key once it is said, and takes it only for the copy it holds', async () => {
    const { markOf, raise } = keyringMarksFor(secret);
    await raise('usr_a', { counter: 3, digest: digestOf(3) });
    await expect(raise('usr_a', { counter: 3, digest: digestOf(9), under: 2 })).rejects.toThrow();
    expect(markOf('usr_a')?.under).toBeUndefined();
    await raise('usr_a', { counter: 3, digest: digestOf(3), under: 2 });
    expect(markOf('usr_a')?.under).toBe(2);
    // RED WHEN: a later count without the word takes it away, which would let the old key open a copy again.
    await raise('usr_a', { counter: 4, digest: digestOf(4) });
    expect(markOf('usr_a')).toEqual({ person: 'usr_a', counter: 4, digest: digestOf(4), under: 2 });
  });

  it('names no person outside its seal', async () => {
    await keyringMarksFor(secret).raise('usr_a', { counter: 3, digest: digestOf(3) });
    expect(await allKept(browser)).not.toContain('usr_a');
  });

  it('that is damaged reads as none, so nobody is locked out', async () => {
    await rowPutAt('usr_a', { person: 'usr_a', counter: -1 });
    expect(keyringMarksFor(secret).markOf('usr_a')).toBeNull();
    const told = vi.fn();
    const { raise } = keyringMarksFor(secret, told);
    // RED WHEN: an older copy may be taken for the newest one, and the person hears nothing of it; or hears it for ever.
    await raise('usr_b', { counter: 1, digest: digestOf(1) });
    expect(told).not.toHaveBeenCalled();
    await raise('usr_a', { counter: 1, digest: digestOf(1) });
    await raise('usr_a', { counter: 2, digest: digestOf(2) });
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('that says nothing new is not written, so a full browser opens again what it opened before', async () => {
    const same = copyAt(3);
    const openedAgain = () => opening(3, same);
    await openedAgain().noted;
    browser.fill('for-good');
    await expect(opening(4).noted).rejects.toMatchObject({ code: 'full' });
    // RED WHEN: a person with no space left cannot open a company whose mark is right already.
    const again = openedAgain();
    await again.noted;
    expect(again.readOnly).toBe(false);
  });
});

describe('opening saved keys', () => {
  it('opens an older or another copy to read only, once a newer one was noted', async () => {
    await opening(3).noted;
    expect(opening(2).readOnly).toBe(true);
    expect(opening(3).readOnly).toBe(true);
    expect(opening(4).readOnly).toBe(false);
  });

  it('refuses what waits for the note where the note cannot be saved', async () => {
    browser.fill('for-good');
    // RED WHEN: an act goes on to send though this device may take an older copy for the newest one next time.
    await expect(opening(3).noted).rejects.toMatchObject({ code: 'full' });
  });

  it('counts a copy that the service kept, though its note cannot be saved here', async () => {
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const held = opening(3);
    await held.noted;
    const again = held.seal((keyring) => keyring);
    browser.fill('for-good');
    // RED WHEN: a seat that the service keeps already is told as failed.
    expect(() => again.kept(8)).not.toThrow();
    await vi.waitFor(() => expect(said).toHaveBeenCalled());
    expect(held.seal((keyring) => keyring).ifVersion).toBe(8);
    said.mockRestore();
  });

  it.each(['done', 'stopped'])(
    'says to look, in an act that is %s, where the mark it met cannot be read',
    async (end) => {
      await rowPutAt('usr_a', 'damaged');
      const { ended, says, more } = await runAction({
        definition: {
          headline: 'ask.act.headline',
          shown: async () => [],
          checks: [],
          check: async () => null,
          steps: () => [
            {
              title: { key: 'x' },
              run: async ({ keyring }) => {
                keyring?.open();
                await keyring?.noted?.();
                if (end === 'stopped') throw new Error('it could not go on');
              }
            }
          ]
        },
        request: {
          ...anActRequest({ name: 'set-recovery-window', fields: {} }, Date.now() + 1_200_000),
          ...ASK,
          keyring: { sealed: copyAt(3), version: 7 }
        },
        channel: anActingChannel({ call: () => Promise.reject(new Error('it asks for nothing')) }),
        held: { identity, secret },
        stop: new AbortController().signal
      });
      // RED WHEN: an act on what may be an older copy of the saved keys ends as if nothing were in doubt.
      expect(ended.ended).toBe(end);
      expect([says, ...more]).toContainEqual({ key: 'act.saved-keys.mark-unread' });
    }
  );
});
