import { countFrom1, readActCall, readActKeep, readActRelay } from './act-channel.js';
import type { AddressesAndBalances } from './addresses-and-balances.js';
import { isRecord } from './answer-reads.js';
import type { BalancedAnswer } from './balance.js';
import type { CommitteeRequestSignature, CommitteeSignatures } from './committee-sign.js';
import type { CreationSignature } from './creation-sign.js';
import type { DisclosureResponse } from './disclosure.js';
import type { SealedAcceptance } from './inbox.js';
import type { JoinCode } from './join-code.js';
import type { ReadKeysReleased } from './read-keys-release.js';
import type { HoldersAnswer, RecordsKeyAnswer } from './records-key.js';
import type { Ask } from './request.js';
import { parseAsk, PROGRESS_SCHEMA, RequestError } from './request.js';
import type { KeyringRelease, KeysRead, SealedKeyring, UnlockRelease } from './unlock.js';
export { readOutcome } from './act-channel.js';
export type { ReadKeysReleased } from './read-keys-release.js';

/** How a request gets in and the answer gets out: the one value this channel trusts is the browser's `MessageEvent.origin`, handed to `parseAsk` with the untouched message.
 * It branches on no kind of ask but `act`, which hands the page transactions and sealed saved keys one at a time and hears what the page did with each. */

export const READY_PING = 'midnight-identity/wallet-ready/v1';

/**
 * The page saying it stopped while preparing its ask and will not ask this window anything. It carries one reason
 * from `NOT_ASKED_WHY` and no words of the page's own, so what the window shows is always this wallet's sentence.
 */
export const NOT_ASKING_SCHEMA = 'midnight-identity/not-asking/v1';
/** Why the page stopped before asking: signed out, saved keys unread or older than those last opened, or the ask could not be put together. */
export const NOT_ASKED_WHY = ['signed-out', 'saved-keys-unread', 'saved-keys-older', 'ask-not-built'] as const;
export type NotAskedWhy = (typeof NOT_ASKED_WHY)[number];

/** What a wallet says while it works, never an answer: sent only on an event, never from a clock (an action's step excepted), and only to a page that said it hears it (`hearsProgress`).
 * It carries which of two stages and no figure. */
export { PROGRESS_SCHEMA };
export const PROGRESS_STAGES = ['reading', 'proving'] as const;
export type ProgressStage = (typeof PROGRESS_STAGES)[number];
export interface WalletProgress {
  readonly schema: typeof PROGRESS_SCHEMA;
  readonly stage: ProgressStage;
  /** On an action only: the step running now, counted from 1, and how many steps the action has. */
  readonly step?: number;
  readonly steps?: number;
}

/** An action's messages besides progress: each built transaction (`ACT_RELAY_SCHEMA`) and sealed saved keys (`ACT_KEEP_SCHEMA`), numbered from 1, each answered by the page
 * (`ACT_RELAYED_SCHEMA`, `ACT_KEPT_SCHEMA`) with "handed over", never "on the chain"; the action ends with one `ACT_ENDED_SCHEMA`. Saved keys go in turn with transactions. */
export const ACT_RELAY_SCHEMA = 'midnight-identity/act-relay/v1';
export const ACT_RELAYED_SCHEMA = 'midnight-identity/act-relayed/v1';
export const ACT_KEEP_SCHEMA = 'midnight-identity/act-keep/v1';
export const ACT_KEPT_SCHEMA = 'midnight-identity/act-kept/v1';
export const ACT_ENDED_SCHEMA = 'midnight-identity/act-ended/v1';
export const ACT_CALL_SCHEMA = 'midnight-identity/act-call/v1';
export const ACT_CALLED_SCHEMA = 'midnight-identity/act-called/v1';

/** The most steps one action may have, and the most transactions it may hand over; a wallet stops at either. */
export const MOST_ACT_STEPS = 64;
export const MOST_ACT_RELAYS = 256;

