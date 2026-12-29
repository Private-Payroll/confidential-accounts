/** A wallet kept and open, with its own details, for a screen that a test draws by itself. */
import type { Secret } from 'midnight-identity/keys/derivation';
import type { Profile } from 'midnight-identity/profile/model';
import { changeProfile, loadProfile } from 'midnight-identity/profile/store';
import { walletIdOf } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { expect, vi } from 'vitest';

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
const LIMIT_MS = 8_000;

/** Call it before the press, and what it answers after: that waits until the details are kept otherwise than before. */
export function afterTheSave(secret: Secret): () => Promise<void> {
  // Asked for before the press, so the store reads it before it takes the press's own change.
  const before = loadProfile(recordsOf(secret)).then((opened) => JSON.stringify(opened));
  return () =>
    vi.waitFor(
      async () => expect(JSON.stringify(await loadProfile(recordsOf(secret)))).not.toBe(await before),
      LIMIT_MS
    );
}
