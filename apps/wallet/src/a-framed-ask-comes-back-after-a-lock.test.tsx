// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
/** A wallet inside the payroll page that locks itself with an ask on the screen: the ask comes back, for as long as it is alive. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const PAGE = 'https://app.payroll.example';
const parent = vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://app.payroll.example';
  const page = { postMessage: (_: unknown): void => undefined };
  Object.defineProperty(window, 'parent', { configurable: true, value: page });
  Object.defineProperty(window.location, 'ancestorOrigins', {
    configurable: true,
    value: ['https://app.payroll.example']
  });
  return page;
});

import { Buffer as PolyfillBuffer } from 'buffer/';

Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

import { GIVEN_NAME } from 'midnight-identity/profile/attributes';
import { READY_PING } from 'midnight-identity/profile/channel';

import { App } from './app.js';
import { DWELL_MS } from './framing.js';
import { SessionProvider } from './session.js';
import { messageFrom } from './testing/a-message.js';
import { anOpenSession, reachesPhase } from './testing/open-session.js';
import { act, cleanup, render, screen } from './testing/render.js';
import { aFreshBrowser } from './testing/wallets-here.js';

const MINUTE = 60_000;
/** What the page asks, sent again whenever the wallet says that it listens, as the page does until it has its answer. */
let asking: object | null = null;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  await aFreshBrowser();
  window.location.hash = '#/approve';
  parent.postMessage = (said) => {
    if (typeof said !== 'object' || said === null || Reflect.get(said, 'schema') !== READY_PING || asking === null)
      return;
    const message = messageFrom(parent, PAGE, asking);
    setTimeout(() => act(() => void window.dispatchEvent(message)), 0);
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const passes = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));
const heardAgain = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => void setTimeout(resolve, DWELL_MS + 100)));

it('comes back to the same ask after the passkey, and says so when its time has run out', async () => {
  asking = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind: 'disclosure',
    requester: { name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'to pay you',
    nonce: 'nonce-1',
    expiresAt: Date.now() + 12 * MINUTE,
    wants: [{ attribute: GIVEN_NAME, required: true }]
  };
  const { now } = await anOpenSession({ screens: <App /> });
  await heardAgain();
  expect(document.body.textContent).toContain('to pay you');
  passes(5 * MINUTE);
  await reachesPhase(now, 'locked');
  await heardAgain();
  /* RED WHEN: a wallet that locked itself forgets who is asking. */
  expect(document.querySelector('[data-ask-window="disclosure"]')).not.toBeNull();
  await act(() => now().unlock({ onlyTheOpenWallet: true, onlyThatWallet: true }));
  await reachesPhase(now, 'unlocked');
  await heardAgain();
  expect(document.body.textContent).toContain('to pay you');
  passes(5 * MINUTE);
  await reachesPhase(now, 'locked');
  /* Its time ends while the wallet waits locked, and the page is loaded again under it. */
  passes(5 * MINUTE);
  cleanup();
  render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  await heardAgain();
  /* RED WHEN: an ask that is over is shown as refused before it was ever seen, or waited for without end. */
  expect(screen.getByText('This request has run out of time')).toBeTruthy();
});
