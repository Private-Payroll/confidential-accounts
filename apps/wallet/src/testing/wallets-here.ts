/** A browser of its own for each test, with the wallet's store open in it and wallets kept as a person's would be. */
import { bytesToHex } from '@noble/hashes/utils.js';
import type { Secret } from 'midnight-identity/keys/derivation';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import type { Passkey } from 'midnight-identity/passkey/verify';
import {
  type Arrived,
  type Kind,
  OF_THE_BROWSER,
  walletIdOf,
  WalletKinds,
  type WalletStore
} from 'midnight-identity/store';
import { type TestBrowser, testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { PAYROLL_CACHES, PAYROLL_KINDS } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import { openTheStore, walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { vi } from 'vitest';

import { namedAs } from '../accounts/wallet-names.js';
import { openWallet } from '../accounts/wallets-held.js';

/** The browser of the test that runs. */
let current: TestBrowser | null = null;

/** A new browser with nothing in it, its store open and read. Call it before each test. */
export async function aFreshBrowser(): Promise<TestBrowser> {
  localStorage.clear();
  const browser = testBrowser();
  current = browser;
  await openTheStore(() => browser.factory).ready();
  return browser;
}

/** Loads the page again over the same browser: a store of its own, read afresh. */
export const loadedAgain = async (browser: TestBrowser): Promise<void> => {
  // Waits its turn behind what this page is still writing.
  await walletStore()
    .of(OF_THE_BROWSER)
    .read([{ kind: WalletKinds.openLast }]);
  await openTheStore(() => browser.factory).ready();
};

export interface WalletKept {
  readonly secret?: Secret;
  readonly passkeys?: readonly Passkey[];
  readonly name?: string;
  readonly arrived?: Arrived;
}

/** Keeps a wallet, locked, and answers its id. Without passkeys said, it opens with `cred-1`; one with none has lost them since. */
export async function aWalletHere({
  secret = newSecret(),
  passkeys = [testPasskey('cred-1')],
  name,
  arrived = 'made'
}: WalletKept = {}): Promise<string> {
  const store = walletStore();
  const seen = store.wallets().map((w) => w.id);
  const made = passkeys.length > 0 ? passkeys : [testPasskey('cred-gone')];
  const id = await store.landWallet({ root: secret, arrived, passkeys: made, records: namedAs(name), seen });
  store.closeRoot(id);
  openWallet(id);
  if (passkeys.length === 0 && current !== null) await rowEdited(current, id, { passkeys: [] });
  return id;
}

/** The secret kept for a wallet, read as an unlock reads it and closed again. */
export async function secretOf(id: string): Promise<Secret> {
  const secret = await walletStore().openRoot(id);
  walletStore().closeRoot(id);
  return secret;
}

/** Changes a wallet's row past the store, as damage or a lost key would leave it, and loads the page again. */
export async function rowEdited(
  browser: TestBrowser,
  id: string,
  over: Readonly<Record<string, unknown>>
): Promise<void> {
  const row = await browser.raw<object>('midnight-wallet', 'wallets', 'readonly', (s) => s.get(id));
  await browser.raw('midnight-wallet', 'wallets', 'readwrite', (s) => s.put({ ...row, ...over }, id));
  await loadedAgain(browser);
}

/** Another tab of the same browser. */
export const anotherTab = (browser: TestBrowser): WalletStore =>
  browser.tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });

/** Another tab with its modules loaded afresh and this wallet open in it: its own store, payment records and send engine. */
export async function aSecondTab(browser: TestBrowser, secret: Secret) {
  vi.resetModules();
  const theirs = await import('vaults-web-shared/the-wallets-store.js');
  const pending = await import('../chain/pending.js');
  const { runSend } = await import('../chain/send-engine.js');
  const store = theirs.openTheStore(() => browser.factory);
  await store.ready();
  await store.openRoot(walletIdOf(secret));
  return { ...pending, runSend, store };
}

/** The one row of a kind that keeps a single one for a wallet, or undefined. */
export async function rowKept(id: string, kind: Kind): Promise<unknown> {
  const [found] = await walletStore().of(id).read([{ kind }]);
  const row = found?.[0];
  return row?.whole === true ? row.value : undefined;
}

/** Puts a value in the place of that row, whatever it is, as damage would leave it. */
export const rowPut = (id: string, kind: Kind, value: unknown): Promise<void> =>
  walletStore()
    .of(id)
    .change([{ kind }], () => ({ put: [{ kind, value }], answer: undefined }));

/** Every row of the wallet's store as text, its bytes in each form they could be looked for. */
export async function allKept(browser: TestBrowser): Promise<string> {
  const rows = await Promise.all(
    ['wallets', 'records'].map((name) => browser.raw<unknown[]>('midnight-wallet', name, 'readonly', (s) => s.getAll()))
  );
  return JSON.stringify(rows, (_, value: unknown) =>
    value instanceof Uint8Array ? [bytesToHex(value), toBase64Url(value), [...value].join()] : value
  );
}