/** The largest transaction an action hands over, in base64 characters. */
export const MOST_ACT_TRANSACTION = 1_000_000;

/** The most service calls one action may ask the page to make: its reads are many, polling the records as the chain moves. */
export const MOST_ACT_CALLS = 4_096;

/** The longest body one call may carry, in characters: a filing with a transaction inside it. */
export const MOST_ACT_CALL_BODY = 4_000_000;

/** Where an action is: the step running, counted from 1, of how many. */
export interface StepAt {
  readonly step: number;
  readonly steps: number;
}

/** One built transaction handed to the page to send, `n` counting from 1; `what` names it from the action's own list
 * (`act-intents.ts`), and `also` the later transactions the service takes in the same request (an account's later steps). */
export interface ActRelay {
  readonly schema: typeof ACT_RELAY_SCHEMA;
  readonly nonce: string;
  readonly n: number;
  readonly step: number;
  readonly steps: number;
  readonly transaction: string;
  readonly what?: string;
  readonly also?: readonly string[];
}

/** What one relay is for, and the later transactions sent with it, if any. */
export interface RelayLabel {
  readonly what: string;
  readonly also?: readonly string[];
}

/** One call to the service the wallet asks the page to make: numbered from 1, a method, a path under `/api/`, and for a write its JSON text.
 * The page makes it only when the action's route list names it, and answers with what the service said. */
export interface ActCall {
  readonly schema: typeof ACT_CALL_SCHEMA;
  readonly nonce: string;
  readonly n: number;
  readonly step: number;
  readonly steps: number;
  readonly method: 'GET' | 'PUT' | 'POST';
  readonly path: string;
  readonly body?: string;
}

/** What became of a call: the service's status and body as the page reports them, `refused`, `unreached` (the service gave no answer),
 * `unanswered` (the action ended first) or `gone` (the page could not be handed it). */
export type CalledOver =
  | { readonly of: 'answered'; readonly status: number; readonly body: unknown }
  | 'refused'
  | 'unreached'
  | 'unanswered'
  | 'gone';

/** Saved keys an action sealed again, for the page to write over the version given. */
export interface ActKeep {
  readonly schema: typeof ACT_KEEP_SCHEMA;
  readonly nonce: string;
  readonly n: number;
  readonly step: number;
  readonly steps: number;
  readonly sealed: SealedKeyring;
  readonly ifVersion: number;
}

/**
 * What became of saved keys a channel was asked to hand back: kept, with the service's version now; the page's
 * refusal; `unanswered` when the action ended before the page said; `gone` when they were never handed over.
 */
export type KeptOver = { readonly of: 'kept'; readonly version: number } | 'refused' | 'unanswered' | 'gone';

/** What the page did with one transaction: handed it to the service, or refused to. Never whether it landed. */
export type Relayed = 'relayed' | 'refused';

/**
 * What became of one transaction a channel was asked to hand over: the page's answer; `unanswered` when it was
 * handed to the page and the action ended before the page said; `gone` when it was never handed over.
 */
export type HandedOver = Relayed | 'unanswered' | 'gone';

/** Why an action stopped before its last step, a closed list: `stopped` is the person pressing Stop; `check-failed` a check this wallet made after the passkey did not hold, so it built nothing;
 * `keys-did-not-open` and `older-keys` saved keys the page handed over that did not open or are older than ones opened; the page's `*-refused` and `no-*-answer` are its declining, or not saying in time. */
export const ACT_STOPS = [
  'stopped',
  'relay-refused',
  'no-relay-answer',
  'out-of-time',
  'too-many',
  'check-failed',
  'step-failed',
  'keys-did-not-open',
  'older-keys',
  'keep-refused',
  'no-keep-answer',
  'call-refused',
  'no-call-answer'
] as const;
export type ActStop = (typeof ACT_STOPS)[number];

/** What a stop for a refused check may say of its refusal: the key of the words refused with (`act.<action>.why.<refusal>`) and a code of lower-case words.
 * Neither can hold a digit, so no amount, address or key crosses. */
