/** The wallet shown inside this page: one page of it waits, loaded and hidden, for the next ask, and is thrown away after it. */
import { READY_PING } from 'midnight-identity/profile/channel';

import type { GivenUpBy, Openable, WalletWindow } from './wallet-sign-in.js';

/* The wallet and this application are two origins under one site, so the frame shares the wallet's own storage. Who may
 * talk to whom is not checked here: the wallet answers only the one origin it was built for, and holds each press itself. */

/** What the page lets the frame do, each for the frame's own origin and nowhere else: use a passkey, and copy what the
 * person presses Copy beside. A browser refuses both inside a frame unless the page names them. */
const WALLET_FRAME_ALLOW = 'publickey-credentials-get; publickey-credentials-create; clipboard-write';

/** What this file needs of the `<iframe>` element, and nothing more. */
interface FrameElement {
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  focus?(): void;
  remove(): void;
}

/** Puts a new frame, already pointed at the address, where the wallet is shown. It is never moved, since moving a frame reloads it. */
type MakeFrame = (url: string) => FrameElement;

/** Makes the wallet's frames in one place of the page, which they fill, each under the title the place carries. */
export const framesIn =
  (place: HTMLElement): MakeFrame =>
  (url) => {
    const made = document.createElement('iframe');
    made.title = place.dataset['frameTitle'] ?? '';
    made.setAttribute('allow', WALLET_FRAME_ALLOW);
    made.style.cssText = 'width:100%;height:100%';
    /* Set before it is in the page: a frame put in empty loads twice. */
    made.src = url;
    place.append(made);
    return made;
  };

type View = Pick<Openable, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>;

/** A window's listeners and timers, each still called on that window, which a browser asks for. */
export const passedOn = (view: View): View => ({
  addEventListener: (type, handler) => view.addEventListener(type, handler),
  removeEventListener: (type, handler) => view.removeEventListener(type, handler),
  setTimeout: (handler, ms) => view.setTimeout(handler, ms),
  clearTimeout: (id) => view.clearTimeout(id)
});

/** What the wallet's window is to the page: put away, open with an ask under way, or over and left for the person to read. */
export type WalletFrameState = 'away' | 'asking' | 'over';

/** One load of the wallet, in a frame of its own. What the wallet's code keeps in memory goes with it, so nothing here clears it. */
interface WalletPage {
  readonly element: FrameElement;
  readonly origin: string;
  readonly since: number;
  ready: boolean;
  readonly unhear: () => void;
}

/** How long a page may take to say it is listening before it counts as one that failed, and is loaded again at the ask. */
const LISTENS_WITHIN_MS = 5_000;

let make: MakeFrame | null = null;
let page: WalletPage | null = null;
let state: WalletFrameState = 'away';
/* Where the ask on screen has got to; null once it has ended, or before it is sent. */
let ask: 'asked' | 'at-work' | null = null;
/* What the ask on screen does when its window is put away under it. */
let onPutAway: ((by: GivenUpBy) => void) | null = null;
/* Where a page is kept waiting between asks, or null while nobody is signed in. */
let kept: { readonly origin: string; readonly view: View; readonly whenIdle: (run: () => void) => void } | null = null;
const watching = new Set<(state: WalletFrameState) => void>();

const nowIs = (next: WalletFrameState): void => {
  if (state === next) return;
  state = next;
  for (const watch of watching) watch(next);
};

export const walletFrameState = (): WalletFrameState => state;

/** Returns the way to stop watching. Call it from an effect's cleanup. */
export function onWalletFrame(watch: (state: WalletFrameState) => void): () => void {
  watching.add(watch);
  return () => {
    watching.delete(watch);
  };
}

const throwAway = (): void => {
  page?.unhear();
  page?.element.remove();
  page = null;
};

function load(url: string, view: View): WalletPage | null {
  throwAway();
  const element = make?.(url);
  const from = element?.contentWindow;
  if (element === undefined || from == null) return null;
  const { origin } = new URL(url);
  const unhear = (): void => view.removeEventListener('message', hears);
  const mine: WalletPage = { element, origin, since: Date.now(), ready: false, unhear };
  function hears(event: MessageEvent): void {
    if (event.source === from && event.origin === origin && event.data?.schema === READY_PING) mine.ready = true;
  }
  view.addEventListener('message', hears);
  page = mine;
  return mine;
}

