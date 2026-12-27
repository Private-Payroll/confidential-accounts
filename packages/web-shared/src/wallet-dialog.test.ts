import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { identityFromWords } from 'midnight-identity';
import { READY_PING } from 'midnight-identity/profile/channel';
import { parseAsk } from 'midnight-identity/profile/request';
import { foundedAsTheWalletAnswers, keyringAsTheWalletAnswers } from 'vaults-wallet/testing/a-wallet-founds-a-company';
import { afterEach, describe, expect, it } from 'vitest';

import type { Openable, WalletWindow } from './wallet-sign-in.js';
import { askWallet, openWalletDialog, WALLET_DIALOG_NAME, WALLET_DIALOG_SIZE, WalletClosed } from './wallet-sign-in.js';

/** The wallet opens as a dialog, and it opens at all. */

const WALLET = 'https://wallet.example';
const US = 'https://payroll.example';
/** The address the stub server says a sign-in was for, in a shape the wallet's parser accepts. */
const SIGNED_IN = 'mn_addr_test1qqqqqqqqqqqqqqqqqqqq';
const identity = identityFromWords(TEST_MNEMONIC);

/** What an ask that was refused threw, held to be the dialog's own refusal. */
const closedBy = (e: unknown): WalletClosed => {
  if (e instanceof WalletClosed) return e;
  throw e;
};

/** A wallet that holds the signed-in address and gives the keyring key for it, founding a company as the wallet does when asked to start one. */
const givesTheKeys = (ask: unknown): unknown => {
  const parsed = parseAsk(ask, US, Date.now());
  if (parsed.kind !== 'keyring') return { schema: 'a-sign-in' };
  if (parsed.drawLabel) return foundedAsTheWalletAnswers(identity, parsed, (a) => a === SIGNED_IN);
  return keyringAsTheWalletAnswers(identity, parsed, (a) => a === SIGNED_IN);
};

interface Opened {
  url: string;
  target: string;
  features: string;
}

/** A window that records what was opened, and can be driven through the conversation by hand. */
class ARecordingView implements Openable {
  readonly opened: Opened[] = [];
  readonly posted: { message: unknown; target: string }[] = [];
  focused = 0;
  closed = 0;
  /** A wallet at the other end, when a test wants the journey to finish. */
  answers: ((ask: unknown) => unknown) | null = null;
  private handler: ((e: MessageEvent) => void) | null = null;
  private readonly timers = new Map<number, () => void>();
  private nextTimer = 1;

  constructor(private readonly happened: string[] = []) {}

  /** Where this page's own window sits, so the centring can be checked. */
  readonly screenX = 100;
  readonly screenY = 50;
  readonly outerWidth = 1200;
  readonly outerHeight = 900;

  /** The same window handed back for the same name, as a browser does. */
  private readonly windows = new Map<string, WalletWindow>();
  /** The most recent window, which a message from the wallet comes from; never looked up by the dialog's own name. */
  private last: WalletWindow | null = null;

  /** Every window this view has ever made, closed or not. */
  readonly made: WalletWindow[] = [];

  /** The browser says no to the next one. */
  refuseTheNextOpen = false;

  /**
   * What the person did while the page was opening a window. Reading `closed` and then opening are two steps and a
   * person is not obliged to wait between them; this is the only way to put a test inside that gap.
   */
  duringTheNextOpen: (() => void) | null = null;

