// @vitest-environment jsdom
/** A browser that holds what earlier versions of the wallet kept: none of it is read, and a new wallet begins beside it. */
import type * as Identity from 'midnight-identity';
import { newSecret } from 'midnight-identity/keys/derivation';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { openTheStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './app.js';
import { NETWORK } from './config.js';
import { SessionProvider } from './session.js';
import { cleanup, render, screen, waitFor } from './testing/render.js';

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));
vi.mock('midnight-identity', async (importOriginal) => ({ ...(await importOriginal<typeof Identity>()) }));

/** Every name an earlier version kept something of a wallet under. */
const OLD_KEYS = [
  'midnight-identity:pending-sends',
  `midnight-identity:terms:${NETWORK}`,
  'midnight-identity:wallets',
  'midnight-identity:passkeys',
  'midnight-identity:created',
  'midnight-identity:secured',
  'midnight-identity:subwallets',
  'midnight-identity:wallet-name',
  'midnight-identity:keyring',
  'midnight-identity:profile',
  'midnight-identity:profile:0a1b',
  'midnight-identity:signed-in:0a1b',
  'midnight-identity:picked-for:0a1b',
  'midnight-identity:w1:passkeys',
  'midnight-identity:w1:wallet-name'
];
const OLD_DATABASE = 'midnight-identity';

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  localStorage.clear();
  browser = testBrowser();
  await new Promise<void>((resolve) => {
    const old = browser.factory.open(OLD_DATABASE, 1);
    old.onupgradeneeded = () => {
      old.result.createObjectStore('vault').put({ sealed: newSecret() }, 'root');
    };
    old.onsuccess = () => {
      old.result.close();
      resolve();
    };
  });
  for (const name of OLD_KEYS) localStorage.setItem(name, '{"walletId":"w1","name":"Company"}');
});

describe('a browser with an earlier version’s wallet in it', () => {
  it('shows the welcome screen, reads no old name and makes no key', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem');
    const written = vi.spyOn(Storage.prototype, 'setItem');
    const opened = vi.spyOn(browser.factory, 'open');
    const made = vi.spyOn(crypto.subtle, 'generateKey');
    const before = OLD_KEYS.map((name) => localStorage.getItem(name));
    read.mockClear();
    openTheStore(() => browser.factory);
    window.location.hash = '#/';
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await waitFor(() => expect(screen.queryByText('Reading your wallets…')).toBeNull());
    expect(await screen.findByRole('button', { name: /create/iu })).toBeTruthy();
    expect(document.body.textContent).not.toContain('Company');
    // RED WHEN: an old name is looked at, or a key is made for a person who only opened the page.
    expect(read.mock.calls.map(([name]) => name).filter((name) => OLD_KEYS.includes(name))).toEqual([]);
    expect(written.mock.calls.filter(([name]) => name.startsWith('midnight-identity:'))).toEqual([]);
    const named = () => new Set(opened.mock.calls.map(([name]) => name));
    await vi.waitFor(() => expect(named()).toEqual(new Set(['midnight-wallet', 'midnight-wallet-cache'])));
    expect(made).not.toHaveBeenCalled();
    expect(OLD_KEYS.map((name) => localStorage.getItem(name))).toEqual(before);
    for (const spy of [read, written, opened, made]) spy.mockRestore();
  });
});

/** The shipping files of these folders whose code, comments aside, holds `what`. */
const filesNaming = async (what: RegExp, roots: readonly string[]): Promise<string[]> => {
  const fs = await import('node:fs/promises');
  const naming: string[] = [];
  for (const root of roots)
    for (const file of await fs.readdir(root, { recursive: true })) {
      if (!/\.tsx?$/u.test(file) || /\.test\.|test-support|test-setup|^testing\//u.test(file)) continue;
      const code = (await fs.readFile(`${root}/${file}`, 'utf8')).replace(/\/\*[\s\S]*?\*\/|\/\/.*/gu, '');
      if (what.test(code)) naming.push(`${root}/${file}`);
    }
  return naming;
};

describe('what an earlier version kept of a vault’s money and a company’s records', () => {
  it('is named nowhere', async () => {
    const roots = ['apps/wallet/src', 'apps/web/src', 'packages/identity/src', 'packages/web-shared/src'];
    // RED WHEN: shipping code names one of the two old databases.
    expect(await filesNaming(/vault-operations-in-flight|record-tree-kept['"]/u, roots)).toEqual([]);
  });
});
