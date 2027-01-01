// @vitest-environment jsdom
/** A part of the wallet that does not load when it is asked for: the wallet stays as it was, and its page says so. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { beginOffer, newSecret, revealAndShow, sealKeys } from 'midnight-identity';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { App } from './app.js';
import { ReceiveDevice } from './screens/receive-device.js';
import type * as SettingsPage from './screens/settings.js';
import { aPasskeyThatAnswers } from './testing/a-passkey-that-answers.js';
import { anOpenSession, aSession } from './testing/open-session.js';
import { act, cleanup, fireEvent, screen } from './testing/render.js';
import { aFreshBrowser } from './testing/wallets-here.js';

const { host } = vi.hoisted(() => ({ host: { hasTheFile: false, asked: 0 } }));
vi.mock('./screens/settings.js', async (importOriginal) => {
  host.asked += 1;
  if (!host.hasTheFile) throw new TypeError('the host has no such file');
  return importOriginal<typeof SettingsPage>();
});
vi.mock('./session/opened-from-device.js', () => {
  throw new TypeError('the host has no such file');
});

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

beforeEach(async () => {
  window.location.hash = '#/';
  await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  host.hasTheFile = false;
  host.asked = 0;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const goesTo = (hash: string): void =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new Event('hashchange'));
  });
const page = (): string => document.body.textContent;

it('leaves the wallet open, says that a reload locks it, and asks for the page again', async () => {
  const { now } = await anOpenSession({ screens: <App /> });
  const before = now().phase;
  goesTo('#/settings');
  expect(await screen.findByText('This page could not be loaded.')).toBeTruthy();
  /* RED WHEN: a page that does not load takes the open wallet, and with it a root that is nowhere else, off the page. */
  expect(now().phase === before).toBe(true);
  expect(before.name).toBe('unlocked');
  expect(page()).toContain('A reload locks your wallet');
  expect(screen.getByText('Back to your wallet').getAttribute('href')).toBe('#/');
  const asked = host.asked;
  host.hasTheFile = true;
  await act(async () => {
    fireEvent.click(screen.getByText('Try again'));
    await Promise.resolve();
  });
  /* RED WHEN: the failure is kept, and Try again draws it again without asking. */
  await vi.waitFor(() => expect(host.asked).toBe(asked + 1));
  expect(await screen.findByRole('heading', { name: 'Settings' })).toBeTruthy();
  expect(screen.queryByText('This page could not be loaded.')).toBeNull();
  expect(now().phase === before).toBe(true);
});

it('says so where the codes of a wallet were read, and nothing was opened', async () => {
  await aPasskeyThatAnswers();
  const now = aSession(<ReceiveDevice />);
  const types = (label: string, text: string): void => {
    const typeIt = screen.queryByText('Paste it instead');
    if (typeIt !== null) fireEvent.click(typeIt);
    fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
    fireEvent.click(screen.getByText('Use it'));
  };
  const shown = (testId: string): string => screen.getByTestId(testId).textContent;
  fireEvent.click(screen.getByText('Show my codes'));
  const { pending } = beginOffer(shown('receive-code'), Date.now());
  types('The other device’s first code, as text', pending.commitment);
  const { answer, digits } = revealAndShow(pending, shown('receive-nonce'), Date.now());
  types('The other device’s codes, as text', answer);
  fireEvent.change(screen.getByLabelText('The number on the other device'), { target: { value: digits } });
  fireEvent.click(screen.getByText('Compare the numbers'));
  pending.saidToMatch(Date.now());
  types('The wallet’s codes, as text', sealKeys(pending, newSecret(), new Uint8Array(), Date.now()).sealed);
  expect(await screen.findByText(/The part of this wallet that opens what came could not be loaded/u)).toBeTruthy();
  expect(now().arriving).toBeNull();
});