  open(url: string, target: string, features?: string): WalletWindow | null {
    const during = this.duringTheNextOpen;
    this.duringTheNextOpen = null;
    if (during) during();
    if (this.refuseTheNextOpen) {
      this.refuseTheNextOpen = false;
      this.opened.push({ url, target, features: features ?? '' });
      this.happened.push(`open ${target} REFUSED`);
      return null;
    }
    this.opened.push({ url, target, features: features ?? '' });
    this.happened.push(`open ${target}`);
    /* A name reaches a window that is still there, and a closed one is not there. */
    const existing = this.windows.get(target);
    if (existing && existing.closed !== true) return existing;

    let gone = false;
    const made: WalletWindow = {
      postMessage: (message: unknown, t: string) => {
        /* A closed window swallows it. `window.postMessage` on a window that has been closed is not an error and is
         * not delivered: there is no document at the other end to receive it. */
        if (gone) return;
        this.posted.push({ message, target: t });
        if (this.answers) {
          const said = this.answers(message);
          queueMicrotask(() => this.fromTheWallet(said, WALLET, made));
        }
      },
      focus: () => {
        this.focused += 1;
      },
      /* Closing is a state and not a tally. */
      close: () => {
        gone = true;
        this.closed += 1;
      },
      get closed(): boolean {
        return gone;
      }
    };
    this.windows.set(target, made);
    this.made.push(made);
    this.last = made;
    return made;
  }

  /** Windows this view made that are still on somebody's screen. */
  stillOpen(): WalletWindow[] {
    return this.made.filter((w) => w.closed !== true);
  }

  addEventListener(_t: 'message', h: (e: MessageEvent) => void): void {
    this.handler = h;
    if (this.answers) queueMicrotask(() => this.fromTheWallet({ schema: READY_PING }));
  }
  removeEventListener(): void {
    this.handler = null;
  }
  setTimeout(handler: () => void): number {
    const id = this.nextTimer++;
    this.timers.set(id, handler);
    return id;
  }
  clearTimeout(id: number): void {
    this.timers.delete(id);
  }

  /** The deadline, run rather than waited for. */
  fireTimers(): void {
    const due = [...this.timers.entries()];
    this.timers.clear();
    for (const [, run] of due) run();
  }

  /** Is anything still waiting on a deadline? */
  get waiting(): number {
    return this.timers.size;
  }

  /**
   * A message from the wallet's window, at the wallet's origin, from the window named: `event.source` is what the page
   * checks.
   */
  fromTheWallet(data: unknown, origin = WALLET, from: WalletWindow | null = this.last): void {
    if (from !== null && from.closed === true) return;
    const event = new MessageEvent('message', { origin, data });
    Object.defineProperty(event, 'source', { value: from });
    this.handler?.(event);
  }
}

/** A view whose browser refuses to open anything. */
class ABlockedView extends ARecordingView {
  override open(url: string, target: string, features?: string): WalletWindow | null {
    super.open(url, target, features);
    return null;
  }
}

const featureOf = (features: string, key: string): number =>
  Number(new Map(features.split(',').map((p) => [p.split('=')[0], p.split('=')[1]] as const)).get(key));

/* ------------------------------------------------------------------------ */

describe('§1 — THE WINDOW IS OPENED IN THE CLICK, BEFORE ANYTHING IS AWAITED', () => {
  /** The order, written down as it happens. */
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;

  const aServer = (happened: string[], hold?: string) => {
    let release: (() => void) | null = null;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl: typeof fetch = async (url, init) => {
      happened.push(`fetch ${String(init?.method ?? 'GET')} ${String(url)}`);
      if (hold && String(url).includes(hold)) await held;
      return Response.json({
        nonce: 'n1',
        handle: 'h1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        session: { token: 'tok' },
        address: SIGNED_IN,
        created: true,
        user: { id: 'usr_1', email: null, name: '' },
        company: 'co_' + 'a1'.repeat(32),
        account: 'a2'.repeat(32)
      });
    };
    return { fetchImpl, letItAnswer: () => release?.() };
  };

  afterEach(async () => {
    globalThis.fetch = realFetch;
    (globalThis as { window?: unknown }).window = realWindow;
    const keyring = await import('./keyring.js');
    keyring.forgetLocally();
  });

  it('WATCHED FAILING: SIGNING IN OPENS THE WALLET BEFORE THE CHALLENGE IS ASKED FOR', async () => {
    const happened: string[] = [];
    const view = new ARecordingView(happened);
    view.answers = () => ({ schema: 'a-sign-in' });
    const server = aServer(happened, '/challenge');
    (globalThis as { window?: unknown }).window = Object.assign(view, { location: { origin: US } });
    globalThis.fetch = server.fetchImpl;

    const keyring = await import('./keyring.js');
    /* Not awaited, and that is the test. Everything before the first `await` inside `signInWithWallet` has run by
     * the time this line returns. */
    const journey = keyring.signInWithWallet(WALLET, undefined, view);

    expect(happened[0]).toBe(`open ${WALLET_DIALOG_NAME}`);
    expect(happened[1]).toBe('fetch POST /api/auth/wallet/challenge');
    expect(view.opened).toHaveLength(1);
    expect(view.opened[0]!.url.startsWith(`${WALLET}/`)).toBe(true);
    expect(view.opened[0]!.url).toContain('#/approve');
    /* The window is open and the server has still not said one word. */
    expect(view.posted).toHaveLength(0);

    server.letItAnswer();
    await journey;
  });
});

