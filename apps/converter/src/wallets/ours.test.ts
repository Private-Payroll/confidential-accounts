// @vitest-environment jsdom
/** What the page may say of each end our wallet gives, and of each way that it does not answer. */
import { CONVERSION_STEPS } from 'midnight-identity/profile/act-intents-converter';
import { addressesAndBalancesAnswerFor } from 'midnight-identity/profile/addresses-and-balances';
import { parseAsk } from 'midnight-identity/profile/request';
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { aWalletThatAnswers } from 'vaults-web-shared/testing/a-wallet-that-answers.js';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { allKept } from '../kept.js';
import { impatient, type OurWalletHere, ourWalletHere, PAGE, stoppedAs, WALLET } from '../testing/our-wallet-here.js';
import { ourWallet } from './ours.js';
import type { Running } from './wallet.js';

const TOKEN = 'ab'.repeat(32);
const wanted = { way: 'in', token: TOKEN, amount: 300n } as const;
const running = (): Running => ({ step: () => undefined, begun: () => undefined });

beforeEach(() => {
  vi.stubGlobal('indexedDB', testBrowser().factory);
});

/** Asks for one payment, and tells its end and whether this browser still holds it as unfinished. */
async function endOfAsk(says: OurWalletHere['says'], view?: Openable) {
  const here = ourWalletHere(says);
  const { conversion, end } = await ourWallet(WALLET, view ?? impatient(here.view), PAGE).convert(wanted, running());
  return { here, conversion, end, isUnfinished: (await allKept()).unfinished.length === 1 };
}

describe('a payment asked for once ends', () => {
  it.each([
    ['landed', { ended: 'done', outcome: { state: 'landed' } }, null, ['new'], false],
    ['refused', stoppedAs('refused', 'refused'), null, ['new'], false],
    ['never-landed', stoppedAs('never-landed', 'never-landed'), null, ['new'], false],
    ['not-sent', stoppedAs('declined', 'not-sent'), 'declined', ['new'], false],
    ['not-sent', stoppedAs('no-dust', 'not-sent'), 'no-dust', ['new'], false],
    ['another-open', stoppedAs('another-open', 'no-record'), 'another-open', ['new'], false],
    ['may-still-land', stoppedAs('may-still-land', 'may-still-land'), null, ['look'], true],
    /* A stop with no word on how the payment stands is not known, whatever its reason. */
    ['not-known', stoppedAs('no-account'), 'no-account', ['look'], true],
    ['not-known', stoppedAs('not-read'), 'not-read', ['look'], true],
    ['not-known', { ended: 'done' }, null, ['look'], true]
  ] as const)('%s', async (state, says, why, next, isUnfinished) => {
    /* RED WHEN: a payment that may still arrive is let go of, or one that is over holds up the next. */
    expect(await endOfAsk(() => says)).toMatchObject({ end: { state, why, next, says: null }, isUnfinished });
  });

  it.each([
    ['declined', 'declined'],
    ['unreadable', 'not-understood'],
    ['not-allowed', 'not-allowed'],
    ['expired', 'too-late']
  ])('as not sent where the wallet refused it as %s before anybody approved it', async (refuses, why) => {
    expect(await endOfAsk(() => ({ refuses }))).toMatchObject({
      end: { state: 'not-sent', why, next: ['new'] },
      isUnfinished: false
    });
  });

  it('as not known where what came back cannot be read as an end', async () => {
    const { view } = aWalletThatAnswers(WALLET, () => ({ schema: 'something-else' }));
    /* RED WHEN: an answer this page cannot read is told as a payment that was not sent, and another is offered. */
    expect(await endOfAsk(() => undefined, view)).toMatchObject({
      end: { state: 'not-known', why: 'answer-not-read', next: ['look'] },
      isUnfinished: true
    });
  });

  it('as not known where the person closed the window after it had the ask', async () => {
    const { view } = ourWalletHere(() => undefined);
    let putAway: ((by: 'person') => void) | undefined;
    const closing: Openable = {
      ...view,
      open: (url, target) => {
        const wallet = view.open(url, target);
        if (wallet === null) return null;
        return {
          messageSource: wallet,
          whenPutAway: (run) => {
            putAway = run;
          },
          postMessage: (message, origin) => {
            wallet.postMessage(message, origin);
            putAway?.('person');
          }
        };
      }
    };
    /* RED WHEN: a person who closes the window is told that nothing was sent, of an ask the wallet already had. */
    expect(await endOfAsk(() => undefined, closing)).toMatchObject({
      end: { state: 'not-known', why: 'stopped-by-you', next: ['look'] },
      isUnfinished: true
    });
  });

  it('as not sent where the window never opened, or the wallet is at work on another', async () => {
    const { view } = ourWalletHere(() => undefined);
    const shut = { ...view, open: () => null };
    expect((await endOfAsk(() => undefined, shut)).end).toMatchObject({ state: 'not-sent', why: 'no-window' });
    expect((await endOfAsk(() => undefined, { ...shut, busy: () => true })).end).toMatchObject({
      state: 'not-sent',
      why: 'busy'
    });
  });
});

