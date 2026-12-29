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

const mount = (): void => {
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
};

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
  mount();
  fireEvent.click(screen.getByText('Unlock with your passkey'));
  await screen.findByText('Every wallet');
}

const navs = (): Element[] => [...document.querySelectorAll('nav[aria-label="Places"]')];
const chip = (): HTMLElement | null => document.querySelector('header [data-account]');

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '#/';
  await aFreshBrowser();
});

describe('a place is framed; a flow and a condition are not', () => {
  it('home gets the rail, the bar and the account chip', async () => {
    await unlocked();
    /* Both navigations are in the DOM; which one a person sees is the CSS
     * media query's answer, never JavaScript's. */
    expect(navs()).toHaveLength(2);
    expect(chip()).not.toBeNull();
    expect(document.querySelectorAll('main')).toHaveLength(1);
  });

  it('the securing flow gets no navigation — a ceremony has no way out of itself', async () => {
    await unlocked();
    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');
    expect(navs()).toHaveLength(0);
    expect(document.querySelectorAll('main')).toHaveLength(1);
  });

  /* A ceremony names its account, and offers no way to change it part-way. */
  it('the securing flow SHOWS the account chip — the ceremony names what it is about', async () => {
    await unlocked();
    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');
    const shown = chip();
    expect(shown).not.toBeNull();
    expect(shown?.getAttribute('data-account')).toBe('0');
    expect(shown?.textContent).toContain('Main wallet');
  });

  it('and it cannot be pressed — switching wallet mid-ceremony is an ordering fault', async () => {
    await unlocked();
    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');
    const shown = chip()!;
    /* A disabled button would still be a control, and would invite the press. */
    expect(shown.tagName).toBe('DIV');
    expect(shown.getAttribute('data-tappable')).toBe('false');
    expect(shown.getAttribute('tabindex')).toBeNull();
    fireEvent.click(shown);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(navs()).toHaveLength(0);
  });

  it('a condition — no account at all — gets neither', () => {
    mount();
    expect(screen.getByText('Your wallet on Midnight.')).toBeTruthy();
    expect(navs()).toHaveLength(0);
    expect(chip()).toBeNull();
  });

  it('the address book route is a real screen that says what will be there', async () => {
    await unlocked();
    window.location.hash = '#/address-book';
    await waitFor(() => {
      expect(document.querySelector('main h1')?.textContent).toBe('Contacts');
    });
    expect(document.querySelector('main')?.textContent).toContain('Not built yet');
    /* A destination, not a place: no navigation grew to hold it. */
    expect(navs()).toHaveLength(0);
  });

  it('the place still to come renders the not-built screen inside the frame', async () => {
    await unlocked();
    for (const [route, heading] of [['#/activity', 'Activity']] as const) {
      window.location.hash = route;
      await waitFor(() => {
        expect(document.querySelector('main h1')?.textContent).toBe(heading);
      });
      expect(document.querySelector('main')?.textContent).toContain('Not built yet');
      expect(navs()).toHaveLength(2);
    }
  });

  it('explore is a place with the same frame, and is a screen now', async () => {
    await unlocked();
    window.location.hash = '#/explore';
    await waitFor(() => {
      expect(document.querySelector('main h1')?.textContent).toBe('Explore');
    });
    /* The frame, asserted exactly as it was for both places before. */
    expect(navs()).toHaveLength(2);
    /* And what replaced the not-built screen: six named things, each carrying
     * the badge, and no fifth or seventh. */
    expect(document.querySelector('main')?.textContent).not.toContain('Not built yet');
    for (const name of ['ZK KYC', 'Proof of Personhood', 'Private Lottery', 'Whistleblow', 'Earn', 'Vote']) {
      expect(screen.getByText(name)).toBeTruthy();
    }
    expect(screen.getAllByText('Coming soon')).toHaveLength(6);
    /* Only what the screen itself put on the page: the header and the bottom bar have links of their own. */
    const page = document.querySelector<HTMLElement>('[data-slot="page-layout"]')!;
    expect(page).not.toBeNull();
    expect(page.querySelectorAll('a')).toHaveLength(0);
    expect(page.querySelectorAll('button')).toHaveLength(0);
  });

  it('settings is a place with the same frame, and is a screen now', async () => {
    await unlocked();
    window.location.hash = '#/settings';
    await waitFor(() => {
      expect(document.querySelector('main h1')?.textContent).toBe('Settings');
    });
    /* The frame, asserted exactly as it was for all three before. */
    expect(navs()).toHaveLength(2);
    /* And what replaced the not-built screen: its own sections. */
    expect(document.querySelector('main')?.textContent).not.toContain('Not built yet');
    expect(screen.getByRole('heading', { name: 'Passkeys', level: 2 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Network and hosts', level: 2 })).toBeTruthy();
  });
});

describe('the chip and the screen can never name different wallets', () => {
  it('a switch made on the home screen’s own bar moves the chip with it', async () => {
    await unlocked();
    expect(chip()?.getAttribute('data-account')).toBe('0');
    expect(chip()?.textContent).toContain('Main wallet');

    /* The home screen's own control, which opens the same switcher as the chip. */
    fireEvent.click(screen.getByText('Switch wallet'));
    const row = document.querySelector('[role="dialog"] [data-wallet-row][data-account="3"]');
    expect(row?.textContent).toContain('Subwallet 3');
    fireEvent.click(row!);

    /* The screen moved... */
    await waitFor(() => {
      /* `.wallet-bar` -> `[data-hero]`: the open wallet's card. Same attribute,
       * same value, new element. */
      expect(document.querySelector('[data-hero]')?.getAttribute('data-account')).toBe('3');
    });
    /* ...and so did the chrome, off the same stored record. */
    await waitFor(() => {
      expect(chip()?.getAttribute('data-account')).toBe('3');
    });
    expect(chip()?.textContent).toContain('Subwallet 3');
  });
});

describe('the switcher offers every wallet this interface has, and only those', () => {
  it('the main wallet and accounts 1 to 10, and nothing else', async () => {
    await unlocked();
    const trigger = chip();
    expect(trigger).not.toBeNull();
    fireEvent.click(trigger!);
    await screen.findByText('Which wallet');
    fireEvent.click(screen.getByText('Show every slot'));

    const offered = [...document.querySelectorAll('[role="dialog"] button[data-account]')]
      .map((row) => Number(row.getAttribute('data-account')))
      .sort((a, b) => a - b);
    expect(offered).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});
