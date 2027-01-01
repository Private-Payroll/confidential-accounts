// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { converterOn, wrappedColour } from 'native-token-converter';
import { afterEach, describe, expect, it } from 'vitest';

import {
  amountBox,
  connected,
  connectLace,
  draw,
  holdings,
  pick,
  press,
  TUSD,
  type,
  units,
  UNKNOWN,
  withOurWallet
} from './testing/stand-ins.js';

/** The form, the wallets and the tokens, each as a person meets it. */

const hexOf = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
/** The private id of a public token, by the converter's own rule. */
const privateOf = (token: string): string => {
  const bytes = Uint8Array.from(token.match(/../gu)!, (two) => Number.parseInt(two, 16));
  return hexOf(wrappedColour(bytes, converterOn('preprod').address));
};

afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const shown = (text: string | RegExp) => screen.queryByText(text) !== null;

describe('before a wallet is chosen', () => {
  /* RED WHEN: the first screen loses what the page does, or offers to pay with no wallet. */
  it('says what the page does and asks for a wallet', () => {
    draw();
    screen.getByRole('heading', { name: 'Turn a public token private, and back again' });
    screen.getByText('One for one, on Midnight. This page never sees your keys, and we never hold your tokens.');
    screen.getByText('Then pick a token you hold.');
    screen.getByText('Midnight Preprod, test tokens', { selector: 'span.hidden, [data-slot=badge]' });
    expect(screen.getByRole('link', { name: 'The token list' }).getAttribute('href')).toBe('/tokens/preprod.json');
    expect(screen.getByRole('link', { name: 'Source code' }).getAttribute('href')).toBe('https://example.com/source');
  });

  /* RED WHEN: the choice offers Lace where the build leaves it out, or does not say what our wallet is. */
  it('offers our wallet, and Lace only where it is offered', () => {
    draw({ lace: 'here' });
    press('Choose a token');
    screen.getByRole('dialog', { name: 'Choose a wallet' });
    screen.getByText('It holds your tokens and approves every payment. This page never can.');
    screen.getByText('Our own wallet. Opens here, nothing to install.');
    screen.getByText('Found in this browser.');
    cleanup();
    draw();
    press('Choose a token');
    expect(shown('Found in this browser.')).toBe(false);
    expect(screen.queryByRole('button', { name: 'Connect Lace' })).toBeNull();
  });

  /* RED WHEN: a browser without Lace is not told how to get it. */
  it('says Lace is not in this browser and where to get it', () => {
    draw({ lace: 'absent' });
    press('Choose a token');
    screen.getByText('Not in this browser. Install it, then come back.');
    screen.getByRole('link', { name: 'Get Lace' });
    screen.getByText('Already installed it? Reload this page.');
  });

  /* RED WHEN: a Lace that cannot convert is offered again as if it could. */
  it('says Lace cannot do this yet, once it has said so', async () => {
    draw({ lace: 'here', laceAnswer: { of: 'stopped', why: 'cannot-convert' } });
    await connectLace();
    await screen.findByText('This wallet cannot make a token private here yet.');
    press('Choose a wallet');
    screen.getByRole('dialog', { name: 'Choose a wallet' });
    screen.getByText('Lace cannot do this on Midnight yet. Use Private Vaults for now.');
    expect(button('Connect Lace').disabled).toBe(true);
  });

  /* RED WHEN: the footer's explanation leaves out what everyone can see. */
  it('says how it works', () => {
    draw();
    press('How it works');
    screen.getByRole('dialog', { name: 'How it works' });
    screen.getByText(/which token, the amount, your public address and the time/);
  });
});

