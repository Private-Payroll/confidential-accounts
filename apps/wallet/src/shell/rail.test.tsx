// @vitest-environment jsdom
import type * as Identity from 'midnight-identity';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { found } from '../testing/found.js';
import { cleanup, fireEvent, render, screen, waitFor } from '../testing/render.js';
import { verifiedAs } from '../testing/session-probe.js';
import { assertionFixture } from '../testing/session-probe.js';

/* The folding rail and the theme list: a fold is remembered, a folded place still says its name, and the theme that
 * is on is always written. */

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
import { verifyAssertion } from 'midnight-identity';
import { usePasskey } from 'midnight-identity/browser';
import { newSecret } from 'midnight-identity/keys/derivation';

/* jsdom is its own realm: Node's `Buffer` fails the crypto libraries'
 * `instanceof Uint8Array` checks under it. */
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import type { Passkey } from 'midnight-identity/passkey/verify';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';

import { App } from '../app.js';
import { SessionProvider } from '../session.js';
import { aFreshBrowser, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import { THEMES } from './themes.js';

let browser: TestBrowser;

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

/** One wallet in this browser, with a passkey. */
async function seedOneWallet(): Promise<void> {
  await aWalletHere({ secret: newSecret(), passkeys: [passkeyFixture('cred-1')] });
}

/** Mounts the app and unlocks it through the real ceremony — no phase is
 * faked. Takes the browser as it finds it. */
async function mountAndUnlock(): Promise<void> {
  vi.mocked(usePasskey).mockResolvedValue(assertionFixture('cred-1'));
  vi.mocked(verifyAssertion).mockResolvedValue(verifiedAs(passkeyFixture('cred-1')));
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  fireEvent.click(screen.getByText('Unlock with your passkey'));
  await screen.findByText('Every wallet');
}

/** The ordinary case: a browser holding one wallet, unlocked. */
async function unlocked(): Promise<void> {
  await seedOneWallet();
  await mountAndUnlock();
}

/** The rail, which is the wide navigation — the bar carries the same accessible
 * name, so they are told apart by the attribute only the rail has. */
const rail = (): HTMLElement | null => document.querySelector('nav[aria-label="Places"][data-collapsed]');
const bar = (): HTMLElement | null => document.querySelector('nav[aria-label="Places"]:not([data-collapsed])');
const foldButton = (): HTMLElement => screen.getByLabelText(/the sidebar/i);
const railLink = (route: string): HTMLElement | null => rail()?.querySelector(`a[data-place="${route}"]`) ?? null;

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  window.location.hash = '#/';
  browser = await aFreshBrowser();
});

describe('the desktop rail folds, and remembers', () => {
  it('starts wide — nobody who has never pressed it gets icons', async () => {
    await unlocked();
    expect(rail()?.getAttribute('data-collapsed')).toBe('false');
    expect(railLink('home')?.textContent).toContain('Home');
  });

  it('folds when pressed, and the labels go', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => {
      expect(rail()?.getAttribute('data-collapsed')).toBe('true');
    });
    expect(railLink('home')?.textContent).not.toContain('Home');
  });

  it('is still folded after a reload', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => {
      expect(rail()?.getAttribute('data-collapsed')).toBe('true');
    });
    /* A reload: a new page over the same storage, with the wallet not kept a second time. */
    cleanup();
    await loadedAgain(browser);
    await mountAndUnlock();
    expect(rail()?.getAttribute('data-collapsed')).toBe('true');
  });

  it('unfolds again, and forgets — the stored value is removed, not set to false', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('false'));
    expect(localStorage.getItem('identity-ui:rail')).toBeNull();
  });
});

