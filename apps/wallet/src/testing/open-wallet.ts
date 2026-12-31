/** A wallet kept and open, with its own details, for a screen that a test draws by itself. */
import { waitFor } from '@testing-library/react';
import type { Secret } from 'midnight-identity/keys/derivation';
import { type Profile, releasesOf } from 'midnight-identity/profile/model';
import { changeProfile, loadProfile } from 'midnight-identity/profile/store';
import { walletIdOf, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { vi } from 'vitest';

import { pickedHere } from '../lib/signed-in-here.js';
import { aFreshBrowser, aWalletHere } from './wallets-here.js';

/** A new browser that keeps this wallet, open as after an unlock. Call it before each test. */
export async function aBrowserWith(secret: Secret): Promise<TestBrowser> {
  const browser = await aFreshBrowser();
  await walletStore().openRoot(await aWalletHere({ secret }));
  return browser;
}

const recordsOf = (secret: Secret) => walletStore().of(walletIdOf(secret));

export const keepDetails = (secret: Secret, profile: Profile): Promise<Profile> =>
  changeProfile(recordsOf(secret), () => profile);

/** The details as they are kept, which a test expects to be there. */
export async function detailsOf(secret: Secret): Promise<Profile> {
  const opened = await loadProfile(recordsOf(secret));
  if (opened.of !== 'profile') throw new Error(`the wallet keeps no details that open: ${opened.of}`);
  return opened.profile;
}

/** Longer than a busy machine needs, and short enough that a save which never comes fails its test. */
const LIMIT = { timeout: 8_000 };

/** How many lines are kept of what a site was shown or given: each thing sent to it and each key released to it. */
async function linesKept(secret: Secret, origin: string): Promise<number> {
  const opened = await loadProfile(recordsOf(secret));
  if (opened.of !== 'profile') return 0;
  const shown = opened.profile.grants.filter((g) => g.recipient.origin === origin).flatMap((g) => g.disclosures);
  return shown.length + releasesOf(opened.profile).filter((r) => r.recipient.origin === origin).length;
}

/**
 * Call before the press, and what it answers after. The screen answers the page first and writes its line later, waited
 * for by nothing, so a test that ends without this can leave the write to finish after its page has gone.
 */
export function aLineKeptFor(secret: Secret, origin: string): () => Promise<void> {
  // Asked for before the press, so the store reads it before it takes the press's own change.
  const before = linesKept(secret, origin);
  return () =>
    waitFor(async () => {
      if ((await linesKept(secret, origin)) <= (await before))
        throw new Error(`the wallet never wrote down what it showed or gave ${origin}`);
    }, LIMIT);
}

/** Waits until the wallet picked for a page is noted, which the window does not wait for. */
export const thePickKept = (origin: string, walletId: string): Promise<void> =>
  waitFor(() => {
    if (pickedHere(origin) !== walletId) throw new Error(`the wallet picked for ${origin} was never noted`);
  }, LIMIT);

/** For a save the store is to refuse, so no line is ever kept. Call before the press; what it answers waits for the save to end. */
export function aRefusedSave(walletId: string): () => Promise<void> {
  const store = walletStore();
  const of = store.of.bind(store);
  const saves: Promise<unknown>[] = [];
  const spy = vi.spyOn(store, 'of').mockImplementation((id) => {
    const records = of(id);
    const change: typeof records.change = (names, decide, worth) => {
      const saving = records.change(names, decide, worth);
      if (id === walletId && names.some(({ kind }) => kind === WalletKinds.profile)) saves.push(saving);
      return saving;
    };
    return { ...records, change };
  });
  return async () => {
    await waitFor(() => {
      if (saves.length === 0) throw new Error('the wallet never tried to save what it showed');
    }, LIMIT);
    await Promise.allSettled(saves);
    spy.mockRestore();
  };
}
