// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { act, cleanup, fireEvent, render, screen, waitFor } from './testing/render.js';

/* Each stored state opens its own screen: the real `App` over real storage, asserted as a person sees it. */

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

import { Buffer as PolyfillBuffer } from 'buffer/';
import type * as Identity from 'midnight-identity';
import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';
import type { Passkey } from 'midnight-identity/passkey/verify';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';

import { heldWallets } from './accounts/wallets-held.js';
import { App } from './app.js';
import { INDEXER_HOST } from './config.js';
import { SessionProvider } from './session.js';
import { aFreshBrowser, anotherTab, aWalletHere, rowEdited } from './testing/wallets-here.js';

let browser: TestBrowser;

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const passkeyFixture = (credentialId: string): Passkey => ({
  credentialId,
  personHandle: 'person-1',
  publicKeySpki: new Uint8Array([1, 2, 3]),
  algorithm: -7,
  signCount: 0,
  provenBySignIn: false,
  rpId: 'localhost',
  syncsToACloud: false,
  backedUpNow: false,
  transports: []
});

const anAssertionOf = (credentialId: string): Identity.AssertionInput => ({
  credentialId,
  clientDataJSON: new Uint8Array(),
  authenticatorData: new Uint8Array(),
  signature: new Uint8Array(),
  userHandle: 'person-1'
});

const mount = (): void => {
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
};

beforeEach(async () => {
  cleanup();
  window.location.hash = '#/';
  browser = await aFreshBrowser();
});

describe('each stored state renders its own screen', () => {
  it('nothing stored → welcome', () => {
    mount();
    expect(screen.getByText('Your wallet on Midnight.')).toBeTruthy();
  });

  it('account + passkeys → locked, with the replacement door as a secondary act', async () => {
    await aWalletHere({ secret: newSecret(), passkeys: [passkeyFixture('cred-1')] });
    mount();
    expect(screen.getByText('Welcome back.')).toBeTruthy();
    /* Where someone lands when the credential is deleted from a
     * platform keychain — the door must exist HERE too. */
    expect(screen.getByText('Make a new passkey for this wallet')).toBeTruthy();
  });

  it('account, no passkey record → the missing-passkey screen', async () => {
    await aWalletHere({ secret: newSecret(), passkeys: [] });
    mount();
    expect(screen.getByText(/It has no passkey yet/)).toBeTruthy();
    expect(screen.getByText('Make a new passkey for this wallet')).toBeTruthy();
  });

  it('account, DAMAGED passkey record → the same screen, damaged variant', async () => {
    await rowEdited(browser, await aWalletHere(), { passkeys: ['nonsense'] });
    mount();
    expect(screen.getByText(/Its passkey record is damaged/)).toBeTruthy();
    expect(screen.getByText('Make a new passkey for this wallet')).toBeTruthy();
    /* NOT the gravestone: the account behind this screen is alive. */
    expect(screen.queryByText(/can’t be opened here any/)).toBeNull();
  });

  it('unparseable keyring → broken, with the storage message', async () => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    mount();
    expect(screen.getByText(/can’t be opened here any/)).toBeTruthy();
    expect(screen.getByText(/damaged/)).toBeTruthy();
  });

  it('a yes to forgetting one damaged wallet is not left standing for the next one', async () => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    const shownFirst = await aWalletHere();
    await rowEdited(browser, shownFirst, { root: 'nonsense' });
    mount();
    fireEvent.click(screen.getByText('Start over…'));
    expect(screen.getByText('Forget this wallet')).toBeTruthy();
    await anotherTab(browser).forgetWallet(shownFirst);
    await waitFor(() => expect(heldWallets()).toHaveLength(1));
    // RED WHEN: the screen for the second wallet opens on the last button before it is forgotten.
    await waitFor(() => expect(screen.queryByText('Forget this wallet')).toBeNull());
    expect(screen.getByText('Start over…')).toBeTruthy();
  });

  it('broken does NOT own the two doors out of it: recover and add-device render', async () => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    window.location.hash = '#/add-device';
    mount();
    /* The receive flow, not the gravestone — its landing gate names what is
     * stored here before anything is replaced. */
    expect(screen.getByText('Move a wallet onto this machine.')).toBeTruthy();
    expect(screen.queryByText(/can’t be opened here any/)).toBeNull();
  });
});

describe('the recover route refuses to open over a live wallet', () => {
  it('unlocked with no session in flight: #/recover shows the wallet, not a gathering screen', async () => {
    /* A stale link or the Back button must not stand a person in front of a
     * primary button whose landing replaces the wallet that is open. */
    await aWalletHere({ secret: newSecret(), passkeys: [passkeyFixture('cred-1')] });
    vi.mocked(usePasskey).mockResolvedValue(anAssertionOf('cred-1'));
    vi.mocked(verifyAssertion).mockResolvedValue({
      personHandle: 'person-1',
      signCount: 0,
      userVerified: true,
      backedUpNow: false,
      passkey: passkeyFixture('cred-1')
    });
    mount();
    fireEvent.click(screen.getByText('Unlock with your passkey'));
    expect(await screen.findByText('Every wallet')).toBeTruthy();

    window.location.hash = '#/recover';
    /* Still the wallet — the gathering screen did not render. */
    expect(await screen.findByText('Every wallet')).toBeTruthy();
    expect(screen.queryByText('Recover an account.')).toBeNull();
  });
});

describe('navigation moves focus to the new screen — keyboard and screen reader', () => {
  it('a route change focuses the page body; the first render does not steal focus', async () => {
    mount();
    expect(await screen.findByText('Your wallet on Midnight.')).toBeTruthy();
    /* What the first screen does with focus is let finish before it is read. */
    await act(async () => Promise.resolve());
    expect(document.activeElement === document.querySelector('[data-page-body]')).toBe(false);
    window.location.hash = '#/recover';
    await screen.findByText('Recover an account.');
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-page-body]')));
  });
});

describe('recovery is resumable across navigation', () => {
  it('gathered pieces survive leaving the screen and coming back (and not a reload)', async () => {
    const { splitSecret: split } = await import('midnight-identity/recovery/pieces');
    const { toBase64Url: b64 } = await import('midnight-identity/passkey/bytes');
    const secret = newSecret();
    const set = await split(
      secret,
      [
        { label: 'A', holder: 'holder-a' },
        { label: 'B', holder: 'holder-b' }
      ],
      2
    );
    window.location.hash = '#/recover';
    mount();
    expect(await screen.findByText('Recover an account.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
      target: { value: b64(set.pieces[0]?.bytes ?? new Uint8Array()) }
    });
    fireEvent.change(screen.getByLabelText('Where this piece came from'), {
      target: { value: 'holder-a' }
    });
    fireEvent.click(screen.getByText('Add this piece'));
    expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();

    /* Leave for home, come back: the pieces gathered so far live in the provider. */
    window.location.hash = '#/';
    expect(await screen.findByText('Your wallet on Midnight.')).toBeTruthy();
    window.location.hash = '#/recover';
    expect(await screen.findByText('1 of 2 pieces.')).toBeTruthy();
  });
});

describe('the footer names the indexer the wallet reads balances from', () => {
  it('names the indexer and no longer claims there is no chain connection', () => {
    mount();
    const foot = document.querySelector('footer');
    /* RED WHEN the footer stops naming the indexer the wallet actually asks. */
    expect(foot?.textContent).toContain(INDEXER_HOST);
    expect(foot?.textContent).toContain('only when you ask');
    expect(foot?.textContent).not.toContain('No server, no chain connection');
  });
});
