// @vitest-environment jsdom
/** The page of a wallet's 24 words: who sees them, that no trace of them is left, and what is noted once they are kept. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, secretFromWords } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openWallet } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import type { FlowChrome } from '../components/ui.js';
import { wordsHref } from '../routes.js';
import { aPasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { anOpenSession, aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, screen, waitFor } from '../testing/render.js';
import { aFreshBrowser, allKept, aWalletHere } from '../testing/wallets-here.js';
import { waysBackOf } from '../testing/ways-back-of.js';
import { WordsPage } from './words.js';

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

const WORDS = TEST_MNEMONIC.split(' ');
const ROOT = secretFromWords(TEST_MNEMONIC);
const ID = walletIdOf(ROOT);
/** A word that no screen says by itself. */
const RARE = [...WORDS].sort((a, b) => b.length - a.length)[0] ?? '';
let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
beforeEach(async () => {
  browser = await aFreshBrowser();
  window.location.hash = '#/';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** What a console would show of a thing: an error by its words, its trace and its cause. */
const asWritten = (_: string, value: unknown): unknown =>
  value instanceof Error ? [value.message, value.stack, value.cause] : value;
const says = (words: string): boolean => document.body.textContent.includes(words);
const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const goesTo = (hash: string): void => {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
};
/** The words on the page. How many is asked of `count`, so that a test that fails prints none of them. */
const shown = (): readonly string[] =>
  [...document.querySelectorAll('[data-word]')].map((word) => word.lastElementChild?.textContent ?? '');
const count = (): number => shown().length;
const areTheWords = (): boolean => shown().join(' ') === TEST_MNEMONIC;
/** Opens the wallet of the known words, at the page of its words. */
const opened = async () => {
  const session = await anOpenSession({ secret: ROOT, screens: <App /> });
  goesTo(wordsHref(ID));
  return session;
};
const showsThem = async (): Promise<void> => {
  press('Show my 24 words');
  await waitFor(() => expect(count()).toBe(24));
};
/** The numbers of the words that are asked for. */
const asked = (): readonly number[] =>
  screen.getAllByRole('textbox').map((field) => Number(/\d+/u.exec(field.getAttribute('aria-label') ?? '')?.[0]));
const answers = (wrongAt: number | null = null): void => {
  for (const [i, field] of screen.getAllByRole('textbox').entries())
    fireEvent.change(field, { target: { value: i === wrongAt ? 'zoo' : ` ${WORDS[(asked()[i] ?? 0) - 1]} ` } });
  press('Check');
};

describe('the page before the passkey', () => {
  it('says what the words are and what they are for, shows none, and leaves the wallet as it was', async () => {
    const { prompt } = await opened();
    expect(says('Write down your 24 words, the spare key to your wallet.')).toBe(true);
    expect(says('We cannot open it for you.')).toBe(true);
    expect(count()).toBe(0);
    expect(prompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'Later' }));
    expect(screen.getByRole('link', { name: 'Later' }).getAttribute('href')).toBe('#/');
  });

  it('shows nothing when the passkey is not used, and may be tried again', async () => {
    const { prompt } = await opened();
    prompt.mockImplementationOnce(promptClosed);
    press('Show my 24 words');
    expect(await screen.findByText('Your passkey was not used, so nothing was shown.')).toBeTruthy();
    expect(count()).toBe(0);
    press('Try again');
    await waitFor(() => expect(areTheWords()).toBe(true));
  });

  it('is of a wallet that this browser holds, or says that it does not', async () => {
    await opened();
    goesTo('#/words/not-a-wallet-of-here');
    expect(says('This browser does not hold that wallet.')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show my 24 words' })).toBeNull();
  });
});

describe('the words', () => {
  it('shown here open the same wallet in an empty browser', async () => {
    await opened();
    await showsThem();
    const written = shown().join(' ');
    cleanup();
    await aFreshBrowser();
    await aPasskeyThatAnswers();
    window.location.hash = '#/recover';
    const now = aSession(<App />);
    fireEvent.change(screen.getByLabelText('Your 24 words, in order'), { target: { value: written } });
    press('Get it back');
    fireEvent.click(await screen.findByRole('button', { name: 'Make a passkey' }));
    await reachesPhase(now, 'unlocked');
    expect(walletStore().wallets()).toMatchObject([{ id: ID }]);
  });

  it('are numbered, covered with the tab, never printed, never translated, and offered to no clipboard', async () => {
    await opened();
    await showsThem();
    const list = document.querySelector('[data-words]');
    expect([...document.querySelectorAll('[data-word]')].map((word) => word.firstElementChild?.textContent)).toEqual(
      WORDS.map((_, i) => String(i + 1))
    );
    expect(list?.closest('[translate="no"]')).not.toBeNull();
    expect(list?.closest('.print\\:hidden')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /copy|print|save|download/iu })).toBeNull();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    /* RED WHEN: a phone's list of open apps shows somebody's words. */
    expect(list?.closest('[data-covered]')).not.toBeNull();
  });

  it('are in no attribute, address, store, or line of the console, and gone from the page once they are kept', async () => {
    const lines: string[] = [];
    for (const way of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, way).mockImplementation(
        (...what: unknown[]) => void lines.push(JSON.stringify(what, asWritten))
      );
    await opened();
    await showsThem();
    const inAttributes = (): boolean =>
      [...document.querySelectorAll('*')].some((el) => [...el.attributes].some(({ value }) => value.includes(RARE)));
    expect(inAttributes()).toBe(false);
    press('I have written them down');
    expect(says(RARE) || inAttributes()).toBe(false);
    const asks = asked();
    for (const [i, field] of screen.getAllByRole('textbox').entries())
      fireEvent.change(field, { target: { value: WORDS[(asks[i] ?? 0) - 1] } });
    /* The three that are typed are words of the wallet too; their number is no word, and the labels name it. */
    const three = asks.map((n) => WORDS[n - 1]);
    expect(
      [...document.querySelectorAll('input')].some((el) => [...el.attributes].some((a) => three.includes(a.value)))
    ).toBe(false);
    answers();
    await screen.findByText('You can get this wallet back.');
    /* RED WHEN: the words of a wallet can be read from anything that outlives the page they were shown on. */
    expect(lines.some((line) => line.includes(RARE))).toBe(false);
    expect((await allKept(browser)).includes(RARE)).toBe(false);
    expect([window.location.href, document.title, document.cookie].some((x) => x.includes(RARE))).toBe(false);
    expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
  });

  it('close with the wallet, and are asked for with a passkey again', async () => {
    const { now } = await opened();
    await showsThem();
    act(() => {
      now().lock();
    });
    await reachesPhase(now, 'locked');
    expect(count()).toBe(0);
    expect(screen.getByRole('button', { name: 'Show my 24 words' })).toBeTruthy();
  });
});

