import type { NotAskedWhy, ProgressStage } from 'midnight-identity/profile/channel';
import {
  ACT_CALL_SCHEMA,
  ACT_KEEP_SCHEMA,
  ACT_RELAY_SCHEMA,
  NOT_ASKING_SCHEMA,
  PROGRESS_SCHEMA,
  PROGRESS_STAGES,
  READY_PING
} from 'midnight-identity/profile/channel';
import type { DisclosureResponse } from 'midnight-identity/profile/disclosure';
import { signInAsk } from 'vaults-core/core/wallet-sign-in-ask.js';

export type { ActAsked, ActOutcome } from './wallet-act.js';

/** Opening the wallet and asking it one thing: the browser half, which judges only the origin a message came from. */
/* The ask comes from vaults-core/core/wallet-sign-in-ask.js, never from the service's verifier: that import puts the ledger's
 * WebAssembly on the page. */

/** What this product calls itself to a wallet, which shows it as untrusted text beside the origin it observed. */
export const US_TO_A_WALLET = {
  name: 'Confidential Accounts',
  rdns: 'social.lemonade.confidential-accounts'
} as const;

/** How long to wait for the wallet to say it is listening, then how long it may stay silent: every report starts that wait again,
 * and the ask's own deadline bounds the whole. */
export const READY_TIMEOUT_MS = 20_000;
export const ANSWER_TIMEOUT_MS = 5 * 60_000;

/** Why a payment the person approved did not happen, as the wallet names it. A word this page does not know reads as the last. */
export type WalletPaymentFailure = 'chain-unreadable' | 'not-enough' | 'not-as-approved' | 'did-not-finish';

export type WalletRefusal =
  | { readonly of: 'declined' }
  /** `while: 'open'` is an ask that ran out while the wallet was open; without it, one refused as expired on arrival. */
  | { readonly of: 'expired'; readonly while?: 'open' }
  /** The wallet refused what this page sent before the person could approve it, so nobody declined anything. */
  | { readonly of: 'unreadable' }
  /** The person approved and the wallet could not pay: never said as a decline. */
  | { readonly of: 'failed'; readonly why: WalletPaymentFailure }
  | { readonly of: 'no-wallet-tab' }
  /** The window opened and is not there any more, unlike one that never opened or one that is there and silent. */
  | { readonly of: 'window-gone' }
  | { readonly of: 'gave-up' }
  | { readonly of: 'silent' };

export class WalletClosed extends Error {
  readonly refusal: WalletRefusal;

  constructor(refusal: WalletRefusal, message: string) {
    super(message);
    this.name = 'WalletClosed';
    this.refusal = refusal;
  }
}

export interface AskedFor {
  readonly nonce: string;
  readonly expiresAt: number;
  /** The requester's own words about itself: untrusted by the wallet, shown as text. */
  readonly name: string;
  readonly rdns: string;
  readonly purpose: string;
}

/** What this side needs of the window it opened; `Window` satisfies it. */
export interface WalletWindow {
  postMessage(message: unknown, targetOrigin: string): void;
  focus?(): void;
  close?(): void;
  readonly closed?: boolean;
  /** The window its messages arrive from, when that is not this object: a wallet shown in a frame speaks from the frame's `contentWindow`. */
  readonly messageSource?: unknown;
}