describe('a token', () => {
  /* RED WHEN: the list loses the name, the mark or what is held, or the sentence that says what Verified means. */
  it('is chosen from those the wallet holds, marked verified or not', async () => {
    await withOurWallet();
    press('Choose a token');
    screen.getByText('Public tokens in your wallet.');
    expect(screen.getByRole('button', { name: /tUSD, Test Dollar.*Verified.*1,250/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /ZED, Zed.*Unverified.*40/ })).toBeTruthy();
    screen.getByText(/Verified means we confirmed who issues the token/);
  });

  /* RED WHEN: an unknown token is named, loses its whole id, or is chosen with no warning. */
  it('that is unknown shows its whole id and is used only on a press', async () => {
    await withOurWallet({
      answer: connected({ public: { of: 'read', tokens: [{ id: UNKNOWN, amount: 9_000_000n }] } })
    });
    press('Choose a token');
    fireEvent.change(screen.getByRole('textbox', { name: "Search, or paste a token's id" }), {
      target: { value: UNKNOWN }
    });
    screen.getByText('We do not know this token');
    screen.getByText('You hold 9,000,000 of its smallest unit.');
    screen.getByText(UNKNOWN);
    press('Use it anyway');
    screen.getByText(/amounts are in its smallest unit/);
    screen.getByText('You hold 9,000,000 units');
  });

  /* RED WHEN: NIGHT is offered, or its id is pasted and nothing says why it is not. */
  it('that is NIGHT is never offered, and its id says why', async () => {
    await withOurWallet();
    press('Choose a token');
    fireEvent.change(screen.getByRole('textbox', { name: "Search, or paste a token's id" }), {
      target: { value: '0'.repeat(64) }
    });
    screen.getByText('NIGHT stays public here');
    screen.getByText(/so you could be left unable to pay the fee to turn it back/);
  });

  /* RED WHEN: a wallet holding only NIGHT is shown an empty list with no reason. */
  it('a wallet that holds only NIGHT is told so', async () => {
    await withOurWallet({
      answer: connected({ public: { of: 'read', tokens: [{ id: '0'.repeat(64), amount: 5_000_000n }] } })
    });
    screen.getByText('Your wallet holds only NIGHT');
    screen.getByText('You hold no token this page can make private.');
    screen.getByRole('button', { name: 'Open your wallet for its address' });
    expect(button('Make private').disabled).toBe(true);
  });

  /* RED WHEN: a token not on a verified list is shown with no warning. */
  it('that is unverified says what that means', async () => {
    await withOurWallet();
    pick(/ZED, Zed/);
    screen.getByText('ZED is unverified');
    screen.getByText('We have not confirmed who issues it. Private ZED is worth only what ZED is worth.');
  });
});

describe('an amount', () => {
  /* RED WHEN: the form promises a receiver, rate, fee or privacy other than what a payment does, or never starts it. */
  it('says where it goes, the fee and who can see it, then starts on the press', async () => {
    const { conversions } = await withOurWallet();
    pick(/tUSD, Test Dollar/);
    screen.getByText('Enter an amount.');
    type('300.00');
    screen.getByText('If you pay from the same account, your private balance will be 300 tUSD');
    screen.getByText('Your own wallet, and nowhere else');
    screen.getByText('One for one, always');
    screen.getByText('About 0.3 DUST, from your wallet');
    screen.getByText('Anyone sees which token, the amount, your public address and the time');
    press('Make private');
    expect(conversions.start).toHaveBeenCalledWith(expect.anything(), { way: 'in', token: TUSD, amount: units(300) });
  });

  /* RED WHEN: the fee said for turning back is lower than what a person may see. */
  it('turned back says the higher fee, and that it can be matched', async () => {
    const answer = connected({ private: { of: 'read', tokens: [{ id: privateOf(TUSD), amount: units(120) }] } });
    await withOurWallet({ answer, search: { token: TUSD, way: 'back' } });
    type('120');
    screen.getByText('About 0.5 DUST, from your wallet');
    screen.getByText('Your public address shows on both, so anyone can link them, and can see when.');
    screen.getByText('If you pay from the same account, your public balance will be 1,370 tUSD');
  });

  /* RED WHEN: more than is held can be pressed. */
  it('larger than what is held is refused with what is held', async () => {
    await withOurWallet();
    pick(/tUSD, Test Dollar/);
    type('3000');
    screen.getByText('That is more than you hold.');
    screen.getByText('Enter 1,250 or less.');
    expect(button('Make private').disabled).toBe(true);
  });

  /* RED WHEN: Max writes anything but all that is held, or a text that is no number is taken. */
  it('is all of it on Max, and only digits are taken', async () => {
    await withOurWallet();
    pick(/tUSD, Test Dollar/);
    press('Max');
    expect(amountBox()).toHaveProperty('value', '1250');
    type('1,5');
    screen.getByText('Write digits, and at most one point.');
    type('1.0000001');
    screen.getByText('tUSD has at most 6 decimals.');
  });

  /* RED WHEN: Lace's form does not warn that its window names no receiver. */
  it('with Lace warns that its window does not name the receiver', async () => {
    draw({ lace: 'here' });
    await connectLace();
    await screen.findByRole('button', { name: 'Lace' });
    pick(/tUSD, Test Dollar/);
    type('300');
    screen.getByText('Lace does not name the receiver');
    screen.getByText('Your own Lace wallet');
  });

  /* RED WHEN: a wallet with no DUST is let press, or is not told what DUST is. */
  it('is not paid for by a wallet with no DUST', async () => {
    draw({ lace: 'here', laceAnswer: connected({ dust: 'none' }) });
    await connectLace();
    await screen.findByRole('button', { name: 'Lace' });
    pick(/tUSD, Test Dollar/);
    type('300');
    screen.getByText('You need a little DUST first');
    screen.getByText('Your wallet has no DUST to pay the network fee.');
    expect(button('Make private').disabled).toBe(true);
  });
});

