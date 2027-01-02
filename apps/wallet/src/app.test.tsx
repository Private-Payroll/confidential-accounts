// @vitest-environment jsdom
/** Each stored state opens its own screen: the whole wallet over real storage, read as a person sees it. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { newSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import { splitSecret } from 'midnight-identity/recovery/pieces';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { heldWallets } from './accounts/wallets-held.js';
import { App } from './app.js';
import { INDEXER_HOST } from './config.js';
import { aPasskeyThatAnswers } from './testing/a-passkey-that-answers.js';
import { anOpenSession, aSession } from './testing/open-session.js';
import { act, cleanup, fireEvent, screen, waitFor } from './testing/render.js';
import { aFreshBrowser, anotherTab, aWalletHere, rowEdited } from './testing/wallets-here.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
beforeEach(async () => {
  window.location.hash = '#/';
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  await aPasskeyThatAnswers();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const opened = () => aSession(<App />);
const GONE_FOR_GOOD = /can’t be opened here any/u;

describe('each stored state renders its own screen', () => {
  it('nothing stored: the welcome, with both ways to bring a wallet here', () => {
    opened();
    expect(screen.getByText('Your wallet on Midnight.')).toBeTruthy();
    expect(screen.getByText('Made with a passkey. No password.')).toBeTruthy();
    /* RED WHEN: a person is told before they begin that a wallet needs nothing kept outside this browser. */
    expect(document.body.textContent).not.toMatch(/nothing to write down/iu);
    expect(screen.getByRole('link', { name: 'Get it back' }).getAttribute('href')).toBe('#/recover');
    expect(screen.getByText('With your 24 words, or your recovery pieces')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add it from another device' }).getAttribute('href')).toBe('#/add-device');
  });

  it('a wallet with a passkey: locked', async () => {
    await aWalletHere({ passkeys: [testPasskey('cred-1')] });
    opened();
    expect(screen.getByText('Welcome back.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlock with your passkey' })).toBeTruthy();
  });

  it('a wallet whose key is damaged: that it cannot be opened, and how it comes back', async () => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    opened();
    expect(screen.getByText(GONE_FOR_GOOD)).toBeTruthy();
    expect(screen.getByText(/damaged/u)).toBeTruthy();
    expect(document.body.textContent).toContain('use your 24 words, your recovery pieces or another device');
    const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(links).toEqual(expect.arrayContaining(['#/recover', '#/add-device']));
  });

  it('a yes to forgetting one damaged wallet is not left standing for the next one', async () => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    const shownFirst = await aWalletHere();
    await rowEdited(browser, shownFirst, { root: 'nonsense' });
    opened();
    fireEvent.click(screen.getByText('Start over…'));
    expect(screen.getByText('Forget this wallet')).toBeTruthy();
    await anotherTab(browser).forgetWallet(shownFirst);
    await waitFor(() => expect(heldWallets()).toHaveLength(1));
    /* RED WHEN: the screen for the second wallet opens on the last button before it is forgotten. */
    await waitFor(() => expect(screen.queryByText('Forget this wallet')).toBeNull());
    expect(screen.getByText('Start over…')).toBeTruthy();
  });

  it.each([
    ['#/add-device', 'Add your wallet to this device.'],
    ['#/recover', 'Get your wallet back.']
  ])('a damaged wallet does not stand in the way of %s', async (hash, title) => {
    await rowEdited(browser, await aWalletHere(), { root: 'nonsense' });
    window.location.hash = hash;
    opened();
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByText(GONE_FOR_GOOD)).toBeNull();
  });
});

it('getting a wallet back does not open over one that is open', async () => {
  await anOpenSession({ screens: <App /> });
  expect(await screen.findByText('Every wallet')).toBeTruthy();
  window.location.hash = '#/recover';
  expect(await screen.findByText('Every wallet')).toBeTruthy();
  expect(screen.queryByText('Get your wallet back.')).toBeNull();
});

it('the page that brings a wallet here does not open over one that is open', async () => {
  await anOpenSession({ screens: <App /> });
  await act(async () => {
    window.location.hash = '#/add-device';
    await new Promise((settled) => setTimeout(settled, 200));
  });
  /* RED WHEN: whoever unlocks instead of bringing a wallet here is asked to send theirs to another device. */
  expect(await screen.findByText('Every wallet')).toBeTruthy();
  expect(screen.queryByText('Add another device.')).toBeNull();
});

it('a change of screen moves the focus to the new one, and the first screen takes none', async () => {
  opened();
  await screen.findByText('Your wallet on Midnight.');
  await act(async () => Promise.resolve());
  const body = (): Element | null => document.querySelector('[data-page-body]');
  expect(document.activeElement === body()).toBe(false);
  window.location.hash = '#/recover';
  await screen.findByText('Get your wallet back.');
  await waitFor(() => expect(document.activeElement).toBe(body()));
});

it('the pieces gathered so far are still in after leaving the screen and coming back', async () => {
  const places = ['holder-a', 'holder-b'].map((holder) => ({ label: holder, holder }));
  const [piece] = (await splitSecret(newSecret(), places, 2)).pieces;
  window.location.hash = '#/recover';
  opened();
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Recovery pieces' }), { button: 0 });
  fireEvent.change(screen.getByLabelText("The piece's letters, from its card"), {
    target: { value: toBase64Url(piece?.bytes ?? new Uint8Array()) }
  });
  fireEvent.change(screen.getByLabelText('Where this piece came from'), { target: { value: 'holder-a' } });
  fireEvent.click(screen.getByText('Add this piece'));
  expect(screen.getByText('1 of 2 pieces.')).toBeTruthy();
  window.location.hash = '#/';
  expect(await screen.findByText('Your wallet on Midnight.')).toBeTruthy();
  window.location.hash = '#/recover';
  expect(await screen.findByText('1 of 2 pieces.')).toBeTruthy();
});

it('the footer names the indexer the wallet reads balances from', () => {
  opened();
  const foot = document.querySelector('footer')?.textContent;
  expect(foot).toContain(INDEXER_HOST);
  /* RED WHEN: the page says that the indexer is asked only on a press, while a wallet brought back asks by itself. */
  expect(foot).toMatch(
    /by itself when a wallet has just been brought back and while it looks for how a payment ended/u
  );
});
