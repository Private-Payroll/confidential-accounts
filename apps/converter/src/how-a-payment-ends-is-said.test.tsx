// @vitest-environment jsdom
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { connected, draw, type Drawn, kept, press, TUSD, units } from './testing/stand-ins.js';
import type { Conversion, ConversionEnd, RunStep } from './wallets/wallet.js';

/** What runs, what ended and what is unfinished, each as a person reads it. */

afterEach(cleanup);

const end = (state: ConversionEnd['state'], more: Partial<ConversionEnd> = {}): ConversionEnd => ({
  state,
  why: null,
  landed: null,
  says: null,
  next: [],
  ...more
});

const ended = (state: ConversionEnd['state'], more: Partial<ConversionEnd> = {}, what: Conversion = kept()) =>
  draw({ state: { now: { of: 'ended', what, end: end(state, more) } } });

const running = (step: RunStep, what: Conversion, given: Drawn = {}) =>
  draw({ ...given, state: { now: { of: 'running', what, step } } });

const buttons = (): string[] =>
  screen
    .getAllByRole('button')
    .map((b) => b.textContent ?? '')
    .filter((name) => !/^(Choose a wallet|WalletChoose a wallet|How it works|)$/.test(name));

const heading = (name: string | RegExp) => screen.getByRole('heading', { name });

describe('a payment that runs', () => {
  /* RED WHEN: Lace's three steps, or the way to stop waiting, are not shown while it is asked. */
  it('with Lace shows its steps and says what stopping leaves', () => {
    const { conversions } = running('asking', kept({ wallet: 'lace' }));
    heading('Making 300 tUSD private');
    screen.getByText('Lace has opened a window for you. Keep this page open.');
    screen.getByText('Approve in Lace');
    screen.getByText('Waiting for you');
    screen.getByText(/check what became of it before you start another/);
    press('Stop waiting');
    expect(conversions.stopWaiting).toHaveBeenCalled();
  });

  /* RED WHEN: the page is closed as our wallet, which lives in it, is still handing the payment over. */
  it('as it leaves our wallet asks for the page to stay open', () => {
    running('waiting', kept());
    screen.getByText(/^It is being sent\. Keep this page open until it has arrived/u);
    expect(screen.queryByText(/You can close this page/u)).toBeNull();
  });

  /* RED WHEN: a payment that Lace has sent still asks the person to keep the page open. */
  it('once Lace has sent it says the page can be closed', () => {
    running('waiting', kept({ wallet: 'lace' }));
    screen.getByText('Sent. You can close this page. Open it again in this browser to see how it ended.');
    expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull();
  });
});

