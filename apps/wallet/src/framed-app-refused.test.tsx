// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { render, screen } from './testing/render.js';

/* Framed before anything loads: `window.parent` is another window, and this wallet names nobody who may hold it. */
vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = '';
  Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: () => undefined } });
});

vi.mock('midnight-identity/browser', () => ({
  ensureBuffer: (): void => undefined,
  passkeysAvailable: (): boolean => true,
  createPasskey: vi.fn(),
  usePasskey: vi.fn()
}));

import { Buffer as PolyfillBuffer } from 'buffer/';
(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

import { App } from './app.js';
import { SessionProvider } from './session.js';
import { aFreshBrowser } from './testing/wallets-here.js';

beforeEach(async () => {
  await aFreshBrowser();
});

/** A wallet framed by a page it was not built for offers one link alone: any other control could be put under a
 * person's press. */
describe('a wallet inside a page it was not built for', () => {
  for (const hash of ['#/approve', '#/settings', '#/recover', '#/kit']) {
    it(`${hash} renders the refusal and no control but the way out`, () => {
      window.location.hash = hash;
      const { unmount } = render(
        <SessionProvider>
          <App />
        </SessionProvider>
      );
      expect(document.querySelector('[data-framed-refusal]'), hash).not.toBeNull();
      expect(screen.getByText(/was not built to be/)).toBeTruthy();
      expect(document.querySelectorAll('button')).toHaveLength(0);
      expect([...document.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Open your wallet in a new tab']);
      unmount();
    });
  }
});