describe('three words typed from the paper', () => {
  it('are asked for by number, in order, picked by the browser, in fields that send nothing on', async () => {
    const picks = vi.spyOn(crypto, 'getRandomValues');
    await opened();
    await showsThem();
    picks.mockClear();
    press('I have written them down');
    expect(picks).toHaveBeenCalled();
    const numbers = asked();
    expect([...new Set(numbers)].sort((a, b) => a - b)).toEqual(numbers);
    expect(numbers).toHaveLength(3);
    expect(numbers.every((n) => n >= 1 && n <= 24)).toBe(true);
    const marks = ['spellcheck', 'autocomplete', 'autocapitalize', 'autocorrect', 'translate'];
    for (const field of screen.getAllByRole('textbox'))
      expect(marks.map((mark) => field.getAttribute(mark))).toEqual(['false', 'off', 'none', 'off', 'no']);
  });

  it('leave no mark when one is wrong, and say which', async () => {
    await opened();
    await showsThem();
    press('I have written them down');
    const [, second] = asked();
    answers(1);
    expect(says(`That is not word ${second}. Look at your paper again.`)).toBe(true);
    /* RED WHEN: a wallet is said to come back by a person whose paper is wrong. */
    expect(waysBackOf(ID).words).toBeNull();
    press('Show the words again');
    expect(areTheWords()).toBe(true);
  });

  it('note the day once they are right, which takes the warning from Home', async () => {
    await opened();
    await showsThem();
    press('I have written them down');
    answers();
    expect(await screen.findByText('You can get this wallet back.')).toBeTruthy();
    expect(says('Keep the paper safe.')).toBe(true);
    expect(waysBackOf(ID).words).toBeTypeOf('number');
    goesTo('#/');
    expect(says('This wallet has no way back yet.')).toBe(false);
    goesTo(wordsHref(ID));
    expect(says('The spare key to this wallet. Have pen and paper ready.')).toBe(true);
  });

  it('are asked for again where the browser had no room for the note', async () => {
    await opened();
    await showsThem();
    press('I have written them down');
    browser.fill('for-good');
    answers();
    expect(await screen.findByText(/no space left/u)).toBeTruthy();
    expect(says('You can get this wallet back.')).toBe(false);
    browser.fill('freed');
    press('Check');
    expect(await screen.findByText('You can get this wallet back.')).toBeTruthy();
  });
});

