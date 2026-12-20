import {
  intentShapeOf,
  readActCall,
  readActEnded,
  readActKeep,
  readActRelay,
  routeOf,
  sendsIn
} from 'midnight-identity/profile/act-channel';
import type { ActEnded, ActStop, StepAt } from 'midnight-identity/profile/channel';
import {
  ACT_CALLED_SCHEMA,
  ACT_KEPT_SCHEMA,
  ACT_RELAYED_SCHEMA,
  MOST_ACT_STEPS,
  PROGRESS_SCHEMA
} from 'midnight-identity/profile/channel';
import { buildSetting } from 'midnight-identity/profile/origin';
import type { ServedHandedIn } from 'midnight-identity/profile/request';
import { REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import type { KeyringHandedIn, SealedKeyring } from 'midnight-identity/profile/unlock';

import { randomBytes, toHex } from '../../../src/core/crypto.js';
import { serviceNotReached } from './hand-over.js';
import {
  askWallet,
  type Openable,
  openWalletDialog,
  UNREADABLE_SAYS,
  US_TO_A_WALLET,
  WalletClosed,
  type WalletDialog
} from './wallet-sign-in.js';

/* An action the wallet runs whole, relayed by the page. Its own file, with its readers from `act-channel`, so the page's
 * first download omits it (`apps/web/src/first-download.test.ts` holds that size). */

/** How long an action may run, in minutes, unless its caller says otherwise; the wallet stops a little before, so its answer arrives first. */
const ACT_MINUTES = 25;
const MOST_ACT_MINUTES = 30;

const ACT_PURPOSE =
  'To run this action from your wallet: it shows what it will do, then builds each transaction itself and hands it to ' +
  'this page to send.';

/** How often, in ms, a step still running is written to the log, so a step that never ends shows in it. */
export const ACT_LOG_EVERY_MS = 60_000;

/* The console as a warning, only in a development build with the console report on; nowhere otherwise.
 * Read per action, so `console.warn` is whatever the report put there. */
const actLogInDevelopment = (): ((line: string) => void) | undefined =>
  buildSetting('DEV') === true && buildSetting('VITE_DEV_ERROR_SINK') === '1'
    ? (line: string) => {
        console.warn(line);
      }
    : undefined;

/** An error as one line, not cut short here: the console report removes what looks like a key before it shortens a line. */
const errorLine = (e: unknown): string =>
  e instanceof WalletClosed
    ? `${e.refusal.of}: ${e.message}`
    : e instanceof Error
      ? `${e.name}: ${e.message}`
      : String(e);

/** Why a page sees an action stopped: the wallet's own reasons, or the wallet going quiet or being given up on. */
type ActStoppedWhy = ActStop | 'went-quiet' | 'gave-up';

/** How an action in the wallet ended: done, or stopped at a step it can be taken up from; `relayed` is this page's own count, never what landed. */
export type ActOutcome = (
  | { readonly of: 'done'; readonly steps: number; readonly relayed: number }
  | {
      readonly of: 'stopped';
      readonly step: number;
      readonly steps: number;
      readonly relayed: number;
      /** Transactions that may have landed without being confirmed sent, by this page's count or the wallet's; whether any landed is read from the chain. */
      readonly unconfirmed: number;
      readonly why: ActStoppedWhy;
      /** On a refused check: the key of the words the wallet refused with, and the kind of refusal, never the words' values. */
      readonly refused?: string;
      readonly code?: string;
    }
) & {
  /** What the wallet said the action got to, when its entry lists any: public facts only, the wallet's word. */
  readonly outcome?: Readonly<Record<string, string | number>>;
  /** When the action opened the saved keys: what they hold that is not secret, as it left them (`KeysRead`). */
  readonly keys?: NonNullable<ActEnded['keys']>;
  /** At the end of a reader's `reader-keys` action that ended done: the read keys its grant in force wraps to it. */
  readonly readKeys?: NonNullable<ActEnded['readKeys']>;
};

export interface ActAsked {
  /** The action and what it acts on: its name, and each of its fields as an id, an amount or this page's own words. */
  readonly intent: { readonly name: string } & Readonly<Record<string, string>>;
  /** Sends one transaction the wallet built: resolves true once the service has taken it, false (or throws) if not, and the wallet stops there.
   * `what` is its purpose from the action's list, `also` the later transactions sent with it; an unknown `what` is refused. */
  readonly relay: (
    transaction: string,
    at: StepAt & { readonly n: number; readonly what?: string; readonly also?: readonly string[] }
  ) => Promise<boolean>;
  /** Makes one call to the service for the wallet, only one the action's route list names; throws when this page will not.
   * Without it every call is refused. */
  readonly call?: (
    request: { readonly method: 'GET' | 'PUT' | 'POST'; readonly path: string; readonly body?: string },
    at: StepAt & { readonly n: number }
  ) => Promise<{ readonly status: number; readonly body: unknown }>;
  /** For an action that opens the saved keys: the person's id, the keys as the service holds them, `keep` (writes them sealed again over a
   * named version, resolving the version held, or null/throw when not taken) and `served`, the company's viewing key as served. */
  readonly savedKeys?: {
    readonly person: string;
    readonly keyring: KeyringHandedIn;
    readonly served?: readonly ServedHandedIn[];
    readonly keep: (sealed: SealedKeyring, ifVersion: number) => Promise<number | null>;
  };
  /** Told each time the wallet says which step it is on. */
  readonly onStep?: (at: StepAt) => void;
  /** How long the action may run, from 1 to 30 minutes; 25 if not said. */
  readonly minutes?: number;
  readonly name?: string;
  readonly rdns?: string;
  readonly purpose?: string;
  readonly now?: () => number;
  readonly nonce?: string;
  /** Where the action's lines go: steps, relays, calls, the end and any error, as numbers, kinds, codes and messages, never a transaction, body or key.
   * Not said: the console in a development build with the report on, nowhere otherwise. */
  readonly log?: (line: string) => void;
}

/** Runs one action in the wallet over one window and relays each transaction it builds, resolving done or stopped at a step.
 * It trusts the wallet's word for where it stopped; a decline or a wallet that never started throws `WalletClosed`. */
export async function actInTheWallet(
  view: Openable,
  walletOrigin: string,
  asked: ActAsked,
  dialog: WalletDialog = openWalletDialog(view, walletOrigin)
): Promise<ActOutcome> {
  const now = asked.now ?? (() => Date.now());
  const nonce = asked.nonce ?? toHex(randomBytes(16));
  const minutes = Math.min(MOST_ACT_MINUTES, Math.max(1, asked.minutes ?? ACT_MINUTES));
  const { name: intentName } = asked.intent;
  const message = Object.freeze({
    schema: REQUEST_SCHEMA,
    kind: 'act' as const,
    requester: Object.freeze({ name: asked.name ?? US_TO_A_WALLET.name, rdns: asked.rdns ?? US_TO_A_WALLET.rdns }),
    purpose: asked.purpose ?? ACT_PURPOSE,
    nonce,
    expiresAt: now() + minutes * 60_000,
    progress: PROGRESS_SCHEMA,
    intent: Object.freeze({ ...asked.intent }),
    ...(asked.savedKeys === undefined ? {} : { person: asked.savedKeys.person, keyring: asked.savedKeys.keyring }),
    ...(asked.savedKeys?.served === undefined || asked.savedKeys.served.length === 0
      ? {}
      : { served: asked.savedKeys.served })
  });

  let at: StepAt | null = null;
  let relayed = 0;
  let expected = 1;
  let relaying: Promise<void> = Promise.resolve();
  const write = asked.log ?? actLogInDevelopment();
  const log = (line: string): void => {
    if (write === undefined) return;
    try {
      write(`action ${intentName}: ${line}`);
    } catch {
      /* a line that cannot be written never stops the action */
    }
  };
  let handedOver = 0;
  const counts = (): string => `relayed ${relayed}, unconfirmed ${handedOver - relayed}`;
  /* A clock that reads no time leaves the line without one; writing a line never stops the action. */
  const handedAt = (time: number): string =>
    Number.isFinite(time) ? `handed at ${new Date(time).toISOString()}` : 'handed at a time the clock did not read';
  const tookSince = (since: number): string => `in ${Math.max(0, now() - since)} ms`;
  let stepSince = now();
  let heardAt = now();
  let beat: number | null = null;
  /* The step the log writes under: only progress moves it, as a call, transaction or saved keys may carry another step. */
  let shown: StepAt | null = null;
  const under = (own: StepAt): string => {
    const s = shown ?? own;
    return `step ${s.step} of ${s.steps}`;
  };
  const minutesSince = (from: number): number => Math.floor((now() - from) / 60_000);
  const beatOnce = (): void => {
    beat = null;
    const running = minutesSince(stepSince);
    if (running >= 1) {
      const where = shown ?? (at as StepAt | null);
      const heard = `the wallet last heard from ${Math.round((now() - heardAt) / 1000)} s ago; ${counts()}`;
      log(
        where === null
          ? `still waiting for the wallet to begin, ${running} minute${running === 1 ? '' : 's'} (${heard})`
          : `still running step ${where.step} of ${where.steps}, ${running} minute${running === 1 ? '' : 's'} (${heard})`
      );
    }
    beat = view.setTimeout(beatOnce, ACT_LOG_EVERY_MS);
  };
  const reached = (next: StepAt): void => {
    const was = shown;
    at = next;
    shown = next;
    if (was !== null && was.step === next.step && was.steps === next.steps) return;
    if (was !== null && next.step > was.step) log(`step ${was.step} of ${was.steps} finished (${counts()})`);
    stepSince = now();
    log(`step ${next.step} of ${next.steps} started`);
  };
  const acknowledge = (n: number, outcome: 'relayed' | 'refused'): void => {
    dialog.wallet?.postMessage({ schema: ACT_RELAYED_SCHEMA, nonce, n, outcome }, walletOrigin);
  };
  let expectedCall = 1;
  const shape = intentShapeOf(intentName);
  const acknowledgeCall = (n: number, answer: { status: number; body: unknown } | null | 'unreached'): void => {
    dialog.wallet?.postMessage(
      answer === null || answer === 'unreached'
        ? { schema: ACT_CALLED_SCHEMA, nonce, n, outcome: answer ?? 'refused' }
        : { schema: ACT_CALLED_SCHEMA, nonce, n, outcome: 'answered', status: answer.status, body: answer.body },
      walletOrigin
    );
  };
  let expectedKeep = 1;
  const acknowledgeKeep = (n: number, version: number | null): void => {
    dialog.wallet?.postMessage(
      version === null
        ? { schema: ACT_KEPT_SCHEMA, nonce, n, outcome: 'refused' }
        : { schema: ACT_KEPT_SCHEMA, nonce, n, outcome: 'kept', version },
      walletOrigin
    );
  };
  const hears = (body: Readonly<Record<string, unknown>>): void => {
    heardAt = now();
    if (body['schema'] === PROGRESS_SCHEMA) {
      const step = body['step'];
      const steps = body['steps'];
      if (
        typeof steps === 'number' &&
        Number.isSafeInteger(steps) &&
        steps >= 1 &&
        steps <= MOST_ACT_STEPS &&
        typeof step === 'number' &&
        Number.isSafeInteger(step) &&
        step >= 1 &&
        step <= steps
      ) {
        reached({ step, steps });
        asked.onStep?.({ step, steps });
      }
      return;
    }
    const keeping = readActKeep(body, nonce);
    if (keeping !== null) {
      /* In order, and in turn with the transactions: saved keys out of turn are refused, never written. */
      if (keeping.n !== expectedKeep) {
        log(`saved keys ${keeping.n} out of turn, refused`);
        acknowledgeKeep(keeping.n, null);
        return;
      }
      expectedKeep += 1;
      log(`${under(keeping)}: the wallet handed saved keys ${keeping.n} to keep`);
      relaying = relaying.then(async () => {
        let version: number | null;
        try {
          version =
            asked.savedKeys === undefined ? null : await asked.savedKeys.keep(keeping.sealed, keeping.ifVersion);
        } catch (e) {
          log(`${under(keeping)}: keeping saved keys ${keeping.n} failed: ${errorLine(e)}`);
          version = null;
        }
        const kept = typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : null;
        log(`${under(keeping)}: saved keys ${keeping.n} ${kept === null ? 'refused' : `kept, version ${kept}`}`);
        acknowledgeKeep(keeping.n, kept);
      });
      return;
    }
    const calling = readActCall(body, nonce);
    if (calling !== null) {
      const called = `call ${calling.n} ${calling.method} ${calling.path}`;
      if (calling.n !== expectedCall) {
        log(`${called} out of turn, refused`);
        acknowledgeCall(calling.n, null);
        return;
      }
      expectedCall += 1;
      const route = shape === undefined ? null : routeOf(shape, calling.method, calling.path);
      if (route === null || asked.call === undefined) {
        log(`${called} is not on the action's list, refused`);
        acknowledgeCall(calling.n, null);
        return;
      }
      const sends = sendsIn(route, calling.body);
      if (sends) handedOver += 1;
      at = { step: calling.step, steps: calling.steps };
      const calledAt = now();
      log(`${under(calling)}: ${called}, ${handedAt(calledAt)}`);
      relaying = relaying.then(async () => {
        let answer: { status: number; body: unknown } | null | 'unreached';
        try {
          const got = await asked.call!(
            {
              method: calling.method,
              path: calling.path,
              ...(calling.body === undefined ? {} : { body: calling.body })
            },
            { step: calling.step, steps: calling.steps, n: calling.n }
          );
          answer =
            Number.isSafeInteger(got.status) && got.status >= 100 && got.status <= 599
              ? { status: got.status, body: got.body ?? null }
              : null;
        } catch (e) {
          log(`${under(calling)}: ${called} failed ${tookSince(calledAt)}: ${errorLine(e)}`);
          /* No answer came back from the service at all: the wallet is told so, never that the call was refused, so it can go around it. */
          answer = serviceNotReached(e) ? 'unreached' : null;
        }
        if (answer !== null && answer !== 'unreached' && sends && answer.status >= 200 && answer.status < 300)
          relayed += 1;
        log(
          `${under(calling)}: ${called} ${answer === null ? 'refused' : answer === 'unreached' ? 'not answered by the service' : `answered ${answer.status}`} ${tookSince(calledAt)} (${counts()})`
        );
        acknowledgeCall(calling.n, answer);
      });
      return;
    }
    const handed = readActRelay(body, nonce);
    /* One at a time and in order: a transaction out of turn is refused, never sent. */
    if (handed === null) return;
    const transaction = `transaction ${handed.n}${handed.what === undefined ? '' : ` (${handed.what})`}`;
    if (handed.n !== expected) {
      log(`${transaction} out of turn, refused`);
      acknowledge(handed.n, 'refused');
      return;
    }
    expected += 1;
    handedOver += 1;
    at = { step: handed.step, steps: handed.steps };
    const handedOverAt = now();
    log(`${under(handed)}: the wallet handed over ${transaction}, ${handedAt(handedOverAt)}; sending`);
    relaying = relaying.then(async () => {
      let sent: boolean;
      try {
        sent = await asked.relay(handed.transaction, {
          step: handed.step,
          steps: handed.steps,
          n: handed.n,
          ...(handed.what === undefined ? {} : { what: handed.what }),
          ...(handed.also === undefined ? {} : { also: handed.also })
        });
      } catch (e) {
        log(`${under(handed)}: sending ${transaction} failed ${tookSince(handedOverAt)}: ${errorLine(e)}`);
        sent = false;
      }
      if (sent) relayed += 1;
      log(`${under(handed)}: ${transaction} ${sent ? 'relayed' : 'refused'} ${tookSince(handedOverAt)} (${counts()})`);
      acknowledge(handed.n, sent ? 'relayed' : 'refused');
    });
  };

  const ending = async (): Promise<ActOutcome> => {
    let answer: unknown;
    try {
      answer = await askWallet(view, walletOrigin, message, dialog, hears);
    } catch (e) {
      await relaying;
      const started = at as StepAt | null;
      if (started === null || !(e instanceof WalletClosed)) throw e;
      log(`the wallet's window ended without an answer: ${errorLine(e)}`);
      return Object.freeze({
        of: 'stopped' as const,
        step: started.step,
        steps: started.steps,
        relayed,
        unconfirmed: handedOver - relayed,
        why:
          e.refusal.of === 'gave-up'
            ? ('gave-up' as const)
            : e.refusal.of === 'expired'
              ? ('out-of-time' as const)
              : ('went-quiet' as const)
      });
    }
    await relaying;
    const ended = readActEnded(answer, { nonce, intent: intentName });
    if (ended === null) {
      log("the wallet's answer could not be read");
      const started = at as StepAt | null;
      if (started === null) throw new WalletClosed({ of: 'unreadable' }, UNREADABLE_SAYS);
      return Object.freeze({
        of: 'stopped' as const,
        step: started.step,
        steps: started.steps,
        relayed,
        unconfirmed: handedOver - relayed,
        why: 'went-quiet' as const
      });
    }
    const told = {
      ...(ended.outcome === undefined ? {} : { outcome: ended.outcome }),
      ...(ended.keys === undefined ? {} : { keys: ended.keys }),
      ...(ended.readKeys === undefined ? {} : { readKeys: ended.readKeys })
    };
    if (ended.ended === 'done') return Object.freeze({ of: 'done' as const, steps: ended.steps, relayed, ...told });
    /* The wallet's own end counts every send it made, with or without this page; counting more only makes the page more careful. */
    const theWalletHandedOver = ended.relayed + ended.unconfirmed;
    return Object.freeze({
      of: 'stopped' as const,
      step: ended.step,
      steps: ended.steps,
      relayed,
      unconfirmed: Math.max(handedOver - relayed, theWalletHandedOver - relayed),
      why: ended.why ?? 'step-failed',
      ...(ended.refused === undefined
        ? {}
        : { refused: ended.refused, ...(ended.code === undefined ? {} : { code: ended.code }) }),
      ...told
    });
  };

  log('asked the wallet to run it');
  if (write !== undefined) beat = view.setTimeout(beatOnce, ACT_LOG_EVERY_MS);
  try {
    const outcome = await ending();
    log(
      outcome.of === 'done'
        ? `done, ${outcome.steps} of ${outcome.steps} steps (relayed ${outcome.relayed})`
        : `stopped at step ${outcome.step} of ${outcome.steps}: ${outcome.why} (relayed ${outcome.relayed}, unconfirmed ${outcome.unconfirmed})` +
            (outcome.refused === undefined
              ? ''
              : ` (refused: ${outcome.refused}${outcome.code === undefined ? '' : ` ${outcome.code}`})`)
    );
    return outcome;
  } catch (e) {
    log(`ended with an error: ${errorLine(e)}`);
    throw e;
  } finally {
    if (beat !== null) view.clearTimeout(beat);
  }
}