/** Whether the waiting page can take an ask for `origin`: it listens, or may still be starting. Whether it is still the wallet
 * being served is for the wallet's own page to say, which looks when the ask comes. */
const canTake = ({ origin, since, ready }: WalletPage, asked: string): boolean => {
  const age = Date.now() - since;
  return origin === asked && (ready || (age >= 0 && age < LISTENS_WITHIN_MS));
};

const loadTheNext = (): void => {
  kept?.whenIdle(() => {
    if (kept !== null && page === null) load(`${kept.origin}/#/approve`, kept.view);
  });
};

/** The window is gone, and the wallet with it: an ask still under way in it is given up. */
const nowAway = (): void => {
  const tell = onPutAway;
  onPutAway = null;
  ask = null;
  throwAway();
  nowIs('away');
  tell?.('person');
  loadTheNext();
};

/** The place for the frame hands itself here once; unmounted, it takes the wallet with it. */
export function mountWalletFrame(place: MakeFrame | null): void {
  make = place;
  if (place !== null) loadTheNext();
  else nowAway();
}

/** Put the wallet away: its page is thrown away. Safe to call when nothing is shown, and a waiting page then stays. */
export function closeWalletFrame(): void {
  if (state !== 'away') nowAway();
}

const onceIdle = (run: () => void): void => {
  if ('requestIdleCallback' in window) window.requestIdleCallback(run);
  else setTimeout(run, 1000);
};

/** Keeps a page of the wallet at `origin` loaded and hidden between asks. `whenIdle` says when a load holds nobody up. */
export function keepAWalletWaiting(origin: string, view: View, whenIdle = onceIdle): void {
  if (kept?.origin === origin) return;
  kept = { origin, view, whenIdle };
  loadTheNext();
}

/** Keeps none any more, since nobody is signed in; a window the person is reading stays until they close it. */
export function keepNoWalletWaiting(): void {
  kept = null;
  if (state === 'away') throwAway();
}

/** The window of the ask that took `mine`. It acts only while that page is the one shown: an ask before it, ending late,
 * must not touch the one a person is reading. */
function windowOn(mine: WalletPage, target: NonNullable<FrameElement['contentWindow']>): WalletWindow {
  return {
    postMessage: (message, targetOrigin) => target.postMessage(message, targetOrigin),
    messageSource: target,
    saidReady: mine.ready,
    focus: () => mine.element.focus?.(),
    close: () => {
      if (mine === page) closeWalletFrame();
    },
    whenPutAway: (run) => {
      if (mine === page) onPutAway = run;
    },
    askIs: (now) => {
      if (mine === page) ask = now;
    },
    leftToRead: () => {
      if (mine === page && state === 'asking') nowIs('over');
    },
    get closed(): boolean {
      return mine !== page;
    }
  };
}

/**
 * The window a wallet ask opens, when the wallet lives in this page; `view` gives the listeners and the timers. `open`
 * gives null when no frame is mounted, and while the wallet is at work on an ask it said yes to, which `busy` tells apart.
 */
export function walletInThisPage(view: View): Openable {
  return {
    ...passedOn(view),
    busy: () => ask === 'at-work',
    open(url: string): WalletWindow | null {
      if (ask === 'at-work') return null;
      const waits = state === 'away' && page !== null && canTake(page, new URL(url).origin);
      /*
       * An ask the person has not yet said yes to gives up its place, sent or not, and is told so once the next ask has
       * the window.
       */
      const before = state === 'asking' ? onPutAway : null;
      const mine = waits ? page : load(url, view);
      const target = mine?.element.contentWindow ?? null;
      onPutAway = null;
      ask = null;
      nowIs(target === null ? 'away' : 'asking');
      before?.('another-ask');
      return mine === null || target === null ? null : windowOn(mine, target);
    }
  };
}