describe('a folded link is still a named link', () => {
  it('every place keeps its word as an accessible name when the label is gone', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));
    for (const [route, name] of [
      ['home', 'Home'],
      ['activity', 'Activity'],
      ['explore', 'Explore'],
      ['settings', 'Settings']
    ] as const) {
      const link = railLink(route);
      expect(link, route).not.toBeNull();
      /* The label is not on screen... */
      expect(link?.textContent).not.toContain(name);
      /* ...and the link is still called by it. */
      expect(link?.getAttribute('aria-label')).toBe(name);
    }
  });

  /* RED WHEN: a folded place stops naming itself on focus, or an unfolded one, whose word is beside its icon,
   * starts. */
  it('a folded place names itself on focus, and an unfolded one does not', async () => {
    /* jsdom measures nothing; the tooltip only asks to be told of a size change. */
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
      observe = (): void => undefined;
      unobserve = (): void => undefined;
      disconnect = (): void => undefined;
    };
    await unlocked();
    const unfolded = found(railLink('home'));
    fireEvent.focus(unfolded);
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.blur(unfolded);

    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));

    for (const [route, name] of [
      ['home', 'Home'],
      ['activity', 'Activity'],
      ['explore', 'Explore'],
      ['settings', 'Settings']
    ] as const) {
      const link = found(railLink(route));
      fireEvent.focus(link);
      expect((await screen.findByRole('tooltip')).textContent, route).toBe(name);
      fireEvent.blur(link);
      await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    }
  });

  it('and the action button never loses its name either', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));
    expect(screen.getAllByLabelText('New action — send').length).toBeGreaterThan(0);
  });
});

describe('the fold is a desktop fact and reaches nothing else', () => {
  it('the bottom bar is never collapsed', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));
    expect(bar()).not.toBeNull();
    expect(bar()?.querySelector('a[data-place="home"]')?.textContent).toContain('Home');
  });

  it('a flow still gets no navigation at all, folded or not', async () => {
    await unlocked();
    fireEvent.click(foldButton());
    await waitFor(() => expect(rail()?.getAttribute('data-collapsed')).toBe('true'));
    window.location.hash = '#/secure';
    await screen.findByText('Cut the account into pieces');
    expect(document.querySelectorAll('nav[aria-label="Places"]')).toHaveLength(0);
  });
});

describe('the theme picker is the list, not a toggle', () => {
  it('offers every theme in shell/themes.ts, plus the machine', async () => {
    await unlocked();
    const trigger = document.querySelector('[data-theme-choice]');
    expect(trigger).not.toBeNull();
    fireEvent.pointerDown(found(trigger), { button: 0, ctrlKey: false });
    fireEvent.click(found(trigger));
    await screen.findByText('Follow this machine');
    const offered = [...document.querySelectorAll('[data-theme-option]')].map((item) =>
      item.getAttribute('data-theme-option')
    );
    expect(offered).toEqual([...THEMES.map((theme) => theme.id), 'system']);
  });

  it('choosing one writes it to the root element and keeps it', async () => {
    await unlocked();
    const trigger = document.querySelector('[data-theme-choice]');
    fireEvent.pointerDown(found(trigger), { button: 0, ctrlKey: false });
    fireEvent.click(found(trigger));
    await screen.findByText('Follow this machine');
    fireEvent.click(screen.getByText('Light'));
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });
    expect(localStorage.getItem('identity-ui:theme')).toBe('light');
  });

  /* RED WHEN: following the machine stores a choice, or leaves the page without a theme. This machine has no say,
   * so it is dark. */
  it("following the machine stores nothing and writes the machine's theme", async () => {
    await unlocked();
    const open = async (): Promise<void> => {
      const trigger = document.querySelector('[data-theme-choice]');
      fireEvent.pointerDown(found(trigger), { button: 0, ctrlKey: false });
      fireEvent.click(found(trigger));
      await screen.findByText('Follow this machine');
    };
    await open();
    fireEvent.click(screen.getByText('Light'));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
    await open();
    fireEvent.click(screen.getByText('Follow this machine'));
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    });
    /* Removed, not stored: a stored word would outlive the machine's own setting. */
    expect(localStorage.getItem('identity-ui:theme')).toBeNull();
  });

  /* RED WHEN: the machine's light setting is not read, or its change is not followed. */
  it('following a light machine writes light, and follows the machine when it changes', async () => {
    let light = true;
    const machine = new EventTarget();
    const was = window.matchMedia;
    window.matchMedia = (query: string) =>
      standIn<MediaQueryList>({
        get matches() {
          return query.includes('light') ? light : !light;
        },
        media: query,
        addEventListener: machine.addEventListener.bind(machine),
        removeEventListener: machine.removeEventListener.bind(machine)
      });
    try {
      await unlocked();
      await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
      light = false;
      machine.dispatchEvent(new Event('change'));
      await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
      expect(localStorage.getItem('identity-ui:theme')).toBeNull();
    } finally {
      window.matchMedia = was;
    }
  });
});
