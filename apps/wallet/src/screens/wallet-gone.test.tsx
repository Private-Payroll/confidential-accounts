// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import type * as Identity from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import { type TestBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { openTheStore, walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from '../app.js';
import { SessionProvider } from '../session.js';
import { act, cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { assertionFixture } from '../testing/session-probe.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';

/* What a person sees when their open wallet is taken from this browser, and when the browser gives no wallet to read. */
vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));
vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyAssertion: vi.fn() };
});

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  window.location.hash = '#/';
  browser = await aFreshBrowser();
  vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-1'));
  vi.mocked(verifyAssertion).mockImplementation((_a, passkey) =>
    Promise.resolve({ personHandle: 'p', signCount: 1, userVerified: true, backedUpNow: false, passkey })
  );
});

const mount = (): void => {
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
};
const goTo = (hash: string): void => {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
};
const buttons = (): (string | null)[] => screen.queryAllByRole('button').map((b) => b.textContent);

const opened = async (): Promise<string> => {
  const id = await aWalletHere({ secret: newSecret(), passkeys: [testPasskey('cred-1')] });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /unlock/i }));
  await waitFor(() => expect(document.querySelector('[data-page-body] h1')).toBeTruthy());
  await waitFor(() => expect(screen.queryByRole('button', { name: /unlock/i })).toBeNull());
  return id;
};
/** An open wallet whose data is then cleared under it. */
const coveredOver = async (): Promise<string> => {
  const id = await opened();
  await browser.clearSiteData();
  await screen.findByText('Your wallet is no longer in this browser');
  return id;
};

describe('the cover over a wallet that is gone from this browser', () => {
  it('OFFERS NOTHING OF THE WALLET UNTIL A PASSKEY IS PROVED, AND NEVER A LOCK', async () => {
    const id = await coveredOver();
    // RED WHEN: a person who clears the data is offered the wallet, or a Lock that would drop the last copy
    expect(buttons()).toEqual(['Use your passkey']);
    for (const hash of ['#/secure', '#/settings', '#/send', '#/recover', '#/approve']) {
      goTo(hash);
      expect(screen.getByText('Your wallet is no longer in this browser')).toBeTruthy();
      expect(buttons()).toEqual(['Use your passkey']);
    }
    goTo('#/');
    fireEvent.click(screen.getByText('Use your passkey'));
    await screen.findByText('Keep my wallet in this browser');
    expect(buttons()).toEqual(['Keep my wallet in this browser']);
    // RED WHEN: pieces are offered before the wallet is kept, when this browser cannot record where they are
    expect(screen.queryByText('Make recovery pieces now')).toBeNull();
    fireEvent.click(screen.getByText('Keep my wallet in this browser'));
    await waitFor(() =>
      expect(
        walletStore()
          .wallets()
          .map((w) => w.id)
      ).toEqual([id])
    );
    await waitFor(() => expect(screen.queryByText('Your wallet is no longer in this browser')).toBeNull());
  });

  it('OFFERS THE RECOVERY PIECES WHERE THIS BROWSER WILL NOT KEEP THE WALLET', async () => {
    await coveredOver();
    fireEvent.click(screen.getByText('Use your passkey'));
    await screen.findByText('Keep my wallet in this browser');
    browser.fill('for-good');
    fireEvent.click(screen.getByText('Keep my wallet in this browser'));
    // RED WHEN: a person whose browser is full has no way left to save the last copy
    await screen.findByText('Make recovery pieces now');
    goTo('#/secure');
    expect(screen.queryByText('Your wallet is no longer in this browser')).toBeNull();
  });

  it('IS NOT LEFT BY A RELOAD WITHOUT THE BROWSER ASKING FIRST', async () => {
    const leaves = (): boolean => window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await opened();
    expect(leaves()).toBe(true);
    await browser.clearSiteData();
    await screen.findByText('Your wallet is no longer in this browser');
    // RED WHEN: one press of reload destroys what may be the last copy of a wallet
    expect(leaves()).toBe(false);
    fireEvent.click(screen.getByText('Use your passkey'));
    fireEvent.click(await screen.findByText('Keep my wallet in this browser'));
    await waitFor(() => expect(screen.queryByText('Your wallet is no longer in this browser')).toBeNull());
    expect(leaves()).toBe(true);
  });

  it('OFFERS THE OTHER WAYS BACK ALONE WHERE THIS TAB HOLDS NO PASSKEY', async () => {
    const id = await opened();
    /* A recovery in another tab takes the passkeys away before the data is cleared. */
    const other = browser.tab();
    await other.landWallet({ root: await other.openRoot(id), arrived: 'recovered', passkeys: [], seen: [id] });
    await waitFor(() => expect(walletStore().passkeysOf(id)).toEqual([]));
    await browser.clearSiteData();
    await screen.findByText(/This tab holds no passkey for the wallet/);
    // RED WHEN: a wallet whose passkey this tab cannot prove is offered all the same
    expect(buttons()).toEqual([]);
    expect(screen.getByText('From your recovery pieces').getAttribute('href')).toMatch(/#\/recover$/);
    expect(screen.getByText('From another device that has it').getAttribute('href')).toMatch(/#\/add-device$/);
  });
});

describe('a browser that gives no wallet to read', () => {
  it('SAYS THAT IT IS READING, THEN WHY IT CANNOT, AND TRIES AGAIN WHEN ASKED', async () => {
    await aWalletHere();
    let refuses = true;
    openTheStore(() => {
      if (refuses) throw new DOMException('', 'SecurityError');
      return browser.factory;
    });
    mount();
    // RED WHEN: a person whose wallets are still being read is offered a first wallet
    expect(screen.getByRole('status').textContent).toBe('Reading your wallets…');
    expect(buttons()).toEqual([]);
    await screen.findByText('This browser will not open your wallet');
    expect(buttons()).toEqual(['Try again']);
    refuses = false;
    fireEvent.click(screen.getByText('Try again'));
    await screen.findByRole('button', { name: /unlock/i });
  });
});