describe('the way back', () => {
  const held = holdings({ private: { of: 'read', tokens: [] } });

  /* RED WHEN: a wallet with no private token of ours is shown an empty form with no way on. */
  it('with nothing private says what to do', async () => {
    await withOurWallet({ answer: { of: 'connected', holdings: held } });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Turn back to public' }), { button: 0 });
    screen.getByText('Nothing here to turn back yet');
    screen.getByText('You hold no private token to turn back.');
    press("Paste a token's id");
    screen.getByText('Private tokens from this converter.');
    screen.getByText(/Missing one\? A private token does not say what it came from/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    press('Make a token private');
    expect(screen.getByRole('tab', { name: 'Make private' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('a token not on the list, turned back', () => {
  /* RED WHEN: a private token the list does not name cannot be turned back after its public id is pasted. */
  it('is chosen by the public id behind it', async () => {
    const answer = connected({ private: { of: 'read', tokens: [{ id: privateOf(UNKNOWN), amount: 7n }] } });
    await withOurWallet({ answer, search: { token: null, way: 'back' } });
    press('Choose a token');
    fireEvent.change(screen.getByRole('textbox', { name: "Search, or paste a token's id" }), {
      target: { value: UNKNOWN }
    });
    press('Use it anyway');
    screen.getByText('You hold 7 units');
  });
});

describe('a wallet that could not be read', () => {
  /* RED WHEN: a network out of reach reads as an empty wallet. */
  it('out of reach of the network says so, and not to start another payment', async () => {
    draw({ answer: { of: 'stopped', why: 'network-not-reached' } });
    press('Choose a token');
    press('Open Private Vaults');
    await screen.findByText('We cannot reach the Midnight network');
    screen.getByText('We cannot read your balance right now.');
  });

  /* RED WHEN: a person is told to mend what only whoever runs the page can. */
  it('on a page built with no wallet says who can mend it', async () => {
    draw({ answer: { of: 'stopped', why: 'not-set-up' } });
    press('Choose a token');
    press('Open Private Vaults');
    await screen.findByText(/Only whoever runs this page can mend that/);
  });

  /* RED WHEN: Lace on another network is read as if it were on this one. */
  it('on another network says which to choose', async () => {
    draw({ lace: 'here', laceAnswer: { of: 'stopped', why: 'other-network' } });
    await connectLace();
    await screen.findByText('Lace is on another network');
    screen.getByText('Change the network in Lace first.');
  });

  /* RED WHEN: a side that was not read is shown as holding nothing. */
  it('on one side is never shown as empty', async () => {
    await withOurWallet({ answer: connected({ public: { of: 'not-read' } }) });
    screen.getByText(/That is not the same as holding nothing/);
    screen.getByText('Your wallet did not say what it holds.');
  });
});

describe("the page's own address", () => {
  /* RED WHEN: a link sets an amount or a receiver, or the token it names is not chosen. */
  it('chooses the token and the way, and nothing else', async () => {
    const answer = connected();
    await withOurWallet({ answer, search: { token: TUSD, way: 'in' } });
    screen.getByText('You hold 1,250 tUSD');
    expect(amountBox()).toHaveProperty('value', '');
  });
});
