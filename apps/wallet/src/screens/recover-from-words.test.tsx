// @vitest-environment jsdom
/** The words typed back from paper: what the screen says of them, and that no trace of them is left. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { secretFromWords } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { aSession, reachesPhase } from '../testing/open-session.js';
import { act, cleanup, fireEvent, screen } from '../testing/render.js';
import { aFreshBrowser, allKept } from '../testing/wallets-here.js';
import { Recover } from './recover.js';

const WORDS = TEST_MNEMONIC.split(' ');
let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const find = async () => ({ of: 'no-registries' as const, network: 'preprod' as const });
const opened = () => aSession(<Recover find={find} />);
const field = (): HTMLTextAreaElement => {
  const found = screen.getByLabelText('Your 24 words, in order');
  if (!(found instanceof HTMLTextAreaElement)) throw new Error('the words have no field of their own');
  return found;
};
const typed = (words: readonly string[]): void => {
  fireEvent.change(field(), { target: { value: words.join(' ') } });
};
const button = (name: string): HTMLElement => screen.getByRole('button', { name });
const isDisabled = (name: string): boolean => button(name).hasAttribute('disabled');
/** Whether the page says it, without printing the page when it does not. */
const says = (words: string): boolean => document.body.textContent.includes(words);

describe('the field for the words', () => {
  it('asks the browser to keep nothing of them, and to send them to no spelling check', () => {
    opened();
    /* RED WHEN: a browser sends what is typed to a server, or offers it again to whoever types next. */
    const marks = ['spellcheck', 'autocomplete', 'autocapitalize', 'autocorrect', 'translate'];
    expect(marks.map((mark) => field().getAttribute(mark))).toEqual(['false', 'off', 'none', 'off', 'no']);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Recovery pieces' }), { button: 0 });
    const piece = screen.getByLabelText("The piece's letters, from its card");
    expect(marks.map((mark) => piece.getAttribute(mark))).toEqual(['false', 'off', 'none', 'off', 'no']);
  });

  it('counts them, and names the first that is on no list, with the one it is nearest to', () => {
    opened();
    expect(isDisabled('Get it back')).toBe(true);
    typed([...WORDS.slice(0, 8), 'leter', 'zoo', 'zoo']);
    expect(says('11 of 24')).toBe(true);
    expect(says('Word 9, “leter”, is not one of the words. Did you mean “letter”?')).toBe(true);
    expect(isDisabled('Get it back')).toBe(true);
    typed(WORDS);
    expect(says('24 of 24')).toBe(true);
    expect(isDisabled('Get it back')).toBe(false);
  });

  it('is emptied after five minutes without a touch', () => {
    opened();
    typed(WORDS);
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    /* RED WHEN: somebody's words stand on a screen they walked away from. */
    expect(field().value === '').toBe(true);
    expect(says('Nothing was kept')).toBe(true);
  });
});

describe('getting it back', () => {
  it('says that words which are all real do not fit, keeps them to be checked, and changes nothing', () => {
    opened();
    const [first = '', second = '', ...rest] = WORDS;
    const turned = first === second ? ['zoo', second, ...rest] : [second, first, ...rest];
    typed(turned);
    fireEvent.click(button('Get it back'));
    expect(says('These words do not fit together.')).toBe(true);
    /* RED WHEN: a person who swapped two words types all of them again. */
    expect(field().value === turned.join(' ')).toBe(true);
    expect(walletStore().wallets()).toEqual([]);
  });

  it('asks for a new passkey, keeps the words through a cancelled one, and then says the wallet is back', async () => {
    const now = opened();
    typed(WORDS);
    fireEvent.click(button('Get it back'));
    expect(says('Your words are right.')).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Your 24 words, in order' })).toBeNull();
    authenticator.makes.mockImplementationOnce(promptClosed);
    fireEvent.click(button('Make a passkey'));
    expect(await screen.findByText('Your passkey was not made. Nothing changed.')).toBeTruthy();
    expect(says('use a phone, a security key or another browser')).toBe(true);
    fireEvent.click(button('Make a passkey'));
    await reachesPhase(now, 'unlocked');
    expect(says('Your wallet is back on this device.')).toBe(true);
    expect(walletStore().wallets()).toMatchObject([{ id: walletIdOf(secretFromWords(TEST_MNEMONIC)) }]);
  });

  it('can be stopped, and starts again with an empty field', () => {
    opened();
    typed(WORDS);
    fireEvent.click(button('Get it back'));
    fireEvent.click(button('Stop and start again later'));
    expect(field().value === '').toBe(true);
    expect(walletStore().wallets()).toEqual([]);
  });

  it('leaves no word in an attribute, the address, a store or the console', async () => {
    const said: string[] = [];
    for (const way of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, way).mockImplementation((...what: unknown[]) => void said.push(what.map(String).join(' ')));
    const now = opened();
    /* A word no screen says by itself. */
    const word = [...WORDS].sort((a, b) => b.length - a.length)[0] ?? '';
    const inAttributes = (): boolean =>
      [...document.querySelectorAll('*')].some((el) => [...el.attributes].some(({ value }) => value.includes(word)));
    typed(WORDS);
    expect(inAttributes()).toBe(false);
    fireEvent.click(button('Get it back'));
    expect(inAttributes() || says(word)).toBe(false);
    fireEvent.click(button('Make a passkey'));
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: the words of a wallet can be read from anything that outlives the screen they were typed on. */
    expect(said.some((line) => line.includes(word))).toBe(false);
    expect((await allKept(browser)).includes(word)).toBe(false);
    expect([window.location.href, document.title, document.cookie].some((x) => x.includes(word))).toBe(false);
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });
});
