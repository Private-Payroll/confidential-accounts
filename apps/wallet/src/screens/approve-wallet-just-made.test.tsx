// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://identity.payroll.example/"}
/** A wallet made in the window where a company asks: the ask goes on, and one line says that the wallet has no way back yet. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { WalletKinds } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* The page this wallet is built to answer. */
vi.hoisted(() => {
  process.env['VITE_APP_ORIGIN'] = 'https://payroll.example';
});

import { heldWallets } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import { rememberSignIn } from '../lib/signed-in-here.js';
import { messageFrom } from '../testing/a-message.js';
import { aPasskeyThatAnswers } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowPut } from '../testing/wallets-here.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const ASKER = 'https://payroll.example';
const SAYS = 'Your wallet is ready. It has no way back yet.';
const opener = { postMessage: () => undefined };
beforeEach(async () => {
  await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
  Object.defineProperty(window, 'opener', { configurable: true, value: opener });
  window.location.hash = '#/approve';
});
afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'opener', { configurable: true, value: null });
  window.location.hash = '';
  vi.unstubAllGlobals();
});

/** The page sends its ask whenever the wallet says that it listens. */
const asks = (kind: string): void => {
  const ask = {
    schema: 'midnight-identity/disclosure-request/v1',
    kind,
    requester: { name: 'Payroll', rdns: 'example.payroll' },
    purpose: 'So we know it is you.',
    nonce: `${kind}-1`,
    expiresAt: Date.now() + 60_000,
    ...(kind === 'keyring' ? { person: 'person-7' } : {})
  };
  act(() => void window.dispatchEvent(messageFrom(opener, ASKER, ask)));
};

it('is said above the ask, with the words in a tab of their own, and no press is added', async () => {
  const now = aSession(<App />);
  asks('sign-in');
  fireEvent.click(await screen.findByRole('button', { name: 'Create your wallet' }));
  await reachesPhase(now, 'unlocked');
  asks('sign-in');
  const { walletId } = now();
  expect(await screen.findByText(SAYS)).toBeTruthy();
  const link = screen.getByRole('link', { name: 'Write down its 24 words' });
  expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([
    `https://identity.payroll.example/#/words/${walletId}/waiting`,
    '_blank',
    'noopener noreferrer'
  ]);
  expect(document.body.textContent).toContain('or later from your wallet at identity.payroll.example.');
  /* RED WHEN: the page of the words stands where the person was about to answer. */
  expect(screen.queryByRole('button', { name: 'Show my 24 words' })).toBeNull();
  expect(document.body.textContent).toContain(ASKER);
  await rowPut(walletId, WalletKinds.words, { at: Date.now() });
  await waitFor(() => expect(screen.queryByText(SAYS)).toBeNull());
});

describe('a person who has a wallet', () => {
  const MAKE = 'Make another wallet';

  it('makes another where the window offers the list, and the ask goes on with that one', async () => {
    const first = await aWalletHere({ passkeys: [testPasskey('cred-8')], name: 'Everyday' });
    const second = await aWalletHere({ passkeys: [testPasskey('cred-9')], name: 'Work' });
    const now = aSession(<App />);
    asks('sign-in');
    fireEvent.click(await screen.findByRole('button', { name: MAKE }));
    await reachesPhase(now, 'unlocked');
    asks('sign-in');
    /* RED WHEN: somebody who wants a wallet of their own for a company has to leave the company's page for it. */
    expect(heldWallets().map(({ id }) => id)).toEqual(expect.arrayContaining([first, second, now().walletId]));
    expect(heldWallets()).toHaveLength(3);
    expect([first, second]).not.toContain(now().walletId);
    expect(await screen.findByText(SAYS)).toBeTruthy();
    expect(document.body.textContent).toContain(ASKER);
  });

  it('is not offered one where the ask is one wallet’s own', async () => {
    const id = await aWalletHere({ passkeys: [testPasskey('cred-8')], name: 'Everyday' });
    await aWalletHere({ passkeys: [testPasskey('cred-9')], name: 'Work' });
    await rememberSignIn(ASKER, id);
    aSession(<App />);
    asks('keyring');
    await waitFor(() => expect(document.querySelector('[data-opens-wallet]')?.textContent).toContain('Everyday'));
    /* RED WHEN: a company's ask for the keys of one wallet is answered by a new wallet that has none. */
    expect(screen.queryByRole('button', { name: MAKE })).toBeNull();
  });
});