describe('§1 — IT IS A DIALOG RATHER THAN A TAB', () => {
  it('WATCHED FAILING: it is opened with a size and centred on the page that opened it', () => {
    const view = new ARecordingView();
    openWalletDialog(view, WALLET);

    const { features } = view.opened[0]!;
    /* `popup` is the only thing that makes it a window rather than a tab. */
    expect(features).toContain('popup=1');
    expect(featureOf(features, 'width')).toBe(WALLET_DIALOG_SIZE.width);
    expect(featureOf(features, 'height')).toBe(WALLET_DIALOG_SIZE.height);
    /* Centred across the opener: 100 + (1200 - 460) / 2. */
    expect(featureOf(features, 'left')).toBe(470);
    /* A third of the way down it: 50 + (900 - 760) / 3. */
    expect(featureOf(features, 'top')).toBe(97);
  });

  it('AND `noopener` IS NOT AMONG THEM, because it would break both sides', () => {
    /* It would withhold the handle this side answers through AND `window.opener` on the wallet's side, which is the
     * only thing the wallet's channel accepts a message from. */
    const view = new ARecordingView();
    openWalletDialog(view, WALLET);
    expect(view.opened[0]!.features).not.toContain('noopener');
    expect(view.opened[0]!.features).not.toContain('noreferrer');
  });

  it('WATCHED FAILING: A SECOND ASK REUSES THE WINDOW AND BRINGS IT FORWARD', () => {
    const view = new ARecordingView();
    const first = openWalletDialog(view, WALLET);
    const second = openWalletDialog(view, WALLET);

    /* One name, so the browser hands back the window already on screen. */
    expect(view.opened.map((o) => o.target)).toEqual([WALLET_DIALOG_NAME, WALLET_DIALOG_NAME]);
    expect(second.wallet).toBe(first.wallet);
    /* Brought forward both times — a wallet behind the page that asked looks
     * exactly like a page that did nothing. */
    expect(view.focused).toBe(2);
    /* And re-navigated. The wallet's channel answers one request per load and ignores a second, so a window merely
     * focused would receive the second ask at a page that has already settled and nothing would come back. */
    expect(view.opened[0]!.url).not.toBe(view.opened[1]!.url);
  });

  it('WATCHED FAILING: THE DIALOG IS CLOSED WHEN THE ANSWER ARRIVES', async () => {
    const view = new ARecordingView();
    const answer = askWallet(view, WALLET, { schema: 'an-ask' });
    view.fromTheWallet({ schema: READY_PING });
    expect(view.posted).toHaveLength(1);
    view.fromTheWallet({ schema: 'the-answer' });

    await expect(answer).resolves.toMatchObject({ schema: 'the-answer' });
    expect(view.closed).toBe(1);
  });

  it('and when the person refuses it in their wallet', async () => {
    const view = new ARecordingView();
    const answer = askWallet(view, WALLET, { schema: 'an-ask' });
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'midnight-identity/disclosure-refused/v1', reason: 'declined' });

    await expect(answer).rejects.toBeInstanceOf(WalletClosed);
    expect(view.closed).toBe(1);
  });
});