export interface Openable {
  open(url: string, target: string, features?: string): WalletWindow | null;
  addEventListener(type: 'message', handler: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message', handler: (e: MessageEvent) => void): void;
  setTimeout(handler: () => void, ms: number): number;
  clearTimeout(id: number): void;
  /** The clock the ask's own deadline is read against; `Date.now` when absent. */
  now?(): number;
  /** Where the asking page sits on the screen, so the dialog opens in front of it. */
  readonly screenX?: number;
  readonly screenY?: number;
  readonly outerWidth?: number;
  readonly outerHeight?: number;
}

/** One window name, so a second ask reaches the window already open instead of stacking another. */
export const WALLET_DIALOG_NAME = 'midnight-wallet';

/** Tall and narrow, because everything on the wallet's screen is a column. */
export const WALLET_DIALOG_SIZE = { width: 460, height: 760 } as const;

// The wallet answers one ask per load and a browser reloads only a changed URL, so the URL carries a number that goes up.
let asks = 0;

const dialogUrl = (walletOrigin: string): string => `${walletOrigin}/?ask=${(asks += 1)}#/approve`;

/** The window features: `popup` is what makes it a window rather than a tab. */
const featuresFor = (view: Openable): string => {
  const { width, height } = WALLET_DIALOG_SIZE;
  const ownerX = typeof view.screenX === 'number' ? view.screenX : 0;
  const ownerY = typeof view.screenY === 'number' ? view.screenY : 0;
  const ownerWidth = typeof view.outerWidth === 'number' ? view.outerWidth : width;
  const ownerHeight = typeof view.outerHeight === 'number' ? view.outerHeight : height;
  // Centred across the page and a third of the way down, near the button just pressed.
  const left = Math.max(0, Math.round(ownerX + (ownerWidth - width) / 2));
  const top = Math.max(0, Math.round(ownerY + (ownerHeight - height) / 3));
  // `noopener` must never be set, in any spelling: the wallet answers through `window.opener` and nothing else.
  return `popup=1,width=${width},height=${height},left=${left},top=${top}`;
};

/** The window, opened while the click is still being handled, before anything is awaited: a browser lets a page open one at no other moment. */
export interface WalletDialog {
  /** `null` when the browser would not open it. */
  readonly wallet: WalletWindow | null;
  /** The window for one ask, with a document that has not answered yet: loaded again for every ask after the first, and `null` once the
   * window has gone, since no new one can be opened without a press. */
  take(): WalletWindow | null;
  /** Says this window is for more than one ask, so an ask that settles does not close it: the caller then closes it itself. */
  moreThanOneAsk(): void;
  /** One ask has finished with this window, which closes unless there is more to ask. */
  askEnded(): void;
  /** Closes it and refuses whatever is in flight. Safe to call twice. */
  giveUp(): void;
  /** What `askWallet` runs when the person gives up. One at a time. */
  onGiveUp(run: () => void): void;
  /** What the wallet last said it was doing, or `null` before it has said anything and after the ask ends; never a guess. */
  readonly stage?: ProgressStage | null;
  /** Called with every change of `stage`. Returns the way to stop watching. */
  onStage?(watch: (stage: ProgressStage | null) => void): () => void;
  /** `askWallet` tells the dialog what the wallet said. Nothing else calls it. */
  saw?(stage: ProgressStage | null): void;
  /** Whether the document in the window has said it is listening, heard from the moment the window opens. */
  heardReady?(): boolean;
  /** Hands every message from this window at the wallet's origin to the one ask listening. Returns the way to stop hearing. */
  listen?(hears: (event: MessageEvent) => void): () => void;
  /** Tells a document that is listening and was asked nothing why this page will not ask it. Returns whether it was told; a later ask
   * then gets a fresh document. */
  notAsking?(why: NotAskedWhy): boolean;
}

export function openWalletDialog(view: Openable, walletOrigin: string): WalletDialog {
  // A reload can hand back a different window when the first has gone, so the handle is replaced with it.
  let wallet = view.open(dialogUrl(walletOrigin), WALLET_DIALOG_NAME, featuresFor(view));
  // A window that was already open sits behind this page until it is brought forward.
  wallet?.focus?.();

  let over = false;
  let onCancel: (() => void) | null = null;
  // The document just opened can take the first ask as it stands.
  let unasked = true;
  let more = false;
  let shut = false;
  let stage: ProgressStage | null = null;
  const stageWatchers = new Set<(stage: ProgressStage | null) => void>();
  // Heard from the moment the window opens: the wallet says it once and does not wait for this page.
  let ready = false;
  let hears: ((event: MessageEvent) => void) | null = null;
  const fromTheWindow = (event: MessageEvent): void => {
    if (!wallet || event.origin !== walletOrigin) return;
    if (event.source !== (wallet.messageSource ?? wallet)) return;
    if (event.data?.schema === READY_PING) ready = true;
    hears?.(event);
  };
  if (wallet) view.addEventListener('message', fromTheWindow);
  // Two paths reach this, an ask settling and the person giving up, and it closes once.
  const closeNow = (): void => {
    if (shut) return;
    shut = true;
    hears = null;
    view.removeEventListener('message', fromTheWindow);
    wallet?.close?.();
  };
  return {
    get wallet(): WalletWindow | null {
      return wallet ?? null;
    },
    get stage(): ProgressStage | null {
      return stage;
    },
    onStage(watch: (stage: ProgressStage | null) => void): () => void {
      stageWatchers.add(watch);
      return () => {
        stageWatchers.delete(watch);
      };
    },
    saw(next: ProgressStage | null): void {
      if (next === stage) return;
      stage = next;
      for (const watch of stageWatchers) watch(stage);
    },
    take(): WalletWindow | null {
      if (!wallet) return null;
      if (wallet.closed === true) return null;
      if (!unasked) {
        // What comes back is taken: `null` is a browser refusing, and another window is one made because the person closed the first.
        ready = false;
        const reached = view.open(dialogUrl(walletOrigin), WALLET_DIALOG_NAME, featuresFor(view));
        if (!reached) return null;
        wallet = reached;
        wallet.focus?.();
        // A fresh document says it is listening once it has loaded; the window's listener starts again for it.
        view.removeEventListener('message', fromTheWindow);
        view.addEventListener('message', fromTheWindow);
      }
      unasked = false;
      return wallet;
    },
    heardReady(): boolean {
      return ready;
    },
    listen(next: (event: MessageEvent) => void): () => void {
      hears = next;
      return () => {
        if (hears === next) hears = null;
      };
    },
    notAsking(why: NotAskedWhy): boolean {
      if (!wallet || shut || !ready || !unasked || wallet.closed === true) return false;
      unasked = false;
      // Telling the window is a courtesy: one that cannot take it is closed all the same.
      try {
        wallet.postMessage({ schema: NOT_ASKING_SCHEMA, why }, walletOrigin);
      } catch {
        return false;
      }
      return true;
    },
    moreThanOneAsk(): void {
      more = true;
    },
    askEnded(): void {
      if (!more) closeNow();
    },
    giveUp(): void {
      if (over) return;
      over = true;
      // Refused first, while the window is still there, then closed.
      onCancel?.();
      closeNow();
    },
    onGiveUp(run: () => void): void {
      onCancel = run;
      if (over) run();
    }
  };
}

// It blames no browser setting: a window fails to open when the page let the press pass before it opened one.
const NO_WINDOW_SAYS =
  'your wallet window did not open, so nothing has been signed and nothing has been sent. ' +
  'Press the button again. A window can only be opened at the moment a button is ' +
  'pressed, so this is something this page has to get right rather than a setting for ' +
  'you to change.';

const WINDOW_GONE_SAYS =
  'your wallet window could not be reached, so nothing has been signed and nothing has been ' +
  'sent. Press the button again — a press is what lets this page open a fresh one.';

/** What is said when the person approved and the wallet could not pay: that nothing was paid or sent, and what to do next. */
export const PAYMENT_FAILED_SAYS: Readonly<Record<WalletPaymentFailure, string>> = Object.freeze({
  'chain-unreadable':
    'your wallet could not read the network to find your money, so it paid nothing and ' +
    'nothing has been sent. Check your connection and try again; if your connection is working, the network ' +
    'may be unavailable, so try again later.',
  'not-enough':
    'your wallet does not have enough available to pay for this, so it paid nothing and nothing ' +
    'has been sent. Add to your wallet or choose a smaller amount, and try again.',
  'not-as-approved':
    'your wallet stopped before paying, because what it was about to pay did not match what ' +
    'you approved, so it paid nothing and nothing has been sent. Try again. If it happens again, stop and ' +
    'report it before paying from here.',
  'did-not-finish':
    'your wallet could not finish the payment you approved, so it paid nothing and nothing ' +
    'has been sent. Try again.'
});

const isFailure = (why: unknown): why is WalletPaymentFailure =>
  typeof why === 'string' && Object.prototype.hasOwnProperty.call(PAYMENT_FAILED_SAYS, why);

const failureNamed = (why: unknown): WalletPaymentFailure => (isFailure(why) ? why : 'did-not-finish');

const GAVE_UP_SAYS =
  'you stopped waiting for your wallet. Nothing was signed, nothing was released, and ' + 'nothing has changed here.';

/** The wallet would not take what this page sent. */
export const UNREADABLE_SAYS =
  'your wallet would not take this request: it could not read it, or it would not pay for what it read. ' +
  'Nothing was signed and nothing has been sent. Reload this page and try again.';

// Silence, with nothing heard since the ask was sent.
const NOTHING_CAME_BACK_SAYS = 'your wallet was opened but nothing came back. Nothing has been signed.';

/** Silence after the wallet had said what it was doing: which stage it went quiet in. */
export const WENT_QUIET_SAYS: Readonly<Record<ProgressStage, string>> = Object.freeze({
  reading:
    'your wallet stopped answering while it was reading the network to find your money, so this page ' +
    'stopped waiting. It handed this page nothing, so nothing has been sent. Try again.',
  proving:
    'your wallet stopped answering while it was preparing the transaction, so this page stopped ' +
    'waiting. It handed this page nothing, so nothing has been sent. Try again.'
});

/** The ask's own deadline passed before the wallet had said anything. */
export const RAN_OUT_SAYS =
  'this request ran out of time before your wallet answered, so this page stopped waiting. Your wallet handed ' +
  'this page nothing, so nothing has been sent. Try again.';

/** The ask's own deadline passed while the wallet had said it was at work. */
export const OUT_OF_TIME_SAYS =
  'your wallet was still working when this request ran out of time, so this page stopped waiting. It handed ' +
  'this page nothing, so nothing has been sent. Try again.';

/** The deadline this page wrote into what it sent, when it wrote one. */
const deadlineOf = (message: unknown): number | null => {
  const at = typeof message === 'object' && message !== null && 'expiresAt' in message ? message.expiresAt : undefined;
  return typeof at === 'number' && Number.isFinite(at) ? at : null;
};

/** Opens the wallet, asks for a sign-in once and takes one answer. The ask is posted to the wallet's origin, never to `'*'`. */
export function askWalletToSignIn(
  view: Openable,
  walletOrigin: string,
  ask: AskedFor,
  dialog?: WalletDialog
): Promise<DisclosureResponse> {
  return askWallet<DisclosureResponse>(
    view,
    walletOrigin,
    signInAsk({
      name: ask.name,
      rdns: ask.rdns,
      purpose: ask.purpose,
      nonce: ask.nonce,
      expiresAt: ask.expiresAt
    }),
    dialog
  );
}

/** Sends one ask of any kind and takes one answer, unjudged: whoever asked checks it. `dialog` is the window the click opened, and
 * `hears` is handed every progress report, transaction and call the wallet passes over while the ask is open. */
export function askWallet<Answer = unknown>(
  view: Openable,
  walletOrigin: string,
  message: unknown,
  dialog: WalletDialog = openWalletDialog(view, walletOrigin),
  hears?: (body: Readonly<Record<string, unknown>>) => void
): Promise<Answer> {
  return new Promise<Answer>((resolve, reject) => {
    const opened = dialog.take();
    if (!opened) {
      // A window that never opened and one that has gone are told apart, since what the person does next differs.
      reject(
        dialog.wallet
          ? new WalletClosed({ of: 'window-gone' }, WINDOW_GONE_SAYS)
          : new WalletClosed({ of: 'no-wallet-tab' }, NO_WINDOW_SAYS)
      );
      return;
    }
    // Typed here: a narrowing does not reach inside the hoisted functions below.
    const wallet: WalletWindow = opened;

    let done = false;
    // Set once the ask is listening; until then there is nothing to stop hearing.
    let unhear = (): void => undefined;
    let timer = view.setTimeout(
      () =>
        stop(
          new WalletClosed(
            { of: 'silent' },
            'your wallet did not answer. It may not have finished loading, or the window may have ' +
              'been closed before it could.'
          )
        ),
      READY_TIMEOUT_MS
    );
    // Set when the ask is first posted, and never moved.
    const deadline = deadlineOf(message);
    const now = (): number => (typeof view.now === 'function' ? view.now() : Date.now());
    let lastStage: ProgressStage | null = null;
    // A wallet can only be at work on an ask it has been sent.
    let asked = false;

    // One clock, restarted by what the wallet says; whether the silence or the deadline set it decides what the person is told.
    const waitForTheWallet = (): void => {
      view.clearTimeout(timer);
      const left = deadline === null ? Number.POSITIVE_INFINITY : deadline - now();
      const byDeadline = left <= ANSWER_TIMEOUT_MS;
      const ms = byDeadline ? Math.max(0, left) : ANSWER_TIMEOUT_MS;
      timer = view.setTimeout(
        () =>
          stop(
            byDeadline
              ? new WalletClosed({ of: 'expired', while: 'open' }, lastStage === null ? RAN_OUT_SAYS : OUT_OF_TIME_SAYS)
              : new WalletClosed(
                  { of: 'silent' },
                  lastStage === null ? NOTHING_CAME_BACK_SAYS : WENT_QUIET_SAYS[lastStage]
                )
          ),
        ms
      );
    };

    function stop(err?: Error): void {
      if (done) return;
      done = true;
      view.clearTimeout(timer);
      unhear();
      dialog.saw?.(null);
      dialog.askEnded();
      if (err) reject(err);
    }

    dialog.onGiveUp(() => stop(new WalletClosed({ of: 'gave-up' }, GAVE_UP_SAYS)));

    function onMessage(event: MessageEvent): void {
      if (done) return;
      // The browser's value, never the message's: another page or a frame can post here too.
      if (event.origin !== walletOrigin) return;
      if (event.source !== (wallet.messageSource ?? wallet)) return;
      const body: Readonly<Record<string, unknown>> | null = event.data ?? null;
      if (body === null || typeof body !== 'object') return;

      if (body.schema === READY_PING) {
        asked = true;
        waitForTheWallet();
        wallet.postMessage(message, walletOrigin);
        return;
      }

      // Matched on its schema alone, before anything could take it as an answer, so a stage not known here is still work.
      if (body.schema === PROGRESS_SCHEMA) {
        if (!asked) return;
        const known = PROGRESS_STAGES.find((stage) => stage === body.stage) ?? null;
        if (known !== null) lastStage = known;
        waitForTheWallet();
        dialog.saw?.(lastStage);
        hears?.(body);
        return;
      }

      // Work handed over by an action is the wallet at work too, never the answer.
      if (body.schema === ACT_RELAY_SCHEMA || body.schema === ACT_KEEP_SCHEMA || body.schema === ACT_CALL_SCHEMA) {
        if (!asked) return;
        waitForTheWallet();
        hears?.(body);
        return;
      }

      if (body.schema === 'midnight-identity/disclosure-refused/v1' && body.reason === 'failed') {
        const why = failureNamed(body.why);
        stop(new WalletClosed({ of: 'failed', why }, PAYMENT_FAILED_SAYS[why]));
        return;
      }

      if (body.schema === 'midnight-identity/disclosure-refused/v1' && body.reason === 'unreadable') {
        stop(new WalletClosed({ of: 'unreadable' }, UNREADABLE_SAYS));
        return;
      }

      if (body.schema === 'midnight-identity/disclosure-refused/v1') {
        const reason = body.reason === 'expired' ? 'expired' : 'declined';
        stop(
          new WalletClosed(
            { of: reason },
            reason === 'expired'
              ? 'the request had expired by the time it reached your wallet. Try again.'
              : 'you did not approve it in your wallet, so nothing was signed, nothing was ' +
                  'released, and nothing has changed here.'
          )
        );
        return;
      }

      // Handed on without being judged: the check that decides is where the answer is used.
      const answer: Answer = event.data;
      stop();
      resolve(answer);
    }

    if (done) return;
    if (dialog.listen !== undefined) {
      unhear = dialog.listen(onMessage);
    } else {
      view.addEventListener('message', onMessage);
      unhear = () => {
        view.removeEventListener('message', onMessage);
      };
    }
    // Said before this ask began, and it will not say so again, so the ask is sent now.
    if (dialog.heardReady?.() === true) {
      asked = true;
      waitForTheWallet();
      wallet.postMessage(message, walletOrigin);
    }
  });
}