export const ACT_REFUSED_KEY = /^act\.[a-z-]+\.why\.[a-z-]+$/u;
export const ACT_REFUSED_CODE = /^[a-z]+(?:-[a-z]+){0,7}$/u;

/** How an action ended, its one terminal answer: `step` is the last on `done`, else the first that did not finish; `relayed` and `unconfirmed` are the page's counts, never what landed.
 * `outcome` carries only the public facts the action's entry lists; `readKeys` is the one part that is not public, only on a reader's act that ended done. */
export interface ActEnded {
  readonly schema: typeof ACT_ENDED_SCHEMA;
  readonly nonce: string;
  readonly intent: string;
  readonly ended: 'done' | 'stopped';
  readonly step: number;
  readonly steps: number;
  readonly relayed: number;
  readonly unconfirmed: number;
  readonly why?: ActStop;
  /** On a `check-failed` stop: the key of the words the wallet refused with, in `ACT_REFUSED_KEY`'s shape. */
  readonly refused?: string;
  /** With `refused`, when the action names one: the kind of refusal, in `ACT_REFUSED_CODE`'s shape. */
  readonly code?: string;
  readonly outcome?: Readonly<Record<string, string | number>>;
  /** When the action opened the saved keys: what they hold that is not secret (`KeysRead`); its one viewing key is the action's own company's, only when the ask handed that company's served keys in. */
  readonly keys?: KeysRead;
  /** On a `reader-keys` action that ended done only: the keys the read grant in force wraps to this reader for the action's one company; never a company key, seat secret or the reader's own key. */
  readonly readKeys?: ReadKeysReleased;
}

export type ChannelState =
  | { readonly of: 'waiting' }
  | { readonly of: 'request'; readonly request: Ask }
  | { readonly of: 'refused'; readonly error: RequestError | NoPageToAnswer }
  /** The page said it will not ask; `why` is `null` when the reason it gave is not one this wallet knows. */
  | { readonly of: 'not-asked'; readonly why: NotAskedWhy | null };

interface Postable {
  postMessage(message: unknown, targetOrigin: string): void;
}

const isPostable = (value: unknown): value is Postable =>
  typeof value === 'object' && value !== null && 'postMessage' in value && typeof value.postMessage === 'function';

