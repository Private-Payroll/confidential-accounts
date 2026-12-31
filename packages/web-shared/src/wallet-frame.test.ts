import { ACT_CALL_SCHEMA, PROGRESS_SCHEMA, READY_PING } from 'midnight-identity/profile/channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeWalletFrame,
  keepAWalletWaiting,
  keepNoWalletWaiting,
  mountWalletFrame,
  onWalletFrame,
  walletFrameState,
  walletInThisPage
} from './wallet-frame.js';
import { askWallet, openWalletDialog, WalletClosed } from './wallet-sign-in.js';

// The wallet's place in the page without a browser: each load of the wallet is a frame made here, whose window says
// and is told things by hand.

const WALLET = 'https://wallet.example';
const DAY_MS = 24 * 60 * 60_000;
const nothing = (): void => undefined;

/** One frame made for one load of the wallet. */
const aFrame = (url: string) => {
  const posted: { message: unknown; target: string }[] = [];
  const loads: (() => void)[] = [];
  return {
    url,
    posted,
    /** The browser says the page has loaded, to whoever listens for it. */
    load: () => {
      for (const heard of loads) heard();
    },
    addEventListener: (_type: 'load', heard: () => void) => void loads.push(heard),
    focused: 0,
    gone: false,
    contentWindow: { postMessage: (message: unknown, target: string) => void posted.push({ message, target }) },
    focus() {
      this.focused += 1;
    },
    remove() {
      this.gone = true;
    }
  };
};
type Frame = ReturnType<typeof aFrame>;

/** The place in the page, with every frame ever put in it. */
const aPlace = () => {
  const frames: Frame[] = [];
  mountWalletFrame((url) => {
    const made = aFrame(url);
    frames.push(made);
    return made;
  });
  return { frames, here: () => frames.filter((f) => !f.gone) };
};

/** The page's window: messages are said to it by hand, and it is idle when told so. */
const aPage = () => {
  const heard = new Set<(e: MessageEvent) => void>();
  const idle: (() => void)[] = [];
  return {
    addEventListener: (_t: 'message', h: (e: MessageEvent) => void) => void heard.add(h),
    removeEventListener: (_t: 'message', h: (e: MessageEvent) => void) => void heard.delete(h),
    setTimeout: () => 0,
    clearTimeout: nothing,
    listeners: () => heard.size,
    whenIdle: (run: () => void) => void idle.push(run),
    nowIdle: () => {
      for (const run of idle.splice(0)) run();
    },
    say: (from: Pick<Frame, 'contentWindow'>, data: unknown, origin = WALLET) => {
      const event = Object.defineProperty(new MessageEvent('message', { origin, data }), 'source', {
        value: from.contentWindow
      });
      for (const h of [...heard]) h(event);
    }
  };
};
const READY = { schema: READY_PING };
const ask = (nonce: string) => ({ schema: 'an-ask', nonce });
const asksIn = (f: Frame) => f.posted.map((p) => p.message);

/** A signed-in page with one page of the wallet waiting in it, which has said it is listening. */
const aWaitingWallet = () => {
  const place = aPlace();
  const page = aPage();
  keepAWalletWaiting(WALLET, page, page.whenIdle);
  page.nowIdle();
  const waiting = place.here()[0]!;
  page.say(waiting, READY);
  return { ...place, page, waiting };
};
const refusalOf = (asked: Promise<unknown>) =>
  asked.then(
    () => 'answered',
    (e: unknown) => (e instanceof WalletClosed ? e.refusal.of : 'something else')
  );

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});
afterEach(() => {
  keepNoWalletWaiting();
  closeWalletFrame();
  mountWalletFrame(null);
  vi.useRealTimers();
});

