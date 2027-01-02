// @vitest-environment jsdom
/** The main rule for payments with our wallet: the page asks for a payment once, and from then on only looks for it. */
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Openable } from 'vaults-web-shared/wallet-sign-in.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type Conversions, conversions } from './conversion.js';
import type * as Kept from './kept.js';
import { type AllKept, allKept } from './kept.js';
import {
  impatient,
  LANDED,
  type OurWalletHere,
  ourWalletHere,
  PAGE,
  stoppedAs,
  WALLET
} from './testing/our-wallet-here.js';
import { ourWallet } from './wallets/ours.js';
import type { Conversion, PageWallet } from './wallets/wallet.js';

/* Reads what is kept as the page does. One test makes this read wait. */
vi.mock('./kept.js', async (original) => {
  const kept = await original<typeof Kept>();
  return { ...kept, allKept: vi.fn(kept.allKept) };
});

const TOKEN = 'ab'.repeat(32);
const wanted = { way: 'in', token: TOKEN, amount: 300n } as const;

let browser: TestBrowser;
let wallet: OurWalletHere;
beforeEach(() => {
  browser = testBrowser();
  vi.stubGlobal('indexedDB', browser.factory);
  wallet = ourWalletHere(() => LANDED);
});

/** One load of the page in a tab: a reload is another one. */
interface Tab {
  readonly its: Conversions;
  readonly ours: PageWallet;
}
const aTab = (view = impatient(wallet.view)): Tab => ({ its: conversions(), ours: ourWallet(WALLET, view, PAGE) });

async function unfinishedIn({ its }: Tab): Promise<Conversion> {
  await its.read();
  const { unfinished } = its.state();
  const [one, ...more] = unfinished.of === 'read' ? unfinished.conversions : [];
  if (one === undefined || more.length > 0) throw new Error('there is not one unfinished payment');
  return one;
}
const endIn = ({ its }: Tab) => {
  const { now } = its.state();
  if (now.of !== 'ended') throw new Error(`it is ${now.of}`);
  return now.end;
};

describe('a payment that lands', () => {
  it('is asked for with the token, the amount and a number, and nothing else', async () => {
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    expect(endIn(tab)).toMatchObject({ state: 'landed', landed: '4f'.repeat(32), next: ['new'] });
    /* RED WHEN: the page says who is paid, or asks for anything but what the person settled. */
    expect(wallet.asks).toEqual([
      {
        name: 'wrap',
        fields: { token: TOKEN, amount: '300', payment: expect.stringMatching(/^[0-9a-f]{64}$/u), lookAgain: 'no' }
      }
    ]);
    await tab.its.read();
    expect(tab.its.state()).toMatchObject({ unfinished: { conversions: [] }, converted: [TOKEN] });
  });

  it('is another payment, under another number, the next time', async () => {
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    tab.its.done();
    await tab.its.start(tab.ours, { ...wanted, way: 'back' });
    expect(wallet.asks.map(({ name }) => name)).toEqual(['wrap', 'unwrap']);
    expect(new Set(wallet.asks.map(({ fields }) => fields['payment'])).size).toBe(2);
  });
});

