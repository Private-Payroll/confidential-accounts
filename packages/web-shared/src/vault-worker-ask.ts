/** One ask to a vault worker: posted once the worker is ready, matched to its answer by id, and answered or failed with a
 * reason inside its time limit; a worker that stops is replaced on the next ask. */
import { PROOF_CEILING_MS } from './proof-ceiling.js';
import { ReadRanOutOfTime, SERVICE_READ_BOUND_MS } from './read-bound.js';
import { FAILED_BECAUSE, VaultAskFailed, type VaultAskFailure } from './vault-ask-failed.js';
import type { VaultAnswer, VaultAsk, VaultRequest } from './vault-worker-wire.js';

/** A worker the page started itself, which it can hear stop and can stop. */
export interface VaultWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error' | 'messageerror', listener: (event: { message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  terminate(): void;
}

/** One proof the worker is working out now: the ask it belongs to, its circuit when it names one, and how long it has run. */
export interface ProofInProgress {
  readonly ask: string;
  readonly circuit: string | null;
  readonly startedAt: number;
  readonly elapsedMs: number;
}

const START_MS = 30_000;

/**
 * The asks that only read the network and send nothing: each is held to SERVICE_READ_BOUND_MS from when the worker
 * says it has started it, its code loaded. Every other ask may be a send or a proof and is never cut short.
 */
export const CHAIN_READS: ReadonlySet<string> = new Set([
  'vault-as-deployed',
  'vault-on-chain',
  'vaults-on-chain',
  'chain-at-one-block',
  'events-of',
  'created-by',
  'vault-call-on-chain',
  'anchors-on-chain',
  'rounds-on-chain',
  'paid-leaves',
  'runs-outrun',
  'invited-seats',
  'account-call-chain',
  'account-presence',
  'secret-set-at',
  'account-committee',
  'contract-authority'
]);

/** Whether a message from the worker is an answer: it carries the ask's number and whether it was answered. */
const isAnswer = (data: object): data is VaultAnswer =>
  'id' in data && typeof data.id === 'number' && 'ok' in data && typeof data.ok === 'boolean';

/** Whether an answer answers the ask `ask`: answered, and for that ask. */
export const answers = <A extends VaultAsk['ask']>(a: VaultAnswer, ask: A): a is Extract<VaultAnswer, { ask: A }> =>
  a.ok && a.ask === ask;

/** What the worker says when its code is loaded and it starts on an ask: a read's time limit starts here. */
export const ASK_STARTED = 'vault-ask-started';

/** What `askOver` is handed to reach a worker: one that is ready, posting what it is given and stopped on a failure. */
export interface Reached {
  post(message: unknown): void;
  stop(): void;
}
type Reach = (
  hear: (data: unknown) => void,
  stopped: (reason: 'stopped' | 'unreadable-answer') => void
) => Promise<Reached>;

/**
 * Every ask answers or fails with a reason inside the time limit, counted from the later of its posting and the worker's
 * last word about work in progress; a failure stops the worker and fails every ask waiting, and a read is bounded too.
 */