describe('the wallet in this page', () => {
  it('REFUSES to open with no frame mounted, rather than handing back something to wait on', () => {
    expect(walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')).toBeNull();
    expect(walletFrameState()).toBe('away');
  });

  it('OPENS a frame of its own at the wallet and shows it; messages come FROM the frame window', () => {
    const { frames } = aPlace();
    const seen: string[] = [];
    const stop = onWalletFrame((state) => seen.push(state));
    const handle = walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')!;
    const [frame] = frames;
    expect(frame!.url).toBe('https://wallet.example/?ask=1#/approve');
    expect(walletFrameState()).toBe('asking');
    expect(seen).toEqual(['asking']);
    expect(handle.messageSource).toBe(frame!.contentWindow);
    expect(handle.closed).toBe(false);
    handle.postMessage({ hello: 1 }, WALLET);
    expect(frame!.posted).toEqual([{ message: { hello: 1 }, target: WALLET }]);
    handle.focus?.();
    expect(frame!.focused).toBe(1);
    stop();
  });

  it('CLOSING takes the frame away - a hidden frame holding a live wallet is not closed', () => {
    const { here } = aPlace();
    const page = aPage();
    const handle = walletInThisPage(page).open('https://wallet.example/?ask=1#/approve', 'n')!;
    handle.close?.();
    expect(here()).toEqual([]);
    expect(walletFrameState()).toBe('away');
    expect(handle.closed).toBe(true);
    /* RED WHEN: each load of the wallet leaves a listener on the page for ever. */
    expect(page.listeners()).toBe(0);
  });

  it('an OLDER ask closing late does not put away the newer one a person is reading', () => {
    const { here } = aPlace();
    const host = walletInThisPage(aPage());
    const first = host.open('https://wallet.example/?ask=1#/approve', 'n')!;
    const second = host.open('https://wallet.example/?ask=2#/approve', 'n')!;
    expect(first.closed, 'a handle a newer ask replaced is not still open').toBe(true);
    first.leftToRead?.();
    /* RED WHEN: an older ask ending late says a newer one, still under way, is over. */
    expect(walletFrameState()).toBe('asking');
    first.close?.();
    expect(walletFrameState()).toBe('asking');
    expect(here().map((f) => f.url)).toEqual(['https://wallet.example/?ask=2#/approve']);
    expect(second.closed).toBe(false);
  });

  it('UNMOUNTING the place takes the wallet with it', () => {
    const { here } = aPlace();
    const handle = walletInThisPage(aPage()).open('https://wallet.example/?ask=1#/approve', 'n')!;
    mountWalletFrame(null);
    expect(walletFrameState()).toBe('away');
    expect(here()).toEqual([]);
    expect(handle.closed).toBe(true);
  });
});

describe('an ask, spoken through the frame', () => {
  it("HEARS the frame's own window, posts the ask to it, and takes its answer - and nothing else", async () => {
    const { frames, here } = aPlace();
    const page = aPage();
    const asked = askWallet(walletInThisPage(page), WALLET, ask('a'));
    /* a window that is not the frame's, at the wallet's origin, is not the wallet */
    page.say(aFrame('elsewhere'), READY);
    page.say(frames[0]!, READY, 'https://stranger.example');
    expect(asksIn(frames[0]!)).toEqual([]);
    page.say(frames[0]!, READY);
    expect(frames[0]!.posted).toEqual([{ message: ask('a'), target: WALLET }]);
    page.say(frames[0]!, { schema: 'an-answer' });
    expect(await asked).toEqual({ schema: 'an-answer' });
    /* and the wallet is put away once it has answered */
    expect(walletFrameState()).toBe('away');
    expect(here()).toEqual([]);
  });
});

describe('a page of the wallet waits for the next ask', () => {
  it('is loaded once the page is idle, stays out of sight, and is not loaded for nobody', () => {
    const { here } = aPlace();
    const page = aPage();
    keepAWalletWaiting(WALLET, page, page.whenIdle);
    keepAWalletWaiting(WALLET, page, page.whenIdle);
    /* RED WHEN: the wallet is loaded while the page is still drawing what the person signed in to see. */
    expect(here()).toEqual([]);
    page.nowIdle();
    expect(here().map((f) => f.url)).toEqual(['https://wallet.example/#/approve']);
    /* RED WHEN: loading it shows the wallet's window, or says a word to it. */
    expect(walletFrameState()).toBe('away');
    expect(here()[0]!.posted).toEqual([]);
    closeWalletFrame();
    expect(here()).toHaveLength(1);
    keepNoWalletWaiting();
    page.nowIdle();
    /* RED WHEN: a page of the wallet is kept, or loaded again, after the person signed out. */
    expect(here()).toEqual([]);
  });

  it('is asked at once: what it said before the ask came is remembered', async () => {
    const { frames, page, waiting } = aWaitingWallet();
    const asked = askWallet(walletInThisPage(page), WALLET, ask('a'));
    /* RED WHEN: the wallet is loaded again at the press, or the ask waits for a word that was said already. */
    expect(frames).toHaveLength(1);
    expect(asksIn(waiting)).toEqual([ask('a')]);
    expect(walletFrameState()).toBe('asking');
    page.say(waiting, { schema: 'an-answer' });
    expect(await asked).toEqual({ schema: 'an-answer' });
  });

  it.each([
    ['answered', { schema: 'an-answer' }],
    ['declined', { schema: 'midnight-identity/disclosure-refused/v1', reason: 'declined' }]
  ])('is thrown away once its ask is %s, and the next ask finds another page', async (_, end) => {
    const { frames, here, page, waiting } = aWaitingWallet();
    const first = refusalOf(askWallet(walletInThisPage(page), WALLET, ask('company one')));
    page.say(waiting, end);
    await first;
    expect(waiting.gone).toBe(true);
    page.nowIdle();
    const next = here()[0]!;
    /* RED WHEN: the page that held one ask, its approval and its open wallet, is given a second one. */
    expect(next).not.toBe(waiting);
    void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('company two')));
    /* RED WHEN: a last word of the page thrown away counts as the next page's. */
    page.say(waiting, READY);
    expect(asksIn(next)).toEqual([]);
    page.say(next, READY);
    expect(asksIn(next)).toEqual([ask('company two')]);
    expect(asksIn(waiting)).toEqual([ask('company one')]);
    expect(frames).toHaveLength(2);
  });

  it('still loading when the ask comes, is waited for and then asked', () => {
    const { frames, here } = aPlace();
    const page = aPage();
    keepAWalletWaiting(WALLET, page, page.whenIdle);
    page.nowIdle();
    /* RED WHEN: another window at the wallet's address, such as a hidden ask's own frame, speaks for the page that waits. */
    page.say(aFrame('elsewhere'), READY);
    here()[0]!.load();
    void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('a')));
    expect(asksIn(here()[0]!)).toEqual([]);
    page.say(here()[0]!, READY);
    /* RED WHEN: an ask that comes early is lost, or a page that has loaded and is still starting is thrown away. */
    expect(asksIn(here()[0]!)).toEqual([ask('a')]);
    expect(frames).toHaveLength(1);
  });

  it('that has not said it listens after five seconds is loaded again at the ask', () => {
    const { here } = aPlace();
    const page = aPage();
    keepAWalletWaiting(WALLET, page, page.whenIdle);
    page.nowIdle();
    const waiting = here()[0]!;
    vi.advanceTimersByTime(5_000);
    void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('a')));
    /* RED WHEN: an ask is given to a page that failed to load, and waits for an answer that never comes. */
    expect(waiting.gone).toBe(true);
    page.say(here()[0]!, READY);
    expect(asksIn(waiting)).toEqual([]);
    expect(asksIn(here()[0]!)).toEqual([ask('a')]);
  });

  it('that listens takes the ask however long it has waited: whether it is still served is for it to say', () => {
    const { frames, page, waiting } = aWaitingWallet();
    vi.advanceTimersByTime(DAY_MS);
    void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('a')));
    expect(frames).toHaveLength(1);
    expect(asksIn(waiting)).toEqual([ask('a')]);
  });

  it('never takes an ask meant for a wallet at another address', () => {
    const { here, page, waiting } = aWaitingWallet();
    walletInThisPage(page).open('https://other.example/?ask=1#/approve', 'n');
    expect(waiting.gone).toBe(true);
    expect(here().map((f) => f.url)).toEqual(['https://other.example/?ask=1#/approve']);
  });
});

