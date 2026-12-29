// @vitest-environment jsdom
import { networkRecord } from 'vaults-core/core/networks.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { cleanup, render, screen } from '../testing/render.js';
import { aFreshBrowser } from '../testing/wallets-here.js';

/* The gallery of the kit is drawn with no wallet at all, is linked from nowhere, and asks nobody for anything. */

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { App } from '../app.js';
import { SessionProvider } from '../session.js';

beforeEach(async () => {
  cleanup();
  vi.clearAllMocks();
  await aFreshBrowser();
  window.location.hash = '#/kit';
});

describe('the component gallery', () => {
  it('renders with no account, no unlock and no storage', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    expect(screen.getByText('The kit')).toBeTruthy();
    /* Every section by its heading, and the last line, so a gallery that stops half way is red. */
    for (const heading of [
      'Tokens',
      'Button',
      'Badge',
      'Card',
      'Input, Textarea and Label',
      'Alert',
      'EmptyState',
      'ListRow',
      'Table',
      'Skeleton and Separator',
      'Tooltip',
      'Sidebar',
      /* The fetched COMPONENT, same rule again. ADDED, not loosened. */
      'Dialog',
      /* WRITTEN rather than fetched, and it gets a section for the same
       * reason every other component has one. ADDED, not loosened. */
      'ActionTile',
      'Section'
    ]) {
      expect(screen.getByRole('heading', { name: heading, level: 2 })).toBeTruthy();
    }
    expect(screen.getByText(/End of the kit/)).toBeTruthy();
  });

  /* The slot in a card's header takes a word or a chevron, so both are on the page. */
  it('shows the card-header action slot, filled two ways', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    const slots = [...document.querySelectorAll('[data-slot="card-action"]')];
    expect(slots.length).toBeGreaterThanOrEqual(2);
    /* One NAVIGATES and one ACTS — the two kinds of thing the slot exists to
     * hold, and the reason its type is a node rather than an href. */
    expect(slots.some((slot) => slot.querySelector('a[href]'))).toBe(true);
    expect(slots.some((slot) => slot.querySelector('button'))).toBe(true);
    /* Every filling names itself: an icon-only control with no accessible
     * name is an unnamed link in a screen reader's list. */
    for (const slot of slots) {
      const control = slot.querySelector('a,button')!;
      expect(control.getAttribute('aria-label')?.length).toBeGreaterThan(0);
    }
  });

  it('is not a place — no rail, no bottom bar, and one main', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    expect(document.querySelectorAll('nav[aria-label="Places"]')).toHaveLength(0);
    expect(document.querySelectorAll('main')).toHaveLength(1);
  });

  it('is linked from nowhere — every href on the page is the gallery itself', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    const strays = [...document.querySelectorAll('main a[href]')]
      .map((a) => a.getAttribute('href'))
      .filter((href) => href !== '#/kit');
    expect(strays).toEqual([]);
  });

  it('carries the amber alert’s sentence verbatim — what is at risk, not what is undone', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    expect(screen.getByText('If you lose this device your money is gone')).toBeTruthy();
    expect(screen.getByText(/Nobody can recover it, including us/)).toBeTruthy();
  });
  it('names the network by its record, and writes no network name of its own', () => {
    render(
      <SessionProvider>
        <App />
      </SessionProvider>
    );
    /* RED WHEN the Network row is a literal name again: the row then shows
     * the bare id and not the record's label ('Midnight Stagenet' today). */
    const shown = screen.getAllByText(networkRecord(NETWORK).label).find((el) => el.closest('main') !== null);
    expect(shown).toBeTruthy();
    expect(shown!.textContent).not.toBe(NETWORK);
  });
});
