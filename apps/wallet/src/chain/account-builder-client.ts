/** The wallet's way to its own account builder, the worker that builds and proves a company account's calls: a failure it
 * reports is thrown with its words, and one that never answers is ended. */
import { type HeardWorker, saysKind, startedWorker, type WorkerFailure } from 'vaults-web-shared/started-worker.js';

import type { AccountBuilderAnswer, AccountBuilderAsk } from './account-builder.js';

/** Asks of the builder, without the id the client gives each. */
export type AskOfTheBuilder = AccountBuilderAsk extends infer A
  ? A extends { readonly id: number }
    ? Omit<A, 'id'>
    : never
  : never;

/** The builder's answer to an ask of kind `K`. */
export type AnswerTo<K> =
  Extract<AccountBuilderAnswer, { ok: true }> extends infer X
    ? X extends { readonly ask: infer Q }
      ? K extends Q
        ? X
        : never
      : never
    : never;

/** What an action calls to have the builder build one thing. */
export type AccountBuilding = <A extends AskOfTheBuilder>(ask: A) => Promise<AnswerTo<A['ask']>>;

/** The part of a worker this needs. */
export interface BuilderWorkerLike extends HeardWorker {
  postMessage(message: unknown): void;
}

/** How long the builder has to say it is listening: it loads the contract's code and the ledger first, which takes about a second. */
export const BUILDER_STARTS_WITHIN_MS = 60_000;

/** How long the builder has to answer an ask that proves nothing, each built in about a second; an ask that proves is bounded by the prover's own ceiling. */
export const BUILDER_ANSWERS_WITHIN_MS = 2 * 60_000;

/** The asks that prove nothing, and so are answered within `BUILDER_ANSWERS_WITHIN_MS`. */
const PROVES_NOTHING: ReadonlySet<string> = new Set([
  'account-deploy',
  'finished-creation',
  'creation-again',
  'founding-seal-standing',
  'registry-values'
]);

const seconds = (ms: number): number => Math.round(ms / 1000);

/** What a person is told happened, for each way the builder fails. */
const WHAT_HAPPENED: Readonly<Record<WorkerFailure['how'], (said: string, startsWithinMs: number) => string>> = {
  'did-not-start': (_said, ms) => `did not start within ${seconds(ms)} seconds`,
  stopped: (said) => `stopped (${said === '' ? 'it failed to load' : said})`,
  unreadable: () => 'could not read what it was sent'
};

const isAnAnswer = (data: unknown): data is AccountBuilderAnswer =>
  typeof data === 'object' && data !== null && 'id' in data && typeof data.id === 'number' && 'ok' in data;

const isAnswerTo = <A extends AskOfTheBuilder>(
  answer: Extract<AccountBuilderAnswer, { ok: true }>,
  ask: A
): answer is AnswerTo<A['ask']> => answer.ask === ask.ask;

const startTheWorker = (): BuilderWorkerLike =>
  new Worker(new URL('./account-builder-worker.ts', import.meta.url), {
    type: 'module'
  });

/** One builder, started once and asked in turn, an ask posted only once it says it is listening since a worker drops a message that arrives while it loads.
 * A builder that fails, does not start or does not answer in time ends every ask waiting on it with an error saying so, and the next ask starts a new one; `spawn` lets a test answer. */
export function accountBuilding(
  spawn: () => BuilderWorkerLike = startTheWorker,
  limits: { readonly startsWithinMs: number; readonly answersWithinMs: number } = {
    startsWithinMs: BUILDER_STARTS_WITHIN_MS,
    answersWithinMs: BUILDER_ANSWERS_WITHIN_MS
  }
): AccountBuilding {
  interface Started {
    readonly worker: BuilderWorkerLike;
    readonly ready: Promise<void>;
    readonly end: (why: Error) => void;
  }
  let started: Started | null = null;
  let next = 1;
  const waiting = new Map<number, { resolve: (answer: AccountBuilderAnswer) => void; reject: (e: Error) => void }>();

  /* Ends this builder: every ask waiting on it is refused with `why`, and the next ask starts another. */
  const giveUp = (of: BuilderWorkerLike, why: string): void => {
    if (started?.worker !== of) return;
    const { end } = started;
    started = null;
    end(new Error(why));
    for (const [id, w] of [...waiting]) {
      waiting.delete(id);
      w.reject(new Error(why));
    }
  };

  const theWorker = (): Started => {
    if (started !== null) return started;
    const worker = spawn();
    const { ready, end } = startedWorker(worker, {
      isReady: saysKind('account-builder-ready'),
      startsWithinMs: limits.startsWithinMs,
      heard: (data) => {
        if (!isAnAnswer(data)) return;
        const done = waiting.get(data.id);
        waiting.delete(data.id);
        done?.resolve(data);
      },
      failed: ({ how, said }) => {
        const why =
          `the wallet's account builder ${WHAT_HAPPENED[how](said, limits.startsWithinMs)}, ` +
          'so nothing was built or sent. Close this window and press again.';
        giveUp(worker, why);
        return new Error(why);
      }
    });
    started = { worker, ready, end };
    return started;
  };

  const building: AccountBuilding = async (ask) => {
    const id = next;
    next += 1;
    const builder = theWorker();
    await builder.ready;
    const answer = await new Promise<AccountBuilderAnswer>((resolve, reject) => {
      const deadline = PROVES_NOTHING.has(ask.ask)
        ? setTimeout(
            () =>
              giveUp(
                builder.worker,
                `the wallet's account builder did not answer within ${seconds(limits.answersWithinMs)} seconds, ` +
                  'so nothing was built or sent. Close this window and press again.'
              ),
            limits.answersWithinMs
          )
        : null;
      const settled = (): void => {
        if (deadline !== null) clearTimeout(deadline);
      };
      waiting.set(id, {
        resolve: (a) => {
          settled();
          resolve(a);
        },
        reject: (e) => {
          settled();
          reject(e);
        }
      });
      builder.worker.postMessage({ ...ask, id });
    });
    if (answer.ok === false) throw new Error(answer.error);
    if (!isAnswerTo(answer, ask))
      throw new Error("the wallet's account builder answered another ask than the one it was given.");
    return answer;
  };
  return building;
}
