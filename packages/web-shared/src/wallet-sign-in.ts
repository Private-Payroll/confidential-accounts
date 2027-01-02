/** Opening the wallet and asking it one thing, from the page's side. */
import type { NotAskedWhy, ProgressStage } from 'midnight-identity/profile/channel';
import {
  ACT_CALL_SCHEMA,
  ACT_ENDED_SCHEMA,
  ACT_KEEP_SCHEMA,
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

/** How long to wait for the wallet to say it is listening, then how long it may stay silent: every report starts that wait again,
 * and the ask's own deadline bounds the whole. */
const READY_TIMEOUT_MS = 20_000;
export const ANSWER_TIMEOUT_MS = 5 * 60_000;

export type WalletRefusal =
  | { readonly of: 'declined' }
  /** `while: 'open'` is an ask that ran out while the wallet was open; without it, one refused as expired on arrival. */
  | { readonly of: 'expired'; readonly while?: 'open' }
  /** The wallet refused what this page sent before the person could approve it, so nobody declined anything. */
  | { readonly of: 'unreadable' }
  /** The wallet does not do this for this page, so nobody was asked and asking again changes nothing. */
  | { readonly of: 'not-allowed' }
  | { readonly of: 'no-wallet-tab' }
  /** The wallet is at work on an ask already said yes to, so this one was not put to it. */
  | { readonly of: 'busy' }
  /** The window opened and is not there any more, unlike one that never opened or one that is there and silent. */
  | { readonly of: 'window-gone' }
  | { readonly of: 'gave-up' }
  /** An answer came that this page cannot read, so what became of the ask is not known. */
  | { readonly of: 'answer-not-read' }
  /** Another ask took its window before the person said yes to it. */
  | { readonly of: 'replaced' }
  | { readonly of: 'silent' };

export class WalletClosed extends Error {
  readonly refusal: WalletRefusal;

  constructor(refusal: WalletRefusal, message: string) {
    super(message);
    this.name = 'WalletClosed';
    this.refusal = refusal;
  }
}

interface AskedFor {
  readonly nonce: string;
  readonly expiresAt: number;
  /** The requester's own words about itself: untrusted by the wallet, shown as text. */
  readonly name: string;
  readonly rdns: string;
  readonly purpose: string;
}

/** What ended an ask before its answer: the person, or another ask that took its window. */
export type GivenUpBy = 'person' | 'another-ask';

/** What this side needs of the window it opened; `Window` satisfies it. */
export interface WalletWindow {
  postMessage(message: unknown, targetOrigin: string): void;
  focus?(): void;
  close?(): void;
  readonly closed?: boolean;
  /** The window its messages arrive from, when that is not this object: a wallet shown in a frame speaks from the frame's `contentWindow`. */
  readonly messageSource?: unknown;
  /** Its ask is over and it is left as it is, for the person to read and then close. */
  leftToRead?(): void;
  /** Runs `run` once if the window is put away under the ask in it, as when the person closes it. */
  whenPutAway?(run: (by: GivenUpBy) => void): void;
  /** Whether its page had said it is listening before the window was handed over: it says so once. */
  readonly saidReady?: boolean;
  /** Told how far the ask in it is: sent, said yes to and at work, or `null` once it has ended. */
  askIs?(now: 'asked' | 'at-work' | null): void;
}

export interface Openable {
  open(url: string, target: string): WalletWindow | null;
  addEventListener(type: 'message', handler: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message', handler: (e: MessageEvent) => void): void;
  setTimeout(handler: () => void, ms: number): number;
  clearTimeout(id: number): void;
  /** Whether `open` gives nothing because the wallet is at work on an ask it said yes to. */
  busy?(): boolean;
  /** The clock the ask's own deadline is read against; `Date.now` when absent. */
  now?(): number;
}

/** One window name, so a second ask reaches the window already open instead of stacking another. */
export const WALLET_DIALOG_NAME = 'midnight-wallet';

// The wallet answers one ask per load and a browser reloads only a changed URL, so the URL carries a number that goes up.
let asks = 0;

const dialogUrl = (walletOrigin: string): string => `${walletOrigin}/?ask=${(asks += 1)}#/approve`;

/** The window, opened while the click is still being handled, before anything is awaited: a browser lets a page open one at no other moment. */
export interface WalletDialog {
  /** `null` when the browser would not open it. */
  readonly wallet: WalletWindow | null;
  /** True when the last window asked for was refused because the wallet is at work on another ask. */
  readonly busy?: boolean;
  /** True once another ask has taken this window's place. */
  readonly replaced?: boolean;
  /** The window for its one ask, or `null` when it has gone or was asked already: no new one opens without a press. */
  take(): WalletWindow | null;
  /** The ask has finished with this window, which closes unless the wallet said it `stays` for the person to read: then
   * this page stops listening to it and leaves it to them. */
  askEnded(stays?: boolean): void;
  /** Closes it and refuses whatever is in flight. Safe to call twice. */
  giveUp(by?: GivenUpBy): void;
  /** What `askWallet` runs when the person gives up, or another ask takes the window. One at a time. */
  onGiveUp(run: (by: GivenUpBy) => void): void;
  /** Whether the document in the window has said it is listening, heard from the moment the window opens. */
  heardReady?(): boolean;
  /** Hands every message from this window at the wallet's origin to the one ask listening. Returns the way to stop hearing. */
  listen?(hears: (event: MessageEvent) => void): () => void;
  /** Tells a document that is listening and was asked nothing why this page will not ask it. Returns whether it was told. */
  notAsking?(why: NotAskedWhy): boolean;
}

export function openWalletDialog(view: Openable, walletOrigin: string): WalletDialog {
  const busy = view.busy?.() === true;
  const wallet = view.open(dialogUrl(walletOrigin), WALLET_DIALOG_NAME);
  // A window that was already open sits behind this page until it is brought forward.
  wallet?.focus?.();

  let over: GivenUpBy | null = null;
  let onCancel: ((by: GivenUpBy) => void) | null = null;
  let unasked = true;
  let shut = false;
  // Heard from the moment the window opens: the wallet says it once and does not wait for this page.
  let ready = wallet?.saidReady === true;
  let hears: ((event: MessageEvent) => void) | null = null;
  const fromTheWindow = (event: MessageEvent): void => {
    if (!wallet || event.origin !== walletOrigin) return;
    if (event.source !== (wallet.messageSource ?? wallet)) return;
    if (event.data?.schema === READY_PING) ready = true;
    hears?.(event);
  };
  if (wallet) view.addEventListener('message', fromTheWindow);
  // Two paths reach this, an ask settling and the person giving up, and it closes once.
  const finished = (then: 'close' | 'leftToRead'): void => {
    if (shut) return;
    shut = true;
    hears = null;
    view.removeEventListener('message', fromTheWindow);
    wallet?.[then]?.();
  };
  const giveUp = (by: GivenUpBy = 'person'): void => {
    if (over !== null) return;
    over = by;
    // Refused first, while the window is still there, then closed.
    onCancel?.(by);
    finished('close');
  };
  const canAsk = (): boolean => wallet !== null && unasked && wallet.closed !== true;
  wallet?.whenPutAway?.(giveUp);
  return {
    wallet,
    busy,
    get replaced(): boolean {
      return over === 'another-ask';
    },
    take(): WalletWindow | null {
      if (!canAsk()) return null;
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
      if (!ready || !canAsk()) return false;
      unasked = false;
      // Telling the window is a courtesy: one that cannot take it is closed all the same.
      try {
        wallet?.postMessage({ schema: NOT_ASKING_SCHEMA, why }, walletOrigin);
      } catch {
        return false;
      }
      return true;
    },
    askEnded(stays = false): void {
      finished(stays ? 'leftToRead' : 'close');
    },
    giveUp,
    onGiveUp(run: (by: GivenUpBy) => void): void {
      onCancel = run;
      if (over !== null) run(over);
    }
  };
}

// It blames no browser setting: the wallet fails to open only where the page has no place to show it.
const NO_WINDOW_SAYS =
  'your wallet window did not open, so nothing has been signed and nothing has been sent. Press the button again.';

const WINDOW_GONE_SAYS =
  'your wallet window could not be reached, so nothing has been signed and nothing has been ' +
  'sent. Press the button again.';

/** The wallet is at work on an earlier yes, which another ask would have cut off. */
const BUSY_SAYS =
  'your wallet is still working on what you approved before this. Wait until that has ended, then try again.';

const GAVE_UP_SAYS =
  'you stopped waiting for your wallet. Nothing was signed or released, and nothing has changed here.';

const replaced = (): WalletClosed =>
  new WalletClosed(
    { of: 'replaced' },
    "another request took this one's place, so nothing was signed or sent for this one."
  );

/** The wallet would not take what this page sent. */
export const UNREADABLE_SAYS =
  'your wallet would not take this request: it could not read it. ' +
  'Nothing was signed and nothing has been sent. Reload this page and try again.';

/** What the page says of an ask the wallet ended with a refusal. */
const REFUSED_SAYS = {
  unreadable: UNREADABLE_SAYS,
  'not-allowed': 'your wallet does not do this for this page. Nothing was signed and nothing has been sent.',
  expired: 'the request had expired by the time it reached your wallet. Try again.',
  declined: 'you did not approve it in your wallet, so nothing was signed or released, and nothing has changed here.'
} as const;

// Silence, with nothing heard since the ask was sent.
const NOTHING_CAME_BACK_SAYS = 'your wallet was opened but nothing came back. Nothing has been signed.';

/** What every end of waiting says after its reason: the wallet handed nothing over, so nothing was sent. */
const stoppedWaiting = (why: string): string =>
  `${why}, so this page stopped waiting. It handed this page nothing, so nothing has been sent. Try again.`;

/** Silence after the wallet had said what it was doing: which stage it went quiet in. */
export const WENT_QUIET_SAYS: Readonly<Record<ProgressStage, string>> = Object.freeze({
  reading: stoppedWaiting('your wallet stopped answering while it was reading the network to find your money'),
  proving: stoppedWaiting('your wallet stopped answering while it was preparing the transaction')
});

/** The ask's own deadline passed before the wallet had said anything. */
export const RAN_OUT_SAYS = stoppedWaiting('this request ran out of time before your wallet answered');

/** The ask's own deadline passed while the wallet had said it was at work. */
export const OUT_OF_TIME_SAYS = stoppedWaiting('your wallet was still working when this request ran out of time');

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
 * `hears` is handed every progress report, set of saved keys and call the wallet passes over while the ask is open. */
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
        dialog.busy === true
          ? new WalletClosed({ of: 'busy' }, BUSY_SAYS)
          : dialog.replaced === true
            ? replaced()
            : dialog.wallet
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
      () => stop(new WalletClosed({ of: 'silent' }, 'your wallet did not answer. It may not have finished loading.')),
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

    const sendTheAsk = (): void => {
      if (!asked) wallet.askIs?.('asked');
      asked = true;
      waitForTheWallet();
      wallet.postMessage(message, walletOrigin);
    };

    function stop(err?: Error, stays = false): void {
      if (done) return;
      done = true;
      view.clearTimeout(timer);
      unhear();
      wallet.askIs?.(null);
      dialog.askEnded(stays);
      if (err) reject(err);
    }

    dialog.onGiveUp((by) => stop(by === 'person' ? new WalletClosed({ of: 'gave-up' }, GAVE_UP_SAYS) : replaced()));

    // The wallet speaks of its work only after the person's yes, and from then on no other ask may take its place.
    const workedOn = (): void => {
      wallet.askIs?.('at-work');
      waitForTheWallet();
    };

    function onMessage(event: MessageEvent): void {
      if (done) return;
      // The browser's value, never the message's: another page or a frame can post here too.
      if (event.origin !== walletOrigin) return;
      if (event.source !== (wallet.messageSource ?? wallet)) return;
      const body: Readonly<Record<string, unknown>> | null = event.data ?? null;
      if (body === null || typeof body !== 'object') return;

      if (body.schema === READY_PING) {
        sendTheAsk();
        return;
      }

      // Matched on its schema alone, before anything could take it as an answer, so a stage not known here is still work.
      if (body.schema === PROGRESS_SCHEMA) {
        if (!asked) return;
        const known = PROGRESS_STAGES.find((stage) => stage === body.stage) ?? null;
        if (known !== null) lastStage = known;
        workedOn();
        hears?.(body);
        return;
      }

      // Work handed over by an action is the wallet at work too, never the answer.
      if (body.schema === ACT_KEEP_SCHEMA || body.schema === ACT_CALL_SCHEMA) {
        if (!asked) return;
        workedOn();
        hears?.(body);
        return;
      }

      if (body.schema === 'midnight-identity/disclosure-refused/v1') {
        /* A reason a newer wallet gives, which this page does not know, still ends the ask. */
        const reason = body.reason;
        const of = reason === 'unreadable' || reason === 'not-allowed' || reason === 'expired' ? reason : 'declined';
        stop(new WalletClosed({ of }, REFUSED_SAYS[of]));
        return;
      }

      // Handed on without being judged: the check that decides is where the answer is used.
      const answer: Answer = event.data;
      stop(undefined, body.schema === ACT_ENDED_SCHEMA && body.stays === true);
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
      sendTheAsk();
    }
  });
}