describe('§1 — THE PERSON CAN STOP WAITING, AND THE REFUSAL IS NOT BLAME', () => {
  it('WATCHED FAILING: GIVING UP CLOSES THE DIALOG AND REFUSES WHAT IS IN FLIGHT', async () => {
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    const answer = askWallet(view, WALLET, { schema: 'an-ask' }, dialog);

    dialog.giveUp();

    const refusal = await answer.then(() => null, closedBy);
    expect(refusal).toBeInstanceOf(WalletClosed);
    expect(refusal!.refusal.of).toBe('gave-up');
    expect(refusal!.message).toContain('Nothing was signed');
    expect(view.closed).toBe(1);
    /* Twice is not two closes and not two refusals. */
    dialog.giveUp();
    expect(view.closed).toBe(1);
  });

  it('WATCHED FAILING: A WINDOW THAT DID NOT OPEN DOES NOT BLAME THE PERSON’S BROWSER', async () => {
    /* The usual reason is that the page spent its permission before it used it, so the browser is not blamed. */
    const view = new ABlockedView();
    const refusal = await askWallet(view, WALLET, { schema: 'an-ask' }).then(() => null, closedBy);

    expect(refusal).toBeInstanceOf(WalletClosed);
    expect(refusal!.refusal.of).toBe('no-wallet-tab');
    expect(refusal!.message).not.toContain('Allow pop-ups');
    expect(refusal!.message).not.toContain('your browser stopped');
    expect(refusal!.message).toContain('nothing has been signed');
    expect(refusal!.message).toContain('this page has to get right');
  });
});

/* ------------------------------------------------------------------------ */

