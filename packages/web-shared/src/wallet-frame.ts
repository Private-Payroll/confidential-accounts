/** The wallet shown inside this page: one frame that a wallet ask opens, fills and puts away as if it were a window. */
import type { Openable, WalletWindow } from './wallet-sign-in.js';

/* The wallet and this application are two origins under one site, so the frame shares the wallet's own storage. Who may
 * talk to whom is not checked here: the wallet answers only the one origin it was built for, and holds each press itself. */

/** What the page lets the frame do, each for the frame's own origin and nowhere else: use a passkey, and copy what the
 * person presses Copy beside. A browser refuses both inside a frame unless the page names them. */
export const WALLET_FRAME_ALLOW = 'publickey-credentials-get; publickey-credentials-create; clipboard-write';

/** What this file needs of the `<iframe>` element, and nothing more. */
export interface FrameElement {
  src: string;
  readonly contentWindow: { postMessage(message: unknown, targetOrigin: string): void } | null;
  focus?(): void;
}

/** What the wallet's window is to the page: put away, open with an ask under way, or over and left for the person to read. */
export type WalletFrameState = 'away' | 'asking' | 'over';

let frame: FrameElement | null = null;
let state: WalletFrameState = 'away';
/* What the ask on screen does when its window is put away under it. */
let onPutAway: (() => void) | null = null;
/* Every `open` is a new generation. A handle from an earlier one is closed. */
let generation = 0;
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

/** The window is gone: an ask still under way in it is given up, so it never speaks to the next one's window. */
const nowAway = (): void => {
  const tell = onPutAway;
  onPutAway = null;
  generation += 1;
  nowIs('away');
  tell?.();
};

/** The frame hands itself here once and is never moved, since moving a frame reloads it; unmounted, it takes the wallet with it. */
export function mountWalletFrame(element: FrameElement | null): void {
  frame = element;
  if (element === null && state !== 'away') nowAway();
}

/** Put the wallet away: empty the frame and hide it. Safe to call when nothing is shown. */
export function closeWalletFrame(): void {
  if (frame !== null) frame.src = 'about:blank';
  nowAway();
}

/**
 * The window a wallet ask opens, when the wallet lives in this page; `view` gives the listeners and the timers. `open`
 * gives null when no frame is mounted, which the ask says as a wallet that did not open.
 */
export function walletInThisPage(
  view: Pick<Openable, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>
): Openable {
  return {
    addEventListener: (type, handler) => view.addEventListener(type, handler),
    removeEventListener: (type, handler) => view.removeEventListener(type, handler),
    setTimeout: (handler, ms) => view.setTimeout(handler, ms),
    clearTimeout: (id) => view.clearTimeout(id),
    open(url: string): WalletWindow | null {
      const element = frame;
      if (element === null || element.contentWindow === null) return null;
      generation += 1;
      onPutAway = null;
      const mine = generation;
      element.src = url;
      nowIs('asking');
      const target = element.contentWindow;
      return {
        postMessage: (message, targetOrigin) => target.postMessage(message, targetOrigin),
        messageSource: target,
        focus: () => element.focus?.(),
        /* Only the handle for what is on screen may put it away or say it is over: an older ask ending late must not
         * touch the newer one a person is reading. */
        close: () => {
          if (mine === generation) closeWalletFrame();
        },
        whenPutAway: (run) => {
          if (mine === generation) onPutAway = run;
        },
        leftToRead: () => {
          if (mine === generation && state === 'asking') nowIs('over');
        },
        get closed(): boolean {
          return mine !== generation || state === 'away' || frame !== element;
        }
      };
    }
  };
}

/* ------------------------------------------------------------------ an ask with nothing to show */

/** What this file needs of the page's document to make a frame nobody sees. */
interface QuietDocument {
  createElement(tag: 'iframe'): HTMLIFrameElement;
  readonly body: Pick<HTMLElement, 'appendChild' | 'removeChild' | 'contains'>;
}

/**
 * The wallet asked for facts that are public on the chain, which it answers with no press and still locked: in a hidden
 * frame made for the one ask and taken away with it, so the wallet the person sees is never touched by it.
 */
export function walletQuietlyInThisPage(
  view: Pick<Openable, 'addEventListener' | 'removeEventListener' | 'setTimeout' | 'clearTimeout'>,
  doc: QuietDocument = document
): Openable {
  return {
    addEventListener: (type, handler) => view.addEventListener(type, handler),
    removeEventListener: (type, handler) => view.removeEventListener(type, handler),
    setTimeout: (handler, ms) => view.setTimeout(handler, ms),
    clearTimeout: (id) => view.clearTimeout(id),
    open(url: string): WalletWindow | null {
      const element = doc.createElement('iframe');
      element.hidden = true;
      element.setAttribute('aria-hidden', 'true');
      element.setAttribute('tabindex', '-1');
      element.style.display = 'none';
      element.src = url;
      doc.body.appendChild(element);
      const target = element.contentWindow;
      if (target === null) {
        doc.body.removeChild(element);
        return null;
      }
      let gone = false;
      return {
        postMessage: (message, targetOrigin) => target.postMessage(message, targetOrigin),
        messageSource: target,
        close: () => {
          if (gone) return;
          gone = true;
          if (doc.body.contains(element)) doc.body.removeChild(element);
        },
        get closed(): boolean {
          return gone;
        }
      };
    }
  };
}
