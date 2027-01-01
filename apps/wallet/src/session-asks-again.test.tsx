// @vitest-environment jsdom
/** The passkey asked again in an open wallet: whose, for what, and how long the answer is worth anything. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { askToPair, beginOffer, newSecret, revealAndShow, type Secret } from 'midnight-identity';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AskWhy, Proved } from './session/proved.js';
import { walletSealedFor } from './session/sealed-for.js';
import { anOpenSession, reachesPhase } from './testing/open-session.js';
import { act, cleanup } from './testing/render.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

beforeEach(async () => {
  await aFreshBrowser();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const cancelled = () => Promise.reject(new DOMException('', 'NotAllowedError'));

describe('a passkey asked again', () => {
  it('offers only the open wallet’s, each with the ways it was saved with', async () => {
    await aWalletHere({ name: 'Another', passkeys: [testPasskey('cred-other')] });
    const { now, prompt } = await anOpenSession();
    await act(() => now().askAgain('send'));
    /* RED WHEN: another wallet’s passkey, or a phone in place of this device, is offered. */
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt.mock.lastCall?.[0].publicKey.allowCredentials).toMatchObject([{ transports: ['internal'] }]);
    expect(prompt.mock.lastCall?.[0].publicKey.allowCredentials).toHaveLength(1);
  });

  it('is offered every way when a cloud may have copied it to another device', async () => {
    const { now, prompt } = await anOpenSession({ syncs: true });
    await act(() => now().askAgain('send'));
    /* RED WHEN: a person whose passkey is on their phone now can unlock and never send. */
    expect(prompt.mock.lastCall?.[0].publicKey.allowCredentials?.[0]).not.toHaveProperty('transports');
  });

  it('serves once, for its own wallet and its own reason', async () => {
    const { now, walletId } = await anOpenSession();
    const proved = (why: AskWhy) => act(() => now().askAgain(why));
    const once = await proved('send');
    expect(once).not.toBeNull();
    expect(() => once?.use('send', walletId)).not.toThrow();
    /* RED WHEN: one passkey sends two payments, sends from another wallet, or sends though it was asked for the pieces. */
    expect(() => once?.use('send', walletId)).toThrow(/nothing was done/u);
    const elsewhere = await proved('send');
    expect(() => elsewhere?.use('send', 'another wallet')).toThrow(/nothing was done/u);
    const pieces = await proved('make-pieces');
    expect(() => pieces?.use('send', walletId)).toThrow(/nothing was done/u);
    expect(() => pieces?.use('make-pieces', walletId)).toThrow(/nothing was done/u);
  });

  it('seals the open wallet for another device once, and no other wallet', async () => {
    const secret = newSecret();
    const { now } = await anOpenSession({ secret });
    const { pending } = beginOffer(askToPair(Date.now()).code, Date.now());
    revealAndShow(pending, toBase64Url(new Uint8Array(16)), Date.now());
    pending.saidToMatch(Date.now());
    const seals = async (which: Secret, kept?: Proved<'add-device'>): Promise<Proved<'add-device'>> => {
      const proved = kept ?? (await act(() => now().askAgain('add-device')));
      if (proved === null) throw new Error('the passkey was not used');
      await walletSealedFor(proved, pending, which);
      return proved;
    };
    const used = await seals(secret);
    /* RED WHEN: one passkey sends the wallet to a second device, or sends a wallet that it was not asked for. */
    await expect(seals(secret, used).then(() => 'sealed')).rejects.toThrow(/nothing was done/u);
    await expect(seals(newSecret()).then(() => 'sealed')).rejects.toThrow(/nothing was done/u);
  });

  it('that is not used changes nothing', async () => {
    const { now, prompt } = await anOpenSession();
    const { phase } = now();
    prompt.mockImplementationOnce(cancelled);
    expect(await act(() => now().askAgain('send'))).toBeNull();
    expect(now().phase === phase).toBe(true);
    expect(now().error).toBeNull();
  });

  it('is worth nothing once the wallet is locked, even after it is open again', async () => {
    const { now, prompt, walletId } = await anOpenSession();
    const before = await act(() => now().askAgain('send'));
    let answer = (): void => undefined;
    const signs = prompt.getMockImplementation();
    prompt.mockImplementationOnce(async (asked) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return signs?.(asked);
    });
    const asking = now().askAgain('send');
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    act(() => now().lock());
    await reachesPhase(now, 'locked');
    await act(() => now().unlock());
    await reachesPhase(now, 'unlocked');
    answer();
    /* RED WHEN: a prompt left open over a lock sends from whatever wallet is open when it is answered. */
    expect(await act(() => asking)).toBeNull();
    expect(() => before?.use('send', walletId)).toThrow(/nothing was done/u);
  });

  it('is taken from a security key, which does not say whose it is when it is asked for by name', async () => {
    const { now } = await anOpenSession({ saysWhose: false });
    /* RED WHEN: a person whose passkey is on a security key can never send. */
    expect(await act(() => now().askAgain('send'))).not.toBeNull();
  });

  it('is not asked at all where this browser knows none, and says what brings the wallet back', async () => {
    const { now, prompt } = await anOpenSession();
    vi.spyOn(walletStore(), 'passkeysOf').mockReturnValue([]);
    /* RED WHEN: an empty list is sent, and any passkey for this site answers. */
    await expect(now().askAgain('send')).rejects.toThrow(/24 words, your recovery pieces/u);
    expect(prompt).not.toHaveBeenCalled();
  });
});

it('is taken by the one place that cuts a wallet into pieces, seals it for a device or spells its words, and nothing else does', () => {
  const src = import.meta.dirname;
  const does = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/u.test(name) && !/\.test(-support)?\./u.test(name))
    .filter((name) => /\b(?:splitSecret|sealKeys|wordsFromSecret)\b/u.test(readFileSync(join(src, name), 'utf8')));
  /* RED WHEN: a later screen hands the wallet over without its passkey asked for it. */
  expect(does.sort()).toEqual(['session/asked-first.ts', 'session/sealed-for.ts']);
});
