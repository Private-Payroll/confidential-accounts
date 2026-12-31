// @vitest-environment jsdom
/** What the send screen really sends through, asked by the wallet's own passkey and no stand-in for it. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { anOpenSession } from '../testing/open-session.js';
import { cleanup } from '../testing/render.js';
import { aFreshBrowser, aWalletHere } from '../testing/wallets-here.js';
import { liveDoors } from './send-context.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

beforeEach(async () => {
  await aFreshBrowser();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('a payment names the wallet whose passkey was asked, or none would ever be sent', async () => {
  await aWalletHere({ passkeys: [testPasskey('cred-9')] });
  const { now } = await anOpenSession();
  const { phase } = now();
  if (phase.name !== 'unlocked') throw new Error('the wallet did not open');
  const way = liveDoors(phase.identity, 0);
  const proved = await now().askAgain('send');
  /* RED WHEN: the way to the network carries another wallet's id, and every real payment is refused at its last step. */
  expect(() => proved?.use('send', way.walletId)).not.toThrow();
  expect(proved).not.toBeNull();
});