describe('a look', () => {
  const looked = async (says: OurWalletHere['says']) => {
    const first = await endOfAsk(() => undefined);
    if (first.conversion === null) throw new Error('nothing was kept');
    first.here.says = says;
    const end = await ourWallet(WALLET, impatient(first.here.view), PAGE).look(first.conversion, running());
    expect(first.here.asks.map(({ fields }) => fields['lookAgain'])).toEqual(['no', 'yes']);
    return { end, isUnfinished: (await allKept()).unfinished.length === 1 };
  };

  it('ends the payment as the wallet knows it', async () => {
    expect(await looked(() => stoppedAs('never-landed', 'never-landed'))).toMatchObject({
      end: { state: 'never-landed', next: ['new'] },
      isUnfinished: false
    });
  });

  it.each(['declined', 'expired', 'not-allowed'])(
    'that was refused as %s says nothing of the payment',
    async (refuses) => {
      /* RED WHEN: a person who says no to a look is told that the payment was not sent, and pays again. */
      expect(await looked(() => ({ refuses }))).toMatchObject({
        end: { state: 'not-known', next: ['look'] },
        isUnfinished: true
      });
    }
  );

  it('that finds another payment open does not take this one for one that never began', async () => {
    expect(await looked(() => stoppedAs('another-open', 'no-record'))).toMatchObject({
      end: { state: 'another-open', next: ['look', 'clear'] },
      isUnfinished: true
    });
  });
});

describe('the steps the page shows', () => {
  const shownFor = async (steps: OurWalletHere['steps']) => {
    const here = ourWalletHere(() => stoppedAs('may-still-land', 'may-still-land'));
    here.steps = steps;
    const shown: string[] = [];
    await ourWallet(WALLET, impatient(here.view), PAGE).convert(wanted, {
      step: (step) => void shown.push(step),
      begun: () => undefined
    });
    return shown;
  };

  it('are those of the wallet, by its own list', async () => {
    const steps = CONVERSION_STEPS.payment.map((_step, at) => ({
      step: at + 1,
      steps: CONVERSION_STEPS.payment.length
    }));
    /* RED WHEN: "Sent" is shown before the wallet has sent, or the longest wait has no word of its own. */
    expect(await shownFor(steps)).toEqual(['asking', 'reading', 'proving', 'paying', 'waiting']);
  });

  it('stay as they were for a wallet that counts its steps otherwise', async () => {
    /* RED WHEN: a payment that is being sent is shown as one that is only looked for, or as sent before it is. */
    expect(await shownFor([{ step: 4, steps: 5 }])).toEqual(['asking']);
  });
});

describe('what the wallet holds', () => {
  const NIGHT = '00'.repeat(32);
  const holding = (read: { private: number | null; public: number | null }) =>
    aWalletThatAnswers(WALLET, (message) => {
      const ask = parseAsk(message, PAGE, Date.now());
      if (ask.kind !== 'addresses-and-balances') throw new Error('that asks for no balances');
      const balances = [
        { token: NIGHT, amount: '9', visibility: 'public' as const },
        { token: TOKEN, amount: '340282366920938463463374607431768211455', visibility: 'private' as const }
      ].filter(({ visibility }) => read[visibility] !== null);
      return addressesAndBalancesAnswerFor(ask, { balances, read }, Date.now());
    });

  it('is asked for with no address, and read to the last unit', async () => {
    const { view, asked } = holding({ private: 1, public: 1 });
    expect(await ourWallet(WALLET, view, PAGE).connect()).toEqual({
      of: 'connected',
      holdings: {
        public: { of: 'read', tokens: [{ id: NIGHT, amount: 9n }] },
        private: { of: 'read', tokens: [{ id: TOKEN, amount: 340282366920938463463374607431768211455n }] },
        dust: 'not-told'
      }
    });
    /* RED WHEN: this page asks where a person is paid in private. */
    expect(asked).toMatchObject([{ kind: 'addresses-and-balances', withoutAddress: true }]);
  });

  it('is not told as nothing on a side that was not read', async () => {
    const { view } = holding({ private: null, public: 1 });
    expect(await ourWallet(WALLET, view, PAGE).holdings()).toMatchObject({
      holdings: { private: { of: 'not-read' }, public: { of: 'read' } }
    });
  });

  it('is not here where the person said no, or no wallet is set up', async () => {
    const { view } = aWalletThatAnswers(WALLET, () => ({
      schema: 'midnight-identity/disclosure-refused/v1',
      reason: 'declined'
    }));
    expect(await ourWallet(WALLET, view, PAGE).connect()).toEqual({ of: 'stopped', why: 'declined' });
    expect(await ourWallet('', view, PAGE).connect()).toEqual({ of: 'stopped', why: 'not-set-up' });
  });
});
