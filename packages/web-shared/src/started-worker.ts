/** Starts hearing a worker: until it says that it listens, once it does, and the first time it fails. */

/** The part of a worker this needs. */
export interface HeardWorker {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error' | 'messageerror', listener: (event: { message?: string }) => void): void;
  terminate?(): void;
}

/** How a worker failed, and whether whoever waited had been let through to it. What was asked of it is for the one who asked to judge. */
export interface WorkerFailure {
  readonly how: 'did-not-start' | 'stopped' | 'unreadable';
  readonly listened: boolean;
  /** What the browser said of it, if anything. */
  readonly said: string;
}

/** What the starter of a worker does with what it hears. */
interface WorkerHearing {
  readonly isReady: (data: unknown) => boolean;
  readonly startsWithinMs: number;
  /** Told in the step in which the worker says that it listens, before anyone waiting for `ready`. */
  readonly listens?: () => void;
  /** Handed every other message, from when the worker listens. */
  readonly heard: (data: unknown) => void;
  /** Told of the first failure, once; what it answers is what `ready` is refused with. */
  readonly failed: (failure: WorkerFailure) => Error;
}

/** A worker being heard. */
interface StartedWorker {
  /** Resolves once the worker listens: it drops what is posted to it while it loads. */
  readonly ready: Promise<void>;
  /** Ends the worker and hears it no more, its failures included; `ready` is refused with `why` if it never listened. */
  readonly end: (why: Error) => void;
}

/** Hears `worker` from its start to its first failure, after which it is ended. Nothing here says whether what it was
 * asked had been sent: only the one who asked knows that. */
export const startedWorker = (worker: HeardWorker, hearing: WorkerHearing): StartedWorker => {
  let resolve!: () => void;
  let reject!: (why: Error) => void;
  const ready = new Promise<void>((listens, refused) => {
    resolve = listens;
    reject = refused;
  });
  ready.catch(() => {
    /* Whoever waits for it is told. */
  });
  let listened = false;
  let over = false;
  let stopWaiting = (): void => undefined;
  const end = (why: Error): void => {
    if (over) return;
    over = true;
    stopWaiting();
    reject(why);
    try {
      worker.terminate?.();
    } catch {
      /* It is not heard again either way. */
    }
  };
  const fail = (how: WorkerFailure['how'], said = ''): void => {
    if (!over) end(hearing.failed({ how, listened, said }));
  };
  const starting = setTimeout(() => fail('did-not-start'), hearing.startsWithinMs);
  stopWaiting = () => clearTimeout(starting);
  worker.addEventListener('message', ({ data }) => {
    if (over) return;
    if (!hearing.isReady(data)) {
      if (listened) hearing.heard(data);
      return;
    }
    if (listened) return;
    listened = true;
    try {
      hearing.listens?.();
    } catch (e) {
      /* Nobody who waited was let through, so it is told as one that never listened. */
      listened = false;
      fail('stopped', e instanceof Error ? e.message : String(e));
      return;
    }
    stopWaiting();
    resolve();
  });
  worker.addEventListener('error', ({ message }) => fail('stopped', message));
  worker.addEventListener('messageerror', () => fail('unreadable'));
  return { ready, end };
};

/** Whether a message is the word `kind`, as each worker here says that it listens. */
export const saysKind =
  (kind: string) =>
  (data: unknown): boolean =>
    typeof data === 'object' && data !== null && 'kind' in data && data.kind === kind;
