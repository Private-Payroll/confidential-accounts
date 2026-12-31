// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { act, fireEvent, render, screen, waitFor } from './testing/render.js';
import { assertionFixture } from './testing/session-probe.js';

/* FRAMED BY THE PAGE IT WAS BUILT FOR. */
vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
  Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: () => undefined } });
});

vi.mock('midnight-identity', async (importOriginal) => {
  const actual = await importOriginal<typeof Identity>();
  return { ...actual, verifyAssertion: vi.fn() };
});
vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { Buffer as PolyfillBuffer } from 'buffer/';
import type * as Identity from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { App } from './app.js';
import { SessionProvider, useSession } from './session.js';
import { aFreshBrowser, aWalletHere } from './testing/wallets-here.js';

/** Inside the application the wallet is an approval and nothing else, with no bar and no footer: one line names its
 * own address, so a person can see whose page is in the frame. */
let browser: TestBrowser;
beforeEach(async () => {
  browser = await aFreshBrowser();
});

describe('a wallet inside the page it was built for', () => {
  it("the approval route renders, bare, with the wallet's own address on it", () => {
    window.location.hash = '#/approve';
    const { unmount } = render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    expect(document.querySelector('[data-framed-refusal]')).toBeNull();
    expect(document.querySelector('[data-framed]')).not.toBeNull();
    expect(document.querySelector('header')).toBeNull();
    expect(document.querySelector('footer')).toBeNull();
    expect(document.querySelector('[data-framed-origin]')?.textContent).toContain('https://identity.payroll.example');
    unmount();
  });

  for (const hash of ['#/settings', '#/recover', '#/words', '#/home', '#/kit']) {
    it(`${hash} is refused inside the frame`, () => {
      window.location.hash = hash;
      const { unmount } = render(
        <SessionProvider>
          <App />
        </SessionProvider>
      );
      expect(document.querySelector('[data-framed-refusal]'), hash).not.toBeNull();
      expect(document.querySelectorAll('button')).toHaveLength(0);
      unmount();
    });
  }
});

describe('a wallet with no passkey, inside the frame', () => {
  it('is answered for by the approval route, where nothing makes one', async () => {
    await aWalletHere({ passkeys: [] });
    window.location.hash = '#/approve';
    const { unmount } = render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    await waitFor(() => expect(document.querySelector('[data-framed]')).not.toBeNull());
    expect(document.querySelector('[data-framed-refusal]')).toBeNull();
    /* RED WHEN: the application's page can have a passkey made for a wallet that is here. */
    expect(document.body.textContent).not.toMatch(/new passkey/iu);
    unmount();
  });
});

/** Stands in for the ask whose approval opens the wallet in the frame. */
function Opens() {
  const { unlock } = useSession();
  return (
    <button type="button" onClick={() => void unlock()}>
      opens
    </button>
  );
}

describe('the cover over a wallet that is gone, inside the frame', () => {
  it('offers to keep it here, draws no link the frame refuses, and stays whatever the address says', async () => {
    const id = await aWalletHere();
    window.location.hash = '#/approve';
    vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-1'));
    vi.mocked(verifyAssertion).mockImplementation((_a, passkey) =>
      Promise.resolve({ personHandle: 'p', signCount: 1, userVerified: true, backedUpNow: false, passkey })
    );
    render(
      <SessionProvider>
        <App />
        <Opens />
      </SessionProvider>
    );
    fireEvent.click(screen.getByText('opens'));
    await waitFor(() => expect(walletStore().of(id).drawn(WalletKinds.marks)).not.toBeNull());
    await browser.clearSiteData();
    fireEvent.click(await screen.findByText('Use your passkey'));
    await screen.findByText('Keep my wallet in this browser');
    /* RED WHEN: the frame offers a way that takes the cover, and with it the last copy of the wallet, away. */
    expect(screen.queryByText('Make recovery pieces now')).toBeNull();
    for (const hash of ['#/secure', '#/settings', '#/kit']) {
      act(() => {
        window.location.hash = hash;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(screen.getByText('Keep my wallet in this browser'), hash).toBeTruthy();
    }
  });
});