describe('how a payment ended', () => {
  /* RED WHEN: a landed payment loses what can be seen of it, or its way on. */
  it('arrived: says who can see it and offers to turn some back', () => {
    const { conversions } = ended('landed', { landed: '4fd2a817', next: ['new'] });
    heading('300 tUSD is now private');
    screen.getByText(/your public address made this amount private/);
    expect(screen.getByRole('textbox', { name: 'Copy' })).toHaveProperty('value', '4fd2a817');
    screen.getByRole('button', { name: 'Turn some back to public' });
    press('Done');
    expect(conversions.done).toHaveBeenCalled();
  });

  /* RED WHEN: the way back's end hides that it can be matched. */
  it('turned back: says it can be matched to an amount made private', () => {
    ended('landed', { next: ['new'] }, kept({ way: 'back', amount: units(120) }));
    heading('120 tUSD is public again');
    screen.getByText(/can link it to what you made private/);
    expect(screen.queryByRole('button', { name: 'Turn some back to public' })).toBeNull();
  });

  /* RED WHEN: a no is told as a failure, or the form does not offer to try again. */
  it('refused by the person: nothing was sent and the form is back', () => {
    ended('not-sent', { why: 'declined', next: ['new'] });
    screen.getByText('You said no, so nothing was sent');
    screen.getByRole('textbox', { name: 'Amount' });
  });

  /* RED WHEN: a proof that failed says nothing about memory, or claims a fee was paid. */
  it('not proved: nothing was sent, with what to do', () => {
    ended('not-sent', { why: 'not-made', next: ['new'] });
    heading('Nothing was sent');
    screen.getByText('Your 300 tUSD has not moved, and no fee was paid.');
    screen.getByText(/The network may not have answered, or this device ran out of memory/);
    expect(buttons()).toEqual(['Try again', 'Cancel this']);
  });

  /* RED WHEN: a refusal by the network does not say a fee may be gone. */
  it('refused by the network: the fee may have been taken', () => {
    ended('refused', { next: ['new'] });
    heading('The network refused this');
    screen.getByText('Your 300 tUSD did not become private. It is still in your public balance.');
    screen.getByText('The network fee may have been taken');
    expect(buttons()).toEqual(['Try again']);
  });

  /* RED WHEN: an end that is not certain reads as not sent, or offers a new payment. */
  it('not known: never says nothing was sent, and offers only a look', () => {
    const { conversions, ours } = ended('not-known', { next: ['look'] });
    heading('We cannot tell yet if this was sent');
    screen.getByText('Do not start a new one. That could pay twice.');
    expect(screen.queryByText(/Nothing was sent/i)).toBeNull();
    expect(buttons()).toEqual(['Check again', 'Back to the form']);
    press('Check again');
    expect(conversions.next).toHaveBeenCalledWith(ours, expect.objectContaining({ token: TUSD }), 'look');
  });

  /* RED WHEN: the same payment is offered again by a wallet that never sends it again, or not by the one that does. */
  it('not arrived so far with Lace: the same one may be sent again', () => {
    ended('may-still-land', { next: ['same', 'look'] }, kept({ wallet: 'lace' }));
    heading('It has not arrived so far');
    screen.getByText('Making 300 tUSD private, started today at 14:05.');
    screen.getByText('Sending the same one again is safe');
    expect(buttons()).toEqual(['Send this same payment again', 'Check again', 'Back to the form']);
  });

  /* RED WHEN: a page that could not look says that the payment has not arrived. */
  it('not looked for with Lace: the same one may be sent again, and nothing is said of its arrival', () => {
    ended('not-known', { next: ['same', 'look'] }, kept({ wallet: 'lace' }));
    heading('We cannot tell yet if it arrived');
    expect(buttons()).toContain('Send this same payment again');
  });

  /* RED WHEN: ours promises a send again it does not make. */
  it('not arrived so far with our wallet: check again, and a new one only once it cannot arrive', () => {
    ended('may-still-land', { next: ['look'] });
    screen.getByText(
      'Checking sends nothing. Once it can no longer arrive, this page will say so, and a new payment is then safe.'
    );
    expect(screen.queryByText(/same one again/)).toBeNull();
    expect(buttons()).toEqual(['Check again', 'Back to the form']);
  });

  /* RED WHEN: one that can no longer arrive does not say a new one is safe. */
  it('never arrived: says so and that a new one is safe', () => {
    ended('never-landed', { next: ['new'] });
    heading('It did not arrive, and now it cannot');
    screen.getByText('Your 300 tUSD has not moved. A new payment is safe.');
  });

  /* RED WHEN: a no in the wallet names no token once the form holds none. */
  it('declined: names the token that was asked about', () => {
    ended('not-sent', { why: 'declined', next: ['new'] });
    screen.getByText('Your tUSD has not moved. You can try again, or change the amount.');
  });

  /* RED WHEN: a wallet with no record is taken to mean nothing was paid. */
  it('unknown to the wallet: says to check the balance first', () => {
    ended('no-record', { next: ['clear', 'look'] });
    heading('Your wallet has no record of this');
    screen.getByText(/If the private balance of the account you paid from went up by 300 tUSD, this one arrived/);
    expect(buttons()).toEqual([
      'It did not arrive, clear this',
      'Check again',
      'Read my balance again',
      'Back to the form'
    ]);
  });

  /* RED WHEN: a payment is cleared without being told what a mistake there costs. */
  it('that may be cleared says what clearing one that did arrive costs', () => {
    ended('no-record', { next: ['clear', 'look'] });
    screen.getByText(/a new payment converts it a second time and costs a second fee/);
  });

  /* RED WHEN: a payment the browser kept is said never to have been asked for. */
  it('that this browser would not clear is said to be kept, not never asked', () => {
    ended('not-known', { why: 'not-saved', next: ['look'] });
    screen.getByText('This browser could not clear the payment, so it is kept as it was.');
    expect(screen.queryByText(/so it was not asked for/)).toBeNull();
  });

  /* RED WHEN: a payment already under way is offered as a new one. */
  it('already started elsewhere: it can only be paid once, and only a look is offered', () => {
    ended('another-open', { why: 'unfinished-here', next: ['look'] });
    heading('This one has already started');
    screen.getByText(/it can only be paid once/);
    expect(buttons()).toEqual(['Check it here', 'Back to the form']);
  });

  /* RED WHEN: the wallet's refusal for an earlier payment reads as this one already started. */
  it('stopped by an earlier one: says so', () => {
    ended('another-open', { why: 'another-open', next: ['new'] });
    heading('Another payment has not ended');
    screen.getByText(/Your wallet has an earlier payment of this token that may still arrive/);
  });

  /* RED WHEN: the library's own sentence is not shown. */
  it("shows the converter library's own sentence", () => {
    ended('not-known', { says: 'The library says this.', next: ['look'] }, kept({ wallet: 'lace' }));
    screen.getByText('The library says this.');
  });
});