it('moves the focus to each step as it takes the place of the one before', async () => {
  await opened();
  await showsThem();
  /* RED WHEN: the button that was pressed goes, and a keyboard or a screen reader starts again at the top of the page. */
  expect(document.activeElement?.textContent).toBe('Write these 24 words down, in order.');
  press('I have written them down');
  expect(document.activeElement?.textContent).toBe('Check your paper.');
  answers(1);
  const [, second] = screen.getAllByRole('textbox');
  expect(second?.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(second?.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(
    /^That is not word/u
  );
  answers();
  await screen.findByText('You can get this wallet back.');
  expect(document.activeElement?.textContent).toContain('You can get this wallet back.');
});

describe('in a tab whose wallet is locked', () => {
  const twoHere = async () => {
    vi.stubGlobal('PublicKeyCredential', class {});
    const answering = await aPasskeyThatAnswers();
    await aWalletHere({ passkeys: [testPasskey('cred-9')], name: 'Everyday' });
    await aWalletHere({ secret: ROOT, passkeys: [answering.passkey], name: 'Company' });
    return answering;
  };

  it('one passkey of the wallet named opens it and shows its words', async () => {
    const { prompt } = await twoHere();
    window.location.hash = wordsHref(ID);
    const now = aSession(<App />);
    expect(says('For your wallet “Company”.')).toBe(true);
    await showsThem();
    expect(areTheWords()).toBe(true);
    expect(now().phase.name).toBe('unlocked');
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('refuses the passkey of another wallet by both names, and opens neither', async () => {
    const { prompt } = await twoHere();
    const other =
      walletStore()
        .wallets()
        .find(({ id }) => id !== ID)?.id ?? '';
    const answersAnyway = prompt.getMockImplementation();
    prompt.mockImplementationOnce(async (ask) =>
      answersAnyway?.({ publicKey: { challenge: ask.publicKey.challenge, rpId: ask.publicKey.rpId } })
    );
    window.location.hash = wordsHref(other);
    const now = aSession(<App />);
    press('Show my 24 words');
    /* RED WHEN: a person copies down the words of one wallet, taking them for another's. */
    expect(await screen.findByText(/That passkey opens “Company”, not “Everyday”/u)).toBeTruthy();
    expect(now().phase.name).toBe('locked');
    expect(count()).toBe(0);
  });
});

it('names the wallet it is for where another is open, and shows neither until that one is opened', async () => {
  const { prompt } = await anOpenSession({ secret: ROOT, screens: <App /> });
  const other = await aWalletHere({ passkeys: [testPasskey('cred-9')], name: 'Everyday' });
  act(() => openWallet(ID));
  goesTo(wordsHref(other));
  expect(says('For your wallet “Everyday”.')).toBe(true);
  expect(says('Another wallet is open in this tab. Open this one to see its words.')).toBe(true);
  expect(screen.queryByRole('button', { name: 'Show my 24 words' })).toBeNull();
  press('Open this wallet');
  expect(await screen.findByRole('button', { name: 'Show my 24 words' })).toBeTruthy();
  expect(prompt).not.toHaveBeenCalled();
});

describe('a wallet made a moment ago', () => {
  const made = async () => {
    vi.stubGlobal('PublicKeyCredential', class {});
    await aPasskeyThatAnswers();
    const now = aSession(<App />);
    press('Create your wallet');
    await reachesPhase(now, 'unlocked');
    return now;
  };

  it('is offered its words once, and Later leads to Home, which still says so', async () => {
    await made();
    expect(says('Write down your 24 words, the spare key to your wallet.')).toBe(true);
    press('Later');
    expect(says('This wallet has no way back yet.')).toBe(true);
    goesTo('#/settings');
    goesTo('#/');
    expect(says('Write down your 24 words, the spare key')).toBe(false);
  });

  it('shows them there, after the passkey, and ends in the wallet', async () => {
    const now = await made();
    await showsThem();
    expect(shown().every((word) => word !== '')).toBe(true);
    press('Later');
    expect(screen.getByText('Every wallet')).toBeTruthy();
    expect(now().phase.name).toBe('unlocked');
  });
});

it('opened for a company that waits, it says so and closes itself', async () => {
  const closes = vi.spyOn(window, 'close').mockReturnValue();
  await anOpenSession({ secret: ROOT, screens: <App /> });
  goesTo(wordsHref(ID, { waiting: true }));
  expect(says('Something is waiting in the other tab. Come back to it when you are done.')).toBe(true);
  press('Close and go back');
  expect(closes).toHaveBeenCalledOnce();
});

it('shows the words of a wallet that is not the open one to whoever can reveal them, and drops them with its keys', async () => {
  await aWalletHere({ secret: ROOT, passkeys: [testPasskey('cred-9')] });
  let dropsItsKeys = (): void => undefined;
  const Another = () => {
    const [open, setOpen] = useState<FlowChrome | null>({ identity: identityFromSecret(ROOT), secret: ROOT });
    dropsItsKeys = () => setOpen(null);
    return <WordsPage walletId={ID} reveal={() => Promise.resolve(WORDS)} open={open} />;
  };
  const { now } = await anOpenSession({ screens: <Another /> });
  press('Show my 24 words');
  /* RED WHEN: a wallet's words can be shown only by locking the one that is open. */
  await waitFor(() => expect(areTheWords()).toBe(true));
  expect(now().phase.name).toBe('unlocked');
  act(() => dropsItsKeys());
  expect(count()).toBe(0);
});