describe('a payment whose end the page never heard', () => {
  it('is kept before the window opens, so a page that is gone by then only looks for it', async () => {
    const open = vi.fn<Openable['open']>(() => {
      throw new Error('the page was closed');
    });
    const tab = aTab({ ...wallet.view, open });
    await tab.its.start(tab.ours, wanted);
    expect(open).toHaveBeenCalledTimes(1);
    const after = aTab();
    const found = await unfinishedIn(after);
    wallet.says = () => stoppedAs('no-record', 'no-record');
    await after.its.start(after.ours, wanted);
    /* RED WHEN: a page opened again starts another payment in the place of one it cannot tell of. */
    expect(endIn(after)).toMatchObject({ state: 'another-open', why: 'unfinished-here', next: ['look'] });
    await after.its.next(after.ours, found, 'look');
    expect(wallet.asks.map(({ fields }) => [fields['lookAgain'], fields['payment']])).toEqual([['yes', found.id]]);
  });

  it('is not told as unsent where the window was lost, and the next press looks', async () => {
    wallet.says = () => undefined;
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    /* RED WHEN: a window that went quiet after it was asked is read as a payment that was not sent. */
    expect(endIn(tab)).toEqual({ state: 'not-known', why: 'window-lost', landed: null, says: null, next: ['look'] });
    const lost = await unfinishedIn(tab);
    wallet.says = () => LANDED;
    await tab.its.next(tab.ours, lost, 'look');
    expect(endIn(tab).state).toBe('landed');
    expect(wallet.sent()).toBe(1);
  });

  it('is only looked for, however often, where the wallet has lost its own record too', async () => {
    wallet.says = () => undefined;
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    const lost = await unfinishedIn(tab);
    /* The wallet's site data was cleared. If it were asked for this payment, it would start it as a new one. */
    wallet.says = ({ fields }) => (fields['lookAgain'] === 'yes' ? stoppedAs('no-record', 'no-record') : LANDED);
    for (const press of [tab, aTab(), aTab()]) {
      await press.its.read();
      await press.its.start(press.ours, wanted);
      await press.its.next(press.ours, lost, 'look');
      await press.its.next(press.ours, lost, 'same');
      expect(endIn(press)).toMatchObject({ state: 'no-record', next: ['look', 'clear'] });
    }
    /* RED WHEN: a payment that may still land is sent a second time because nothing remembers the first. */
    expect(wallet.sent()).toBe(1);
  });

  it('makes room for another only once the person says that it did not arrive', async () => {
    wallet.says = () => undefined;
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    const lost = await unfinishedIn(tab);
    await tab.its.next(tab.ours, lost, 'clear');
    /* RED WHEN: a payment nobody has looked for can be put away. */
    expect((await unfinishedIn(tab)).id).toBe(lost.id);
    wallet.says = ({ fields }) => (fields['lookAgain'] === 'yes' ? stoppedAs('no-record', 'no-record') : LANDED);
    await tab.its.next(tab.ours, lost, 'look');
    await tab.its.next(tab.ours, lost, 'clear');
    expect(tab.its.state()).toMatchObject({ now: { of: 'idle' }, unfinished: { conversions: [] } });
    await tab.its.start(tab.ours, wanted);
    expect(wallet.asks.at(-1)?.fields['payment']).not.toBe(lost.id);
  });
});

describe('two presses', () => {
  it('in one tab start one payment', async () => {
    const tab = aTab();
    await Promise.all([tab.its.start(tab.ours, wanted), tab.its.start(tab.ours, wanted)]);
    expect(wallet.sent()).toBe(1);
  });

  it('start nothing of another token while one runs', async () => {
    const tab = aTab();
    const other = { ...wanted, token: 'cd'.repeat(32) };
    await Promise.all([tab.its.start(tab.ours, wanted), tab.its.start(tab.ours, other)]);
    /* RED WHEN: a second payment takes the wallet's window from the first, whose end is then never heard. */
    expect(wallet.asks.map(({ fields }) => fields['token'])).toEqual([TOKEN]);
  });

  it('in two tabs start one payment, and the other tab is shown the one that is there', async () => {
    wallet.says = () => stoppedAs('may-still-land', 'may-still-land');
    const [one, two] = [aTab(), aTab()];
    await Promise.all([one.its.start(one.ours, wanted), two.its.start(two.ours, wanted)]);
    /* RED WHEN: two tabs each send a payment of the same token. */
    expect(wallet.sent()).toBe(1);
    expect([endIn(one).state, endIn(two).state].sort()).toEqual(['another-open', 'may-still-land']);
    for (const tab of [one, two]) {
      const { now } = tab.its.state();
      expect(now).toMatchObject({ what: { id: (await unfinishedIn(tab)).id } });
    }
  });
});

