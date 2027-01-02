/** The limits of an action's run, and how it is cut short. */
import {
  type ActEnded,
  type ActingChannel,
  type ActStop,
  MOST_ACT_HANDED_OVER
} from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';

import type { KeyringMarks } from '../keyring/keyring-marks.js';
import type { ActionDefinition, Held, StepEnd, StepStage, Words } from './definition.js';
import type { StepShown } from './step-words.js';

/** A signal aborted at Stop, and abortable on its own when the action ends or runs out of time. */
export const cutAtStop = (stop: AbortSignal): AbortController => {
  const cut = new AbortController();
  if (stop.aborted) cut.abort();
  else stop.addEventListener('abort', () => cut.abort(), { once: true });
  return cut;
};

/** Resolves when the action is cut short from outside a step: Stop, or its deadline, `left` milliseconds from now. */
export const cutFromOutside = (stop: AbortSignal, ended: AbortSignal, left: () => number): Promise<ActStop> =>
  new Promise<ActStop>((resolve) => {
    const late = setTimeout(() => resolve('out-of-time'), Math.max(0, left()));
    const stopped = (): void => {
      clearTimeout(late);
      resolve('stopped');
    };
    if (stop.aborted) stopped();
    else stop.addEventListener('abort', stopped, { once: true });
    ended.addEventListener('abort', () => clearTimeout(late), { once: true });
  });

/** The longest any action may run, whatever deadline the page wrote. */
export const MOST_ACT_MS = 30 * 60_000;
/** How long before the ask's deadline the wallet stops, so its answer reaches the page while the page still waits. */
export const DEADLINE_MARGIN_MS = 30_000;
/** How often the step running is said again, so the page keeps waiting while a step builds. */
export const HEARTBEAT_MS = 30_000;
/** How long the wallet waits for the page to answer one call, or say it kept the saved keys. */
export const PAGE_PATIENCE_MS = 3 * 60_000;
/** The longest the registry write owed after an action's steps may take before the action's end is answered. */
export const REGISTRY_WRITE_MS = 3 * 60_000;
/** The longest letting go of seats never taken, the last thing an action does, may hold the action's end back. */
export const LETTING_GO_MS = 20_000;

/** Where the action's lines go when its caller names nowhere: the console, in a development build with the console
 * report on (the test `error-sink.ts` arms itself on); nowhere otherwise. */
const actLogInDevelopment = (): ((line: string) => void) | undefined =>
  import.meta.env.DEV && import.meta.env.VITE_DEV_ERROR_SINK === '1'
    ? (line: string) => {
        console.warn(line);
      }
    : undefined;

/** The action's own log: `write`, or else the development console, each line naming the action; it never throws. */
export const actionLog = (write: ((line: string) => void) | undefined, action: string): ((line: string) => void) => {
  const to = write ?? actLogInDevelopment();
  return (line) => {
    if (to === undefined) return;
    try {
      to(`action ${action} in the wallet: ${line}`);
    } catch {
      /* a line that cannot be written never stops the action */
    }
  };
};

/** An error as one line, its kind and message and those of what caused it; never cut short here, so the console report can
 * still see a key in it. */
export const thrown = (e: unknown): string =>
  e instanceof Error
    ? `${e.name}: ${e.message}${e.cause === undefined ? '' : `, caused by ${thrown(e.cause)}`}`
    : String(e);

/** The opened wallet's parts, each read through `keys`, so a step reaches none once the action has ended. */
export const heldThrough = (keys: () => Held): Held =>
  Object.freeze({
    get identity() {
      return keys().identity;
    },
    get secret() {
      return keys().secret;
    },
    get wallet() {
      return keys().wallet;
    },
    get account() {
      return keys().account;
    }
  });

/** Why a step ended the action early. */
export class ActionStopped extends Error {
  readonly why: ActStop;
  constructor(why: ActStop) {
    super(`the action stopped: ${why}`);
    this.name = 'ActionStopped';
    this.why = why;
  }
}

/** Where a running action is, for its screen. */
export interface RunState {
  readonly step: number;
  readonly steps: number;
  /** How each step before this one ended, in order. */
  readonly passed: readonly StepEnd[];
  /** Whether proposing counts as this seat's approval; absent until a step has read the seat. */
  readonly proposingApproves?: boolean;
  /** What the step running now is doing, where it says. */
  readonly doing?: StepStage;
}

/** What the window shows of the steps: how each ended, whether proposing approves, and what the one running is doing. */
export interface SeenOfTheSteps {
  readonly passed: StepEnd[];
  proposingApproves?: boolean;
  doing?: StepStage | undefined;
  heldByAService?: number | null;
}

/** What may still land on a stop: every transaction this wallet sent, and each payment only a proving service could send,
 * with the window's mark of those; never nothing while a service holds a payment. */
export const mayLandOnAStop = (
  sent: number,
  { heldByAService: held }: SeenOfTheSteps
): { readonly count: number; readonly held: Pick<RunEnded, 'heldByAService'> } => {
  if (held === undefined || held === null) return { count: Math.min(sent, MOST_ACT_HANDED_OVER), held: {} };
  const count = Math.min(Math.max(1, sent + held), MOST_ACT_HANDED_OVER);
  return { count, held: { heldByAService: Math.max(0, count - sent) } };
};

/** What a question is about: what a step read, a fee from DUST after a hand-over, how an earlier deposit ended, or whether
 * a payment its service did not prove is proved on this device; `send` is a fee asked for with all that it sends. */
export type Asks = 'read' | 'fee' | 'send' | 'earlier' | 'prove-here';

export interface RunOf {
  readonly definition: ActionDefinition;
  readonly request: ActRequest;
  readonly channel: ActingChannel;
  readonly held: Held;
  /** Aborted when the person presses Stop. */
  readonly stop: AbortSignal;
  readonly now?: () => number;
  readonly watch?: (state: RunState) => void;
  /** Where the highest count of writes of each person's saved keys is kept; this wallet's own storage if not given. */
  readonly marks?: KeyringMarks;
  /** Where the wallet's own lines go: step numbers, title keys, stop reasons, counts and error messages only. Not
   * given, the development console with its report on (`actLogInDevelopment`), else nowhere. */
  readonly log?: (line: string) => void;
  /** Shows what a step read with the seat's keys: true on Confirm, false on Stop; `cut` takes the question down.
   * Without it a step that asks is stopped. `asks` says which question this is, so the window can title it. */
  readonly confirm?: (lines: readonly Words[], cut: AbortSignal, asks?: Asks) => Promise<boolean>;
}

/** How the action ended, as sent to the page, and its screen words, never sent. `abandoned`: a step still ran, cut off
 * from the keys but perhaps still finishing, so the screen does not say its work is over. */
export interface RunEnded {
  readonly ended: ActEnded;
  readonly says: Words | null;
  /** Further words the steps gave to show, in the order given: after `says` when done, and under why it stopped. */
  readonly more: readonly Words[];
  readonly abandoned: boolean;
  /** Set on a stop while a proving service holds a payment it could still send itself: how many of `unconfirmed` are of
   * payments this wallet has not sent. */
  readonly heldByAService?: number;
  /** Set on a stop by a no to a fee: how many of `unconfirmed` had gone through by then. */
  readonly went?: number;
  /** Set on a stop when the last transaction this wallet sent was one the network can never take. */
  readonly notTaken?: true;
  /** Its steps, each as it was left. */
  readonly listed: readonly StepShown[];
}

export type Raced =
  | { readonly of: 'ran' }
  | { readonly of: 'failed'; readonly error: unknown }
  | { readonly of: 'cut'; readonly why: ActStop };