describe('a second ask while the first is under way', () => {
  it("takes the first one's place before the person says yes, and the first is told", async () => {
    const { here, page, waiting } = aWaitingWallet();
    const first = refusalOf(askWallet(walletInThisPage(page), WALLET, ask('first')));
    const second = askWallet(walletInThisPage(page), WALLET, ask('second'));
    /* RED WHEN: the first ask's page waits for minutes for an answer nobody can give any more, or says the person stopped it. */
    expect(await first).toBe('replaced');
    expect(waiting.gone).toBe(true);
    expect(walletFrameState()).toBe('asking');
    page.say(here()[0]!, READY);
    expect(asksIn(here()[0]!)).toEqual([ask('second')]);
    page.say(here()[0]!, { schema: 'an-answer' });
    expect(await second).toEqual({ schema: 'an-answer' });
  });

  it('is told to a window whose ask was not sent yet, whether that ask is made before or after', async () => {
    const { page } = aWaitingWallet();
    const host = walletInThisPage(page);
    const early = openWalletDialog(host, WALLET);
    const late = openWalletDialog(host, WALLET);
    const heard = refusalOf(askWallet(host, WALLET, ask('second'), late));
    /* RED WHEN: a press on another button is told as a wallet that could not be reached. */
    expect(await refusalOf(askWallet(host, WALLET, ask('first'), early))).toBe('replaced');
    openWalletDialog(host, WALLET);
    expect(await heard).toBe('replaced');
  });

  it('leaves the ask under way its own window when a window is asked through twice', async () => {
    const { page } = aWaitingWallet();
    const host = walletInThisPage(page);
    const dialog = openWalletDialog(host, WALLET);
    const first = refusalOf(askWallet(host, WALLET, ask('first'), dialog));
    expect(await refusalOf(askWallet(host, WALLET, ask('again'), dialog))).toBe('window-gone');
    dialog.giveUp();
    /* RED WHEN: a second press on one window leaves the first ask with nobody to stop it. */
    expect(await first).toBe('gave-up');
  });

  it.each([PROGRESS_SCHEMA, ACT_CALL_SCHEMA])(
    'is refused once the wallet is at work on a yes (%s), and taken again when that has ended',
    async (schema) => {
      const { frames, page, waiting } = aWaitingWallet();
      const first = askWallet(walletInThisPage(page), WALLET, ask('first'));
      page.say(waiting, { schema, step: 1, steps: 2 });
      /* RED WHEN: another button cuts off a payment the person has approved. */
      expect(await refusalOf(askWallet(walletInThisPage(page), WALLET, ask('second')))).toBe('busy');
      expect(waiting.gone).toBe(false);
      expect(frames).toHaveLength(1);
      page.say(waiting, { schema: 'an-answer' });
      expect(await first).toEqual({ schema: 'an-answer' });
      void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('third')));
      page.say(frames[1]!, READY);
      /* RED WHEN: the wallet stays refused after the ask it was at work on has ended. */
      expect(asksIn(frames[1]!)).toEqual([ask('third')]);
    }
  );

  it('may follow one the person stopped waiting for', async () => {
    const { frames, page, waiting } = aWaitingWallet();
    const first = refusalOf(askWallet(walletInThisPage(page), WALLET, ask('first')));
    page.say(waiting, { schema: PROGRESS_SCHEMA, step: 1, steps: 2 });
    closeWalletFrame();
    expect(await first).toBe('gave-up');
    void refusalOf(askWallet(walletInThisPage(page), WALLET, ask('second')));
    page.say(frames[1]!, READY);
    expect(asksIn(frames[1]!)).toEqual([ask('second')]);
  });
});

describe("the product's journeys default to the wallet in this page", () => {
  it("SIGNING IN with no window handed in points THIS PAGE'S frame at the wallet, and opens no window", async () => {
    const { frames } = aPlace();
    const opened: string[] = [];
    vi.stubGlobal('window', {
      ...aPage(),
      location: { origin: 'https://app.payroll.example' },
      open: (u: string) => {
        opened.push(u);
        return null;
      }
    });
    vi.stubGlobal('fetch', () => new Promise(nothing));
    try {
      const keyring = await import('./keyring.js');
      void keyring.signInWithWallet('https://identity.payroll.example').catch(nothing);
      expect(frames[0]!.url).toMatch(/^https:\/\/identity\.payroll\.example\/\?ask=\d+#\/approve$/);
      expect(opened, 'a window was opened instead').toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