describe('what the page does with a wallet that is not the one, or that fails', () => {
  const lace = (more: Partial<PageWallet> = {}): PageWallet => ({
    ...aTab().ours,
    name: 'lace',
    look: vi.fn(async () => {
      throw new Error('it was asked');
    }),
    ...more
  });

  it('asks nothing of another wallet than the one that made a payment', async () => {
    wallet.says = () => undefined;
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    const other = lace();
    await tab.its.next(other, await unfinishedIn(tab), 'look');
    /* RED WHEN: Lace is asked about a payment of our wallet, finds none, and lets it be made again. */
    expect(other.look).not.toHaveBeenCalled();
    expect(endIn(tab)).toMatchObject({ why: 'window-lost' });
  });

  it('does not know what became of a payment where the wallet’s own code failed', async () => {
    const tab = aTab();
    const failing = lace({
      convert: async () => {
        throw new Error('a fault nobody expected');
      }
    });
    await tab.its.start(failing, wanted);
    /* RED WHEN: a fault in the middle of a payment is told as nothing sent, and another is offered. */
    expect(endIn(tab)).toMatchObject({ state: 'not-known', next: ['look'] });
  });
});

describe('a record that is read while it changes', () => {
  it('is shown as the later read has it', async () => {
    wallet.says = () => undefined;
    const tab = aTab();
    await tab.its.start(tab.ours, wanted);
    const { id } = await unfinishedIn(tab);
    const other = conversions();
    let answerTheFirst = (_kept: AllKept): void => undefined;
    vi.mocked(allKept).mockReturnValueOnce(new Promise((resolve) => (answerTheFirst = resolve)));
    const first = other.read();
    await other.read();
    answerTheFirst({ unfinished: [], notRead: [], converted: [] });
    await first;
    /* RED WHEN: a slow read from before a payment was kept says that nothing is unfinished, and another is started. */
    expect(other.state().unfinished).toMatchObject({ conversions: [{ id }] });
  });
});

describe('a person who stops waiting', () => {
  it('stops nothing before the payment is kept, when there is nothing yet to look for', async () => {
    const tab = aTab();
    const running = tab.its.start(tab.ours, wanted);
    tab.its.stopWaiting();
    /* RED WHEN: a press in the first moment shows an end with nothing in it to look for, and hides the payment that starts. */
    expect(tab.its.state().now.of).toBe('running');
    await running;
    expect(endIn(tab).state).toBe('landed');
  });

  it('may look, and is told the end once it comes', async () => {
    let answers!: () => void;
    const answered = new Promise<void>((resolve) => {
      answers = resolve;
    });
    const tab = aTab();
    const slow: PageWallet = {
      ...tab.ours,
      convert: async (what, running) => {
        const asked = await tab.ours.convert(what, running);
        await answered;
        return asked;
      }
    };
    const running = tab.its.start(slow, wanted);
    await vi.waitFor(() =>
      expect(tab.its.state().now).toMatchObject({ of: 'running', what: { token: TOKEN, id: expect.any(String) } })
    );
    tab.its.stopWaiting();
    /* RED WHEN: a person who stopped waiting is told that nothing was sent, or is offered another payment. */
    expect(endIn(tab)).toMatchObject({ state: 'not-known', why: 'stopped-waiting', next: ['look'] });
    answers();
    await running;
    expect(endIn(tab).state).toBe('landed');
  });
});

describe('what this browser keeps', () => {
  it('stops everything where it cannot be read, and says so', async () => {
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new DOMException('no', 'SecurityError');
      }
    });
    const tab = aTab();
    await tab.its.read();
    expect(tab.its.state().unfinished).toEqual({ of: 'not-read' });
    await tab.its.start(tab.ours, wanted);
    /* RED WHEN: a payment is asked for that this browser could not keep. */
    expect(endIn(tab)).toMatchObject({ state: 'not-sent', why: 'not-saved' });
    expect(wallet.asks).toEqual([]);
  });
});