export function askOver(reach: Reach, network: string, now: () => number) {
  let next = 1;
  let generation = 0;
  let current: { readonly at: number; readonly reached: Reached } | null = null;
  let reaching: Promise<{ readonly at: number; readonly reached: Reached }> | null = null;
  let lastWord = now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const waiting = new Map<
    number,
    { ask: string; postedAt: number; resolve: (a: VaultAnswer) => void; reject: (e: Error) => void }
  >();
  const proofs = new Map<number, { ask: string; circuit: string | null; startedAt: number }>();
  const readStarts = new Map<number, () => void>();

  const failAll = (at: number, reason: Exclude<VaultAskFailure, 'answered'>): void => {
    if (at !== generation) return;
    generation += 1;
    const was = current;
    current = null;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const failed = [...waiting.values()];
    waiting.clear();
    readStarts.clear();
    proofs.clear();
    try {
      was?.reached.stop();
    } catch {
      /* a worker that cannot be stopped is not heard again either way */
    }
    for (const w of failed) w.reject(new VaultAskFailed(w.ask, reason, FAILED_BECAUSE[reason]));
  };
  const arm = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (waiting.size === 0) return;
    let earliest = Infinity;
    for (const w of waiting.values()) earliest = Math.min(earliest, Math.max(w.postedAt, lastWord));
    const at = generation;
    timer = setTimeout(
      () => {
        timer = null;
        const t = now();
        const late = [...waiting.values()].some((w) => t - Math.max(w.postedAt, lastWord) >= PROOF_CEILING_MS);
        if (late) failAll(at, 'took-too-long');
        else arm();
      },
      Math.max(0, earliest + PROOF_CEILING_MS - now())
    );
  };
  const hearFor =
    (at: number) =>
    (data: unknown): void => {
      if (at !== generation || typeof data !== 'object' || data === null) return;
      const m = data as {
        kind?: unknown;
        id?: unknown;
        ok?: unknown;
        ask?: unknown;
        circuit?: unknown;
        state?: unknown;
        started?: unknown;
      };
      if (m.ok === undefined && m.kind === ASK_STARTED) {
        if (typeof m.started === 'number') {
          readStarts.get(m.started)?.();
          readStarts.delete(m.started);
        }
        return;
      }
      if (m.ok === undefined) {
        lastWord = now();
        if (m.kind === 'vault-proof' && typeof m.id === 'number') {
          if (m.state === 'started') {
            proofs.set(m.id, {
              ask: String(m.ask),
              circuit: typeof m.circuit === 'string' ? m.circuit : null,
              startedAt: lastWord
            });
          } else proofs.delete(m.id);
        }
        arm();
        return;
      }
      if (!isAnswer(data)) return;
      const w = waiting.get(data.id);
      if (w === undefined) return;
      waiting.delete(data.id);
      proofs.delete(data.id);
      w.resolve(data);
      arm();
    };
  const reached = (): Promise<{ readonly at: number; readonly reached: Reached }> => {
    if (current !== null) return Promise.resolve(current);
    if (reaching !== null) return reaching;
    const at = generation;
    reaching = reach(hearFor(at), (reason) => failAll(at, reason)).then(
      (r) => {
        reaching = null;
        if (at !== generation) {
          r.stop();
          throw new Error('the worker stopped while it started.');
        }
        lastWord = now();
        current = { at, reached: r };
        return current;
      },
      (e: unknown) => {
        reaching = null;
        throw e;
      }
    );
    return reaching;
  };
  const ask = async <A extends VaultAsk['ask']>(request: VaultRequest & { ask: A }) => {
    let live: { readonly at: number; readonly reached: Reached };
    try {
      live = await reached();
    } catch (e) {
      const why =
        typeof e === 'object' && e !== null && 'message' in e && typeof e.message === 'string' ? e.message : undefined;
      throw new VaultAskFailed(request.ask, 'did-not-start', why ?? FAILED_BECAUSE['did-not-start']);
    }
    const id = next;
    next += 1;
    const answered = new Promise<VaultAnswer>((resolve, reject) => {
      waiting.set(id, { ask: request.ask, postedAt: now(), resolve, reject });
    });
    const read = CHAIN_READS.has(request.ask);
    let readTimer: ReturnType<typeof setTimeout> | undefined;
    const outOfTime = new Promise<never>((_, refuse) => {
      if (!read) return;
      readStarts.set(id, () => {
        readTimer = setTimeout(() => {
          waiting.delete(id);
          proofs.delete(id);
          arm();
          refuse(new ReadRanOutOfTime(`The network (${request.ask})`));
        }, SERVICE_READ_BOUND_MS);
      });
    });
    try {
      live.reached.post({ ...request, id, network });
    } catch (e) {
      waiting.delete(id);
      readStarts.delete(id);
      throw e;
    }
    arm();
    let a: VaultAnswer;
    if (read) {
      try {
        a = await Promise.race([answered, outOfTime]);
      } finally {
        clearTimeout(readTimer);
        readStarts.delete(id);
      }
    } else {
      a = await answered;
    }
    if (a.ok !== true) {
      const refused = a;
      throw new VaultAskFailed(request.ask, 'answered', refused.error, {
        ...(typeof refused.name === 'string' ? { name: refused.name } : {}),
        ...(typeof refused.kind === 'string' ? { kind: refused.kind } : {}),
        ...(refused.nothingWasSent === true ? { nothingWasSent: true as const } : {})
      });
    }
    if (!answers(a, request.ask)) throw new Error('the vault worker answered a different question.');
    return a;
  };
  const proofsInProgress = (): readonly ProofInProgress[] => {
    const t = now();
    return [...proofs.values()].map((p) => ({ ...p, elapsedMs: t - p.startedAt }));
  };
  return { ask, proofsInProgress, opened: () => reached().then(() => undefined) };
}

/** Starts a worker only when an ask needs one, waiting thirty seconds for it to say it is ready. */
export const reachOver =
  (start: () => VaultWorkerLike): Reach =>
  (hear, stopped) =>
    new Promise<Reached>((resolve, reject) => {
      const worker = start();
      let ready = false;
      const timer = setTimeout(() => {
        try {
          worker.terminate();
        } catch {
          /* it is not heard again either way */
        }
        reject(new Error(FAILED_BECAUSE['did-not-start']));
      }, START_MS);
      worker.addEventListener('message', (event) => {
        if (!ready) {
          const said: unknown = event.data;
          if (typeof said !== 'object' || said === null || !('kind' in said) || said.kind !== 'vault-worker-ready')
            return;
          ready = true;
          clearTimeout(timer);
          resolve({ post: (m) => worker.postMessage(m), stop: () => worker.terminate() });
          return;
        }
        hear(event.data);
      });
      const ended = (reason: 'stopped' | 'unreadable-answer') => () => {
        if (ready) {
          stopped(reason);
          return;
        }
        clearTimeout(timer);
        try {
          worker.terminate();
        } catch {
          /* it is not heard again either way */
        }
        reject(new Error('the part of this page that builds vault transactions stopped before it started.'));
      };
      worker.addEventListener('error', ended('stopped'));
      worker.addEventListener('messageerror', ended('unreadable-answer'));
    });