describe('a payment left unfinished', () => {
  const state: Drawn['state'] = { unfinished: { of: 'read', conversions: [kept()], notRead: [] } };

  /* RED WHEN: a part of the page that did not load leaves the person at a closed form with nothing to do. */
  it('says to reload where the part that names it did not load', async () => {
    draw({ state, tokens: () => Promise.reject(new Error('no such file')) });
    await screen.findByText(/^A payment may be unfinished, so nothing new can start\. Reload the page/u);
  });

  /* RED WHEN: a new payment can be started before the unfinished one has been checked. */
  it('closes the form until it is checked', async () => {
    const { conversions, ours } = draw({ state, answer: connected() });
    screen.getByText('You have an unfinished payment');
    screen.getByText(
      'Making 300 tUSD private, started today at 14:05. It may or may not have gone through. Checking sends nothing.'
    );
    screen.getByText('Check the unfinished payment first.');
    expect((screen.getByRole('textbox', { name: 'Amount' }) as HTMLInputElement).disabled).toBe(true);
    press('Check it now');
    expect(conversions.next).toHaveBeenCalledWith(ours, expect.objectContaining({ wallet: 'ours' }), 'look');
    expect(screen.queryByText('Check the unfinished payment first.')).toBeNull();
  });

  /* RED WHEN: one payment that cannot be told yet keeps the person from the form for good. */
  it('once looked at leaves the form open, and stays listed', () => {
    const what = kept();
    const { conversions } = draw({ state, answer: connected() });
    press('Check it now');
    act(() => conversions.set({ now: { of: 'ended', what, end: end('not-known', { next: ['look'] }) } }));
    press('Back to the form');
    screen.getByText('You have an unfinished payment');
    expect((screen.getByRole('textbox', { name: 'Amount' }) as HTMLInputElement).disabled).toBe(false);
  });

  /* RED WHEN: a record that cannot be read reads as nothing unfinished. */
  it('that cannot be read closes the form and says so', () => {
    draw({ state: { unfinished: { of: 'not-read' } } });
    screen.getByText("We cannot read this browser's record of your payments");
    expect((screen.getByRole('textbox', { name: 'Amount' }) as HTMLInputElement).disabled).toBe(true);
  });

  /* RED WHEN: another tab's change is not read when this one is looked at again. */
  it('is read again when the page is looked at', () => {
    const { conversions } = draw();
    conversions.read.mockClear();
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(conversions.read).toHaveBeenCalled();
  });
});