export interface ChannelWindow {
  readonly opener: Postable | null;
  /** The page this document is framed by, or this window itself when not; optional, so no `parent` means a top-level window. */
  readonly parent?: Postable | null;
  /** This window, so `parent === self` can say *not framed*. */
  readonly self?: unknown;
  /** The origins of every page this document sits inside, nearest first, where the browser reports them (not Firefox, where the asker's observed origin is the whole check). */
  readonly location?: { readonly ancestorOrigins?: { readonly length: number; readonly [i: number]: string } };
  addEventListener(type: 'message', handler: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', handler: (event: MessageEvent) => void): void;
}

/** Where this wallet document sits, decided once: `top` (the asker is its opener) or `framed` (the asker is its parent), each only at the origin the wallet was built for;
 * `refused` is inside a page it was not built for or one itself inside another, and answers and shows nothing. */
export type Framing =
  | { readonly of: 'top' }
  | { readonly of: 'framed'; readonly embedder: string }
  | { readonly of: 'refused'; readonly why: string };

export const NOT_BUILT_TO_BE_FRAMED =
  'this wallet has been put inside another page and it was not built to be, so it shows nothing ' +
  'and answers nothing here. Open your wallet in its own tab.';

export const FRAMED_BY_A_STRANGER =
  'this wallet has been put inside a page it does not know, so it shows nothing and answers ' +
  'nothing here. Open your wallet in its own tab.';

export const NO_PAGE_TO_ANSWER =
  "This wallet was set up without the address of your company's page, so it answers no page " +
  "and nothing was sent. Close this window and tell whoever runs your company's page; once the " +
  'wallet is set up, open it again from that page. For whoever runs the wallet: build it with ' +
  "VITE_APP_ORIGIN set to that page's address.";

/** The refusal a wallet in a window of its own shows when built with no page origin: it answers nobody, and the person is told what to do and whoever runs it which setting fixes it. */
export class NoPageToAnswer extends Error {
  readonly code = 'no-page-configured' as const;
  constructor() {
    super(NO_PAGE_TO_ANSWER);
    this.name = 'NoPageToAnswer';
  }
}

export function framingOf(view: ChannelWindow, embedder: string | null): Framing {
  const parent = view.parent ?? null;
  if (parent === null || parent === (view.self ?? view)) return { of: 'top' };
  if (embedder === null) return { of: 'refused', why: NOT_BUILT_TO_BE_FRAMED };
  /* Every ancestor, not only the nearest: a page framed by a stranger is a stranger's page with ours inside it. */
  const ancestors = view.location?.ancestorOrigins;
  if (ancestors !== undefined) {
    if (Array.from(ancestors).some((ancestor) => ancestor !== embedder)) {
      return { of: 'refused', why: FRAMED_BY_A_STRANGER };
    }
  }
  return { of: 'framed', embedder };
}

/** What may go back. The channel does not know what these are and posts them only to the observed origin, never `'*'`; who may read a `SealedAcceptance` is answered in `inbox.ts`. */
export type Answer =
  | DisclosureResponse
  | UnlockRelease
  | KeyringRelease
  | SealedAcceptance
  | BalancedAnswer
  | CommitteeSignatures
  | CommitteeRequestSignature
  | RecordsKeyAnswer
  | HoldersAnswer
  | CreationSignature
  | JoinCode
  | AddressesAndBalances
  | ActEnded;

/** Why a payment the person approved did not happen, a closed list so the wallet's own words never cross: `chain-unreadable` (could not read the chain for its coins),
 * `not-enough`, `not-as-approved` (stopped before signing) or `did-not-finish`. A failure is never told as a decline. */
export const PAYMENT_FAILURES = ['chain-unreadable', 'not-enough', 'not-as-approved', 'did-not-finish'] as const;
export type PaymentFailure = (typeof PAYMENT_FAILURES)[number];

/** Why a request was refused without anybody being asked: `declined` (a person said no), `expired` (its deadline had passed) or `unreadable` (it could not be read, or its transaction will not be paid for);
 * never said as a decline or a failure. */
export type Refusal = 'declined' | 'expired' | 'unreadable';

/** One terminal message per request: `answer` and `refuse` end the conversation, the first to reach the asker is the only one, and every later call sends nothing and answers `false`. */
export interface Channel {
  /** Send the answer back — to the OBSERVED origin, and nowhere else. */
  answer(answer: Answer): boolean;
  /** Tell the requester no, and which of three kinds of no, without saying anything else. */
  refuse(reason: Refusal): boolean;
  /** Tell the requester a payment the person approved did not happen, and which of four reasons stopped it. */
  refuse(reason: 'failed', why: PaymentFailure): boolean;
  /** Say what this wallet is doing now. Never ends anything; sent only to a page that asked to hear it. */
  progress(stage: ProgressStage): boolean;
  /** Whether the one terminal message has gone. */
  over(): boolean;
  stop(): void;
}

/** The same channel for an action that runs for minutes on one window: it says which step is running and hands the page each built transaction, sealed saved keys and call,
 * sent only to the asking page, for an `act` ask, until the action has ended. */
export interface ActingChannel extends Channel {
  /** Say which step is running; said again while it runs, so the page keeps waiting. */
  step(at: StepAt): boolean;
  /** Hand one transaction to the page; resolves with what the page did with it, `unanswered` if the action ended first, `gone` if it could not be handed. */
  relay(at: StepAt, transaction: string, label?: RelayLabel): Promise<HandedOver>;
  /** Hand the saved keys, sealed again, to the page to keep over the service's version given; resolves with the version held or the page's refusal, `unanswered` or `gone` as for `relay`. */
  keep(at: StepAt, sealed: SealedKeyring, ifVersion: number): Promise<KeptOver>;
  /** Ask the page to make one call to the service; resolves with the status and body it reports or its refusal, `unanswered` or `gone` as for `relay`. */
  call(at: StepAt, method: ActCall['method'], path: string, body?: string): Promise<CalledOver>;
}

const REFUSED_SCHEMA = 'midnight-identity/disclosure-refused/v1';

/** Whether `event` comes from the one page allowed to ask: in a window of its own the page that opened it, at the origin it was built for; framed, its parent, at the origin it sits inside.
 * Both halves are required, as `opener` alone or `parent` alone would answer any page. */
export function askerIsAllowed(
  view: ChannelWindow,
  framing: Framing,
  event: MessageEvent,
  page: string | null
): boolean {
  /* `!= null`, not `!== null`: some environments report `undefined` for no opener, and an `undefined` opener would equal a message whose source is missing. */
  if (view.opener != null) {
    /* Only from the page that opened this tab, at the page origin: an extension, another frame or a `postMessage` from a page that merely has a handle is not the conversation the person opened. */
    return event.source === view.opener && event.origin === page;
  }
  if (framing.of !== 'framed') return false;
  return event.source === view.parent && event.origin === framing.embedder;
}

/** Every ask this window has already answered, by the asking page and its nonce: one terminal message per ask, so a screen shown again is not answered twice. Kept per window, never written anywhere. */
const answeredHere = new WeakMap<ChannelWindow, Set<string>>();
const answeredIn = (view: ChannelWindow): Set<string> => {
  let answered = answeredHere.get(view);
  if (answered === undefined) {
    answered = new Set();
    answeredHere.set(view, answered);
  }
  return answered;
};

/** Listens for one request and answers it once; a second is ignored, and after an `act` ask only the page's word on what it did with a transaction or saved keys is heard, from the same window and origin.
 * A page saying it will not ask ends the channel the same way. */
export function listen(
  view: ChannelWindow,
  now: () => number,
  onState: (state: ChannelState) => void,
  /** The one page origin this wallet answers, framed or in a window of its own; `null` (the default) means no page, so nobody is answered and a window of its own shows `NoPageToAnswer`. */
  embedder: string | null = null
): ActingChannel {
  let settled = false;
  let source: Postable | null = null;
  let origin: string | null = null;
  /* Set once, from the parsed request; a request that did not parse hears nothing but its refusal. */
  let hearsProgress = false;
  let ended = false;
  /* Set once, from the parsed request: only an `act` ask hands transactions over and hears what became of them. */
  let acting: string | null = null;
  let relays = 0;
  const waiting = new Map<number, (relayed: HandedOver) => void>();
  let keeps = 0;
  const waitingKeeps = new Map<number, (kept: KeptOver) => void>();
  let calls = 0;
  const waitingCalls = new Map<number, (called: CalledOver) => void>();
  /* Which ask this channel is answering: the observed origin and the ask's own nonce. */
  let ask: string | null = null;
  const framing = framingOf(view, embedder);

  const send = (message: unknown): boolean => {
    if (source === null || origin === null) return false;
    source.postMessage(message, origin);
    return true;
  };
  /* **THE ONE PLACE THE CONVERSATION ENDS.** Every terminal message passes here. */
  const end = (message: unknown): boolean => {
    if (ended) return false;
    if (ask !== null && answeredIn(view).has(ask)) {
      ended = true;
      return false;
    }
    if (!send(message)) return false;
    ended = true;
    if (ask !== null) answeredIn(view).add(ask);
    for (const [, resolve] of waiting) resolve('unanswered');
    waiting.clear();
    for (const [, resolve] of waitingKeeps) resolve('unanswered');
    waitingKeeps.clear();
    for (const [, resolve] of waitingCalls) resolve('unanswered');
    waitingCalls.clear();
    return true;
  };

  /* What the page said it did with a transaction or saved keys: heard only on an `act` ask, from the asking window and origin, for this ask's nonce and an item still waiting. */
  const heardAfterTheAsk = (event: MessageEvent): void => {
    if (acting === null || ended || event.source !== source || event.origin !== origin) return;
    const body: unknown = event.data;
    if (!isRecord(body) || body['nonce'] !== acting) return;
    if (body['schema'] === ACT_KEPT_SCHEMA) {
      const k = body['n'];
      if (typeof k !== 'number') return;
      const kept = waitingKeeps.get(k);
      if (kept === undefined) return;
      waitingKeeps.delete(k);
      const version = body['version'];
      /* Kept only with the version the service now holds: a `kept` without one is not taken as kept. */
      kept(
        body['outcome'] === 'kept' && typeof version === 'number' && Number.isSafeInteger(version) && version >= 0
          ? Object.freeze({ of: 'kept' as const, version })
          : 'refused'
      );
      return;
    }
    if (body['schema'] === ACT_CALLED_SCHEMA) {
      const c = body['n'];
      if (typeof c !== 'number') return;
      const called = waitingCalls.get(c);
      if (called === undefined) return;
      waitingCalls.delete(c);
      const status = body['status'];
      called(
        body['outcome'] === 'answered' &&
          typeof status === 'number' &&
          Number.isSafeInteger(status) &&
          status >= 100 &&
          status <= 599
          ? Object.freeze({ of: 'answered' as const, status, body: body['body'] ?? null })
          : body['outcome'] === 'unreached'
            ? 'unreached'
            : 'refused'
      );
      return;
    }
    if (body['schema'] !== ACT_RELAYED_SCHEMA) return;
    const n = body['n'];
    if (typeof n !== 'number') return;
    const resolve = waiting.get(n);
    if (resolve === undefined) return;
    waiting.delete(n);
    resolve(body['outcome'] === 'relayed' ? 'relayed' : 'refused');
  };

  const handler = (event: MessageEvent): void => {
    if (!askerIsAllowed(view, framing, event, embedder)) return;
    if (settled) {
      heardAfterTheAsk(event);
      return;
    }
    const body: unknown = event.data;
    if (!isRecord(body)) return;
    if (body['schema'] === NOT_ASKING_SCHEMA) {
      settled = true;
      ended = true;
      const why = body['why'];
      onState({ of: 'not-asked', why: NOT_ASKED_WHY.find((known) => known === why) ?? null });
      return;
    }
    if (body['schema'] !== 'midnight-identity/disclosure-request/v1') return;

    settled = true;
    source = isPostable(event.source) ? event.source : null;
    /* THE ONE LINE THIS MODULE IS FOR. The browser's value, not the payload's. */
    origin = event.origin;
    const nonce = body['nonce'];
    ask = typeof nonce === 'string' ? `${event.origin}\n${nonce}` : null;
    /* An ask this window has already answered is not shown again: its one answer has gone. */
    if (ask !== null && answeredIn(view).has(ask)) {
      ended = true;
      /* Said, so a screen that asks `over()` looks again; there is still no request to show. */
      onState({ of: 'waiting' });
      return;
    }
    let request: Ask;
    try {
      request = parseAsk(event.data, event.origin, now());
    } catch (e) {
      /* A request this wallet will not show is still answered at once, since the asker is known: `expired` if it arrived too late, else `unreadable`. */
      end({
        schema: REFUSED_SCHEMA,
        reason: e instanceof RequestError && e.code === 'expired' ? 'expired' : 'unreadable'
      });
      if (!(e instanceof RequestError)) throw e;
      onState({ of: 'refused', error: e });
      return;
    }
    hearsProgress = request.hearsProgress === true;
    if (request.kind === 'act') acting = request.nonce;
    onState({ of: 'request', request });
  };

  view.addEventListener('message', handler);
  onState({ of: 'waiting' });
  if (view.opener != null && embedder === null) onState({ of: 'refused', error: new NoPageToAnswer() });

  /* The ready ping is addressed to the one page origin the build names, never broadcast, so no other page learns a wallet is listening. */
  if (view.opener != null) {
    if (embedder !== null) view.opener.postMessage({ schema: READY_PING }, embedder);
  } else if (framing.of === 'framed' && view.parent != null) {
    view.parent.postMessage({ schema: READY_PING }, framing.embedder);
  }

  return Object.freeze({
    answer: (answer: Answer) => end(answer),
    refuse: (reason: Refusal | 'failed', why?: PaymentFailure) =>
      end(
        reason === 'failed'
          ? {
              schema: REFUSED_SCHEMA,
              reason,
              /* Only a word from the list crosses, whatever the caller handed in. */
              why: (PAYMENT_FAILURES as readonly unknown[]).includes(why) ? why : 'did-not-finish'
            }
          : { schema: REFUSED_SCHEMA, reason }
      ),
    progress: (stage: ProgressStage) => {
      if (ended || !hearsProgress) return false;
      /* Only a stage from the list crosses, whatever the caller handed in. */
      if (!(PROGRESS_STAGES as readonly unknown[]).includes(stage)) return false;
      return send({ schema: PROGRESS_SCHEMA, stage });
    },
    /* Over once this channel has ended, or once another channel on this window has answered the same ask. */
    over: () => ended || (ask !== null && answeredIn(view).has(ask)),
    stop: () => view.removeEventListener('message', handler),
    step: (at: StepAt) => {
      if (ended || acting === null || !countFrom1(at.steps, MOST_ACT_STEPS) || !countFrom1(at.step, at.steps))
        return false;
      return send({ schema: PROGRESS_SCHEMA, stage: 'proving', step: at.step, steps: at.steps });
    },
    relay: (at: StepAt, transaction: string, label?: RelayLabel): Promise<HandedOver> => {
      if (ended || acting === null || relays >= MOST_ACT_RELAYS) return Promise.resolve('gone');
      const n = relays + 1;
      const message = {
        schema: ACT_RELAY_SCHEMA,
        nonce: acting,
        n,
        step: at.step,
        steps: at.steps,
        transaction,
        ...(label === undefined ? {} : { what: label.what, ...(label.also === undefined ? {} : { also: label.also }) })
      };
      if (readActRelay(message, acting) === null) return Promise.resolve('gone');
      return new Promise<HandedOver>((resolve) => {
        waiting.set(n, resolve);
        relays = n;
        if (!send(message)) {
          waiting.delete(n);
          resolve('gone');
        }
      });
    },
    keep: (at: StepAt, sealed: SealedKeyring, ifVersion: number): Promise<KeptOver> => {
      if (ended || acting === null || keeps >= MOST_ACT_RELAYS) return Promise.resolve('gone');
      const n = keeps + 1;
      const message = { schema: ACT_KEEP_SCHEMA, nonce: acting, n, step: at.step, steps: at.steps, sealed, ifVersion };
      if (readActKeep(message, acting) === null) return Promise.resolve('gone');
      return new Promise<KeptOver>((resolve) => {
        waitingKeeps.set(n, resolve);
        keeps = n;
        if (!send(message)) {
          waitingKeeps.delete(n);
          resolve('gone');
        }
      });
    },
    call: (at: StepAt, method: ActCall['method'], path: string, body?: string): Promise<CalledOver> => {
      if (ended || acting === null || calls >= MOST_ACT_CALLS) return Promise.resolve('gone');
      const n = calls + 1;
      const message = {
        schema: ACT_CALL_SCHEMA,
        nonce: acting,
        n,
        step: at.step,
        steps: at.steps,
        method,
        path,
        ...(body === undefined ? {} : { body })
      };
      if (readActCall(message, acting) === null) return Promise.resolve('gone');
      return new Promise<CalledOver>((resolve) => {
        waitingCalls.set(n, resolve);
        calls = n;
        if (!send(message)) {
          waitingCalls.delete(n);
          resolve('gone');
        }
      });
    }
  });
}