/** The invitee's two asks, through one window. */
describe('§2 — TWO ASKS THROUGH ONE DIALOG', () => {
  /** Let queued work run, the way a browser would between two paints. */
  const flush = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0);
    });

  /**
   * What happened, rather than whether it hung. An ask that reaches nothing does not fail — it waits, and a test that
   * merely awaited it would report a thirty-second timeout instead of the sentence a person actually reads.
   */
  async function whatHappened<T>(
    view: ARecordingView,
    journey: Promise<T>
  ): Promise<
    | { readonly of: 'answered'; readonly answer: T }
    | { readonly of: 'refused'; readonly refusal: WalletClosed }
    | { readonly of: 'never' }
  > {
    let seen: { of: 'answered'; answer: T } | { of: 'refused'; refusal: WalletClosed } | null = null;
    void journey.then(
      (answer) => {
        seen = { of: 'answered', answer };
      },
      (refusal: WalletClosed) => {
        seen = { of: 'refused', refusal };
      }
    );
    await flush();
    if (seen === null) {
      view.fireTimers();
      await flush();
    }
    return seen ?? { of: 'never' };
  }

  it('WATCHED FAILING: THE DOUBLE CAN EXPRESS A CLOSED WINDOW AT ALL', () => {
    /* This is the harness's own pin and it is the first case on purpose. The journey below is only evidence about
     * the product while these four lines hold. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    const window = dialog.wallet!;

    expect(window.closed).toBe(false);
    window.close!();
    expect(window.closed).toBe(true);

    /* A closed window is not an error to post to. It is a nobody. */
    window.postMessage({ schema: 'an-ask' }, WALLET);
    expect(view.posted).toHaveLength(0);

    /* And the name no longer reaches it, so opening again makes a new one —
     * which is what a retry does, and why a retry gets a window at all. */
    expect(openWalletDialog(view, WALLET).wallet).not.toBe(window);
  });

  it('WATCHED FAILING: BOTH ASKS GET AN ANSWER, AND THE SECOND DOES NOT TIME OUT', async () => {
    /* The whole of the invitee's journey, at the layer that breaks it. One dialog, opened in the click; two asks
     * driven through it, in order, each answered by the wallet. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    /* What the invitation screen says the moment it opens the window, and the whole of what it says. Without it the
     * first answer takes the window away with it. */
    dialog.moreThanOneAsk();

    const one = askWallet(view, WALLET, { schema: 'the-company-key' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-key' });
    expect(await whatHappened(view, one)).toEqual({ of: 'answered', answer: { schema: 'the-key' } });
    /* The window is STILL THERE, which is the whole of the repair. */
    expect(dialog.wallet!.closed).toBe(false);

    const two = askWallet(view, WALLET, { schema: 'where-the-money-goes' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-address' });
    expect(await whatHappened(view, two)).toEqual({ of: 'answered', answer: { schema: 'the-address' } });

    /* Two asks, and the person saw ONE window — which is the thing the
     * shared dialog was for. */
    expect(view.opened.map((o) => o.target)).toEqual([WALLET_DIALOG_NAME, WALLET_DIALOG_NAME]);
    expect(new Set(view.opened.map((o) => o.url)).size).toBe(2);
  });

  it('WATCHED FAILING: AND THE SECOND ASK REACHES A DOCUMENT THAT HAS NOT ANSWERED YET', async () => {
    /* The second mechanism, and it is independent of the first. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    dialog.moreThanOneAsk();

    const one = askWallet(view, WALLET, { schema: 'the-company-key' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-key' });
    await whatHappened(view, one);

    const before = view.opened.length;
    const two = askWallet(view, WALLET, { schema: 'where-the-money-goes' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-address' });
    await whatHappened(view, two);

    expect(view.opened.length).toBe(before + 1);
    const [first, second] = [view.opened[before - 1]!.url, view.opened[before]!.url];
    expect(second).not.toBe(first);
  });

  it('WATCHED FAILING: A WINDOW THE PERSON CLOSED IS REFUSED BY NAME RATHER THAN WAITED ON', async () => {
    /* With no window left it says so at once: a page may only open one while it handles a press. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    dialog.wallet!.close!();

    const asking = askWallet(view, WALLET, { schema: 'an-ask' }, dialog);
    /* Read before anything runs the timers, since `whatHappened` fires whatever is pending. */
    expect(view.waiting).toBe(0);

    const what = await whatHappened(view, asking);

    expect(what.of).toBe('refused');
    const refusal = closedBy('refusal' in what ? what.refusal : what);
    expect(refusal.refusal.of).toBe('window-gone');
    expect(refusal.message).toContain('nothing has been signed');
    /* And it did not talk to the window that is not there. */
    expect(view.posted).toHaveLength(0);
  });

  it('WATCHED FAILING: A RE-NAVIGATION THE BROWSER REFUSES IS REFUSED BY NAME TOO', async () => {
    /* A re-navigation the browser refuses is known only from what `view.open` returns; dropped, the page would post
     * into a document that has already answered and wait twenty seconds. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    dialog.moreThanOneAsk();

    const one = askWallet(view, WALLET, { schema: 'the-company-key' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-key' });
    await whatHappened(view, one);

    view.refuseTheNextOpen = true;
    const posted = view.posted.length;
    const two = askWallet(view, WALLET, { schema: 'where-the-money-goes' }, dialog);
    expect(view.waiting).toBe(0);

    const what = await whatHappened(view, two);
    expect(what.of).toBe('refused');
    expect(closedBy('refusal' in what ? what.refusal : what).refusal.of).toBe('window-gone');
    /* Nothing was said into the document that had already answered. */
    expect(view.posted).toHaveLength(posted);
  });

  it('WATCHED FAILING: A WINDOW CLOSED WHILE THE PAGE IS OPENING ONE LEAVES NOTHING BEHIND', async () => {
    /* A person can close the wallet between the read of `closed` and the open; the dialog then holds the new window. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    dialog.moreThanOneAsk();
    const firstWindow = dialog.wallet!;

    const one = askWallet(view, WALLET, { schema: 'the-company-key' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-key' });
    await whatHappened(view, one);

    /* The person closes it exactly as this page reaches for it. */
    view.duringTheNextOpen = () => {
      firstWindow.close!();
    };

    const two = askWallet(view, WALLET, { schema: 'where-the-money-goes' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-address' });
    expect(await whatHappened(view, two)).toEqual({ of: 'answered', answer: { schema: 'the-address' } });

    /* It is talking to the window that exists, not to the one that went. */
    expect(view.made).toHaveLength(2);
    expect(dialog.wallet).not.toBe(firstWindow);

    /* And when the journey ends, no wallet is left on the screen. */
    dialog.giveUp();
    expect(view.stillOpen()).toHaveLength(0);
  });

  it('AND A DIALOG NOBODY CLAIMED IS STILL PUT AWAY BY THE ASK THAT USED IT', async () => {
    /* An ask on its own closes its window when it settles. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);

    const one = askWallet(view, WALLET, { schema: 'an-ask' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-answer' });
    await whatHappened(view, one);

    expect(dialog.wallet!.closed).toBe(true);
    expect(view.closed).toBe(1);
  });

  it('AND THE CALLER THAT CLAIMED IT IS WHAT CLOSES IT, ON EVERY OUTCOME', async () => {
    /* A window an ask leaves open is closed by the journey that opened it, also when that journey fails. */
    const view = new ARecordingView();
    const dialog = openWalletDialog(view, WALLET);
    dialog.moreThanOneAsk();

    const one = askWallet(view, WALLET, { schema: 'an-ask' }, dialog);
    view.fromTheWallet({ schema: READY_PING });
    view.fromTheWallet({ schema: 'the-answer' });
    await whatHappened(view, one);
    expect(dialog.wallet!.closed).toBe(false);

    dialog.giveUp();
    expect(dialog.wallet!.closed).toBe(true);
    expect(view.closed).toBe(1);
    /* Twice is not two closes. */
    dialog.giveUp();
    expect(view.closed).toBe(1);
  });
});

/* ------------------------------------------------------------------------ */

describe('§3 — A JOURNEY WHOSE SERVER CALL FAILS PUTS ITS WALLET AWAY', () => {
  /** Every wallet journey opens the wallet in the press and then talks to this server. */
  const realFetch = globalThis.fetch;
  const realWindow = (globalThis as { window?: unknown }).window;

  afterEach(async () => {
    globalThis.fetch = realFetch;
    (globalThis as { window?: unknown }).window = realWindow;
    const keyring = await import('./keyring.js');
    keyring.forgetLocally();
  });

  /** A server that answers everything, except the one path it falls over on, and keeps the saved keys written to it. */
  const aServerThatFails = (failsOn: (method: string, url: string) => boolean) => {
    let saved: { keyBundle: unknown; version: number } = { keyBundle: null, version: 0 };
    const served: typeof fetch = async (url, init) => {
      const method = String(init?.method ?? 'GET');
      if (failsOn(method, String(url))) {
        return Response.json({ error: 'the server fell over' }, { status: 500 });
      }
      if (String(url) === '/api/me/keys') {
        if (method === 'PUT')
          saved = { keyBundle: JSON.parse(String(init?.body)).keyBundle, version: saved.version + 1 };
        return Response.json(saved);
      }
      return Response.json({
        nonce: 'n1',
        handle: 'h1',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        session: { expiresAt: new Date(Date.now() + 600_000).toISOString() },
        address: SIGNED_IN,
        created: true,
        user: { id: 'usr_1', email: null, name: '' },
        company: 'co_' + 'a1'.repeat(32),
        account: 'a2'.repeat(32)
      });
    };
    return served;
  };

  const signedIn = async (view: ARecordingView) => {
    (globalThis as { window?: unknown }).window = Object.assign(view, { location: { origin: US } });
    view.answers = () => ({ schema: 'a-sign-in' });
    globalThis.fetch = aServerThatFails(() => false);
    const keyring = await import('./keyring.js');
    await keyring.signInWithWallet(WALLET, undefined, view);
    view.answers = null;
    expect(view.stillOpen(), 'the sign-in left its own window open').toEqual([]);
    return keyring;
  };

  it('WATCHED FAILING: SIGNING IN, WHEN THE CHALLENGE FAILS', async () => {
    const view = new ARecordingView();
    (globalThis as { window?: unknown }).window = Object.assign(view, { location: { origin: US } });
    globalThis.fetch = aServerThatFails((_m, url) => url.endsWith('/challenge'));
    const keyring = await import('./keyring.js');
    await expect(keyring.signInWithWallet(WALLET, undefined, view)).rejects.toThrow('the server fell over');
    expect(view.made).toHaveLength(1);
    expect(view.stillOpen()).toEqual([]);
  });

  it('WATCHED FAILING: CREATING A COMPANY, WHEN THE COMPANY CANNOT BE MADE', async () => {
    const view = new ARecordingView();
    await signedIn(view);
    const creation = await import('./company-creation.js');
    view.answers = givesTheKeys;
    globalThis.fetch = aServerThatFails((method, url) => method === 'POST' && url === '/api/accounts');
    await expect(
      creation.startCompanyHeldFromTheStart(
        { name: 'Acme', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 },
        WALLET,
        view,
        US
      )
    ).rejects.toThrow('the server fell over');
    expect(view.stillOpen()).toEqual([]);
  });

  it('WATCHED FAILING: OPENING THE SAVED KEYS, WHEN THE SAVED KEYS CANNOT BE READ', async () => {
    const view = new ARecordingView();
    const keyring = await signedIn(view);
    view.answers = givesTheKeys;
    globalThis.fetch = aServerThatFails((method, url) => method === 'GET' && url === '/api/me/keys');
    /* RED WHEN: the wallet window opened for the saved keys stays on screen after the read of those keys fails. */
    await expect(keyring.openKeysWithWallet(WALLET, view, US)).rejects.toThrow();
    expect(view.made.length).toBeGreaterThan(0);
    expect(view.stillOpen()).toEqual([]);
  });

  it('AND THE PAGE STOPS SAYING IT IS WAITING, in the same failure', async () => {
    const view = new ARecordingView();
    await signedIn(view);
    const creation = await import('./company-creation.js');
    const walletAsks = await import('./wallet-asks.js');
    view.answers = givesTheKeys;
    const said: unknown[] = [];
    const stop = walletAsks.onWalletWaiting((d) => said.push(d === null ? 'done' : 'waiting'));
    globalThis.fetch = aServerThatFails((method, url) => method === 'POST' && url === '/api/accounts');
    await creation
      .startCompanyHeldFromTheStart(
        { name: 'Acme', signers: [{ name: 'Ada', role: 'admin' }], threshold: 1 },
        WALLET,
        view,
        US
      )
      .catch(() => undefined);
    stop();
    expect(said).toEqual(['waiting', 'done']);
  });
});

describe('A PERSON WHO SAYS NO IS TOLD THAT THEY SAID NO', () => {
  it('reads a decline as a decline, whatever else the answer carries', async () => {
    for (const body of [{ reason: 'declined' }, { reason: 'declined', why: 'not-enough' }]) {
      const view = new ARecordingView();
      const answer = askWallet(view, WALLET, { schema: 'an-ask' });
      view.fromTheWallet({ schema: READY_PING });
      view.fromTheWallet({ schema: 'midnight-identity/disclosure-refused/v1', ...body });
      const refusal = await answer.catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(WalletClosed);
      expect(view.closed).toBe(1);
      /* RED WHEN: a person who said no is told anything but that they said no. */
      expect(refusal).toMatchObject({
        refusal: { of: 'declined' },
        message: expect.stringMatching(/you did not approve it in your wallet/u)
      });
    }
  });
});
