// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): undefined => undefined,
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

/* jsdom is its own realm: Node's `Buffer` fails the crypto libraries'
 * `instanceof Uint8Array` checks under it. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type { Passkey } from 'midnight-identity/passkey/verify';

import { App } from '../app.js';
import { SessionProvider } from '../session.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';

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

/** An unlocked wallet, through the real unlock — no phase is faked. */
async function unlocked(): Promise<void> {
  await aWalletHere({ secret: newSecret(), passkeys: [passkeyFixture('cred-1')] });
  vi.mocked(usePasskey).mockResolvedValue({
    credentialId: 'cred-1',
    clientDataJSON: new Uint8Array(),
    authenticatorData: new Uint8Array(),
    signature: new Uint8Array(),
    userHandle: 'person-1'
  });
  vi.mocked(verifyAssertion).mockResolvedValue({
    personHandle: 'person-1',
    signCount: 1,
    userVerified: true,
    backedUpNow: false,
    passkey: passkeyFixture('cred-1')
  });
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  fireEvent.click(screen.getByText('Unlock with your passkey'));
  await screen.findByText('Every wallet');
}

const sidebar = (): HTMLElement | null => document.querySelector('[data-slot="sidebar"]');
const trigger = (): HTMLElement | null => document.querySelector('[data-slot="sidebar-trigger"]');
const footer = (): HTMLElement | null => document.querySelector('[data-slot="sidebar-footer"]');
const headerChip = (): HTMLElement | null => document.querySelector('header [data-account]');
const footerChip = (): HTMLElement | null => document.querySelector('[data-slot="sidebar-footer"] [data-account]');

const commandB = (): void => {
  fireEvent.keyDown(window, { key: 'b', metaKey: true });
};

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '#/';
  await aFreshBrowser();
});

describe('the fold control is outside the thing it folds — the whole point', () => {
  it('lives in the place header, not in the sidebar', async () => {
    await unlocked();
    const control = trigger();
    expect(control).not.toBeNull();
    /* IN a header... */
    expect(control?.closest('header')).not.toBeNull();
    /* ...and NOT inside the sidebar. */
    expect(sidebar()?.contains(control!)).toBe(false);
  });

  it('is still in the header once the sidebar is folded — it does not fold away with it', async () => {
    await unlocked();
    fireEvent.click(trigger()!);
    await waitFor(() => {
      expect(sidebar()?.getAttribute('data-state')).toBe('collapsed');
    });
    const control = trigger();
    expect(control).not.toBeNull();
    expect(control?.closest('header')).not.toBeNull();
    expect(sidebar()?.contains(control!)).toBe(false);
  });

  it('says what it will do and what it controls, in both states', async () => {
    await unlocked();
    expect(trigger()?.getAttribute('aria-label')).toBe('Hide the sidebar');
    expect(trigger()?.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(trigger()!);
    await waitFor(() => expect(trigger()?.getAttribute('aria-expanded')).toBe('false'));
    /* Not "Sidebar hidden" — a control names the ACTION, not the state it is
     * looking at, or pressing it reads as confirming what is already true. */
    expect(trigger()?.getAttribute('aria-label')).toBe('Show the sidebar');
  });

  it('and the keyboard shortcut folds it too', async () => {
    await unlocked();
    expect(sidebar()?.getAttribute('data-state')).toBe('expanded');
    commandB();
    await waitFor(() => expect(sidebar()?.getAttribute('data-state')).toBe('collapsed'));
    commandB();
    await waitFor(() => expect(sidebar()?.getAttribute('data-state')).toBe('expanded'));
  });
});

describe('a ceremony has no way out of itself', () => {
  it('a flow gets no sidebar and no fold control', async () => {
    await unlocked();
    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');
    expect(sidebar()).toBeNull();
    expect(trigger()).toBeNull();
  });

  /* RED WHEN: the sidebar's provider is mounted around a ceremony, and with it the shortcut's listener. */
  it('and Cmd/Ctrl+B does nothing inside one — the shortcut is not a door', async () => {
    await unlocked();
    /* Fold it first, so there is a stored value to be disturbed. */
    fireEvent.click(trigger()!);
    await waitFor(() => expect(localStorage.getItem('identity-ui:rail')).toBe('collapsed'));

    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');

    /* Nothing that listens for the key is on the page. */
    expect(document.querySelector('[data-slot="sidebar-wrapper"]')).toBeNull();
    commandB();
    commandB();
    commandB();
    /* An odd number of presses. If anything were listening, this would have
     * flipped — and a ceremony would have written a navigation preference. */
    expect(localStorage.getItem('identity-ui:rail')).toBe('collapsed');
    expect(sidebar()).toBeNull();
    expect(document.querySelectorAll('nav[aria-label="Places"]')).toHaveLength(0);
    expect(screen.getByText('Cut the account into pieces')).toBeTruthy();
  });
});

describe('the wallet switcher moved into the footer', () => {
  it('the footer carries a chip, and so does the header — one for each layout', async () => {
    await unlocked();
    expect(footer()).not.toBeNull();
    expect(footerChip()).not.toBeNull();
    expect(headerChip()).not.toBeNull();
  });

  it('and the two can never name different wallets, in the chrome', async () => {
    await unlocked();
    expect(footerChip()?.getAttribute('data-account')).toBe('0');
    expect(headerChip()?.getAttribute('data-account')).toBe('0');

    /* Switched from the home screen's own control, which opens the same switcher. */
    fireEvent.click(screen.getByText('Switch wallet'));
    const row = document.querySelector('[role="dialog"] [data-wallet-row][data-account="4"]');
    fireEvent.click(row!);

    await waitFor(() => {
      expect(footerChip()?.getAttribute('data-account')).toBe('4');
    });
    expect(headerChip()?.getAttribute('data-account')).toBe('4');
    expect(footerChip()?.textContent).toContain('Subwallet 4');
    expect(headerChip()?.textContent).toContain('Subwallet 4');
  });

  it('opens the same switcher, with the main wallet and accounts 1 to 10 in it', async () => {
    await unlocked();
    fireEvent.click(footerChip()!);
    await screen.findByText('Which wallet');
    fireEvent.click(screen.getByText('Show every slot'));

    const offered = [...document.querySelectorAll('[role="dialog"] button[data-account]')]
      .map((row) => Number(row.getAttribute('data-account')))
      .sort((a, b) => a - b);
    /* RED WHEN: a slot that may hold money is not offered. */
    expect(offered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('the navigation never reaches the printed page', () => {
  it('both navigations and the place header are print:hidden', async () => {
    await unlocked();
    /* The page's own print style hides everything but the piece. The sidebar says so itself too, whatever that style covers. */
    /* The kit's sidebar is two boxes, the column and the space it keeps beside
     * the page, so the frame hides both by the sidebar's own mark. */
    expect(document.querySelector('[data-slot="sidebar-wrapper"]')?.className).toContain(
      'print:**:data-[slot=sidebar]:hidden'
    );
    const bar = document.querySelector('nav[aria-label="Places"]:not([data-collapsed])');
    expect(bar?.className).toContain('print:hidden');
    expect(document.querySelector('header')?.className).toContain('print:hidden');
  });
});
