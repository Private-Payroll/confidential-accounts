/** The screen's way to the wallet's worker: one worker for the open wallet, each ask answered or told why it will not be. */
import type { MoneyKeys } from 'midnight-identity/keys/derivation';
import type { SavedStateKey } from 'midnight-identity/store';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import { type HeardWorker, saysKind, startedWorker, type WorkerFailure } from 'vaults-web-shared/started-worker.js';

import { NETWORK } from '../config.js';
import { acrossAs, type CrossedError, isMadeAgain, madeAgain } from './errors-across.js';
import type { OpenSends } from './send-record.js';
import type {
  AskName,
  AskOf,
  FromTheWorker,
  QuestionName,
  QuestionOf,
  ToTheWorker,
  WalletAsks,
  WalletQuestions,
  Word
} from './wallet-asks.js';

/** The part of a worker this needs. */
export interface WalletWorkerLike extends HeardWorker {
  postMessage(message: object): void;
}

/** The worker ended before it answered. */
export class WalletWorkerGone extends Error {
  /** Whether the screen had said yes to what this ask would send: it may then have left. Without it this wallet sent nothing. */
  readonly yesGiven: boolean;
  constructor(why: string, yesGiven: boolean, options?: ErrorOptions) {
    super(why, options);
    this.name = 'WalletWorkerGone';
    this.yesGiven = yesGiven;
  }
}

/** Whose wallet the worker opens, and where its accounts' money keys are read from. */
interface WalletToOpen {
  readonly walletId: string;
  readonly savedStateKey: SavedStateKey;
  readonly moneyAt: (account: number) => MoneyKeys;
  /** Where its payments still open left from, read as a worker starts and when told that they changed. */
  readonly openSends?: () => OpenSends;
  /** The end of the worker before this one, which this one waits for: what that saves last is what this opens from. */
  readonly startsAfter?: Promise<void>;
}

/** One ask under way. */
export interface Asked<K extends AskName> {
  readonly answer: Promise<WalletAsks[K]['answer']>;
  /** Says a word of it, kept until the worker listens. */
  readonly say: (word: Word) => void;
  /** Wants no more of its news. The answer still comes. */
  readonly letGo: () => void;
}

type Answers = {
  readonly [Q in QuestionName]?: (asks: WalletQuestions[Q]['asks']) => Promise<WalletQuestions[Q]['answer']>;
};

/** What the asker does with what comes back. A question it has no answer for is refused. */
export interface Asker<K extends AskName> {
  readonly news?: (news: WalletAsks[K]['news']) => void;
  readonly questions?: Answers;
  /** Looked at before a yes and again as it is given: false when the asker no longer wants it to leave. */
  readonly stillWanted?: () => boolean;
}

export interface WalletWorker {
  readonly ask: <K extends AskName>(name: K, what: WalletAsks[K]['ask'], asker?: Asker<K>) => Asked<K>;
  /** Told when a payment was made or has ended. */
  readonly openSendsChanged: () => void;
  /** Ends the pretend chain of this name, if it runs. */
  readonly endPretend: (name: string) => void;
  /** Has it give back what has not left, save and stop, and ends it once `stopsWithinMs` have passed. It answers when nothing
   * more will be written down for an ask. */
  readonly stop: () => Promise<void>;
}

/** How long the worker has to say it is listening, and how long to stop when it is told to. */
const WORKER_LIMITS = { startsWithinMs: 60_000, stopsWithinMs: 5_000 } as const;

const startTheWorker = (): WalletWorkerLike =>
  new Worker(new URL('./wallet-worker-entry.ts', import.meta.url), { type: 'module' });

/** Every message from the worker except the one that says it is ready. */
const isFromTheWorker = (data: unknown): data is Exclude<FromTheWorker, { kind: 'ready' }> =>
  typeof data === 'object' && data !== null && 'kind' in data;

/** What happened to the worker, for each way it fails. */
const WHAT_HAPPENED: Readonly<Record<WorkerFailure['how'], (said: string, startsWithinMs: number) => string>> = {
  'did-not-start': (_said, ms) => `the wallet's own part did not start within ${ms / 1000} seconds`,
  stopped: (said) => `the wallet's own part stopped (${said === '' ? 'it did not load' : said})`,
  unreadable: () => "the wallet's own part could not read what it was sent"
};

/** Methods, so that an asker of one kind stands among those of every kind: only its own ask's words reach it. */
interface Waiting {
  news(news: WalletAsks[AskName]['news']): void;
  answer(answer: WalletAsks[AskName]['answer']): void;
  fail(why: unknown): void;
  asked(question: QuestionOf<QuestionName>): Promise<WalletQuestions[QuestionName]['answer']>;
  mayLeave(): boolean;
  yesGiven: boolean;
  /**
   * True from the question whether the send may leave until the answer is no. One yes is given for one ask, and is used
   * once.
   */
  leaving: boolean;
}

/** One worker, from its start to its end. */
class Started {
  readonly worker: WalletWorkerLike;
  /** Resolves once it listens: a worker drops what arrives while it loads. */
  readonly ready: Promise<void>;
  listens = false;
  /** Resolves once it has said that it stopped, or was ended. */
  readonly stopped: Promise<void>;
  readonly waiting = new Map<number, Waiting>();
  /** The accounts whose keys it holds. */
  readonly given = new Set<number>();
  /** What an asker threw as it answered a question, by that question's number. */
  readonly #thrown = new Map<number, unknown>();
  /** The questions being answered, among them the records being written. */
  readonly #answering: Set<Promise<void>>;
  #hasStopped!: () => void;
  readonly #end: (why: Error) => void;
  readonly #ended: (which: Started) => void;
  #over = false;

  constructor(
    worker: WalletWorkerLike,
    first: () => void,
    startsWithinMs: number,
    ended: (which: Started) => void,
    answering: Set<Promise<void>>
  ) {
    this.worker = worker;
    this.#ended = ended;
    this.#answering = answering;
    this.stopped = new Promise((resolve) => {
      this.#hasStopped = resolve;
    });
    const { ready, end } = startedWorker(worker, {
      isReady: saysKind('ready'),
      startsWithinMs,
      listens: () => {
        this.listens = true;
        first();
      },
      heard: (data) => {
        if (isFromTheWorker(data)) this.#heard(data);
      },
      failed: ({ how, said }) => {
        const why = WHAT_HAPPENED[how](said, startsWithinMs);
        /* Each ask waiting is judged here by its own yes; the start alone is refused as one that sent nothing. */
        this.end(why);
        return new WalletWorkerGone(why, false);
      }
    });
    this.ready = ready;
    this.#end = end;
  }

  get over(): boolean {
    return this.#over;
  }

  post<K extends AskName>(message: Exclude<ToTheWorker, { kind: 'ask' }> | AskOf<K>): void {
    this.worker.postMessage(message);
  }

  /** Ends it now, once: nothing more leaves by it, and every ask still waiting is told so. */
  end(why: string): void {
    if (this.#over) return;
    this.#over = true;
    this.#ended(this);
    this.#end(new WalletWorkerGone(why, false));
    for (const { fail, yesGiven } of this.waiting.values()) fail(new WalletWorkerGone(why, yesGiven));
    this.waiting.clear();
    this.#hasStopped();
  }

  #heard(word: Exclude<FromTheWorker, { kind: 'ready' }>): void {
    if (word.kind === 'stopped') {
      this.#hasStopped();
      return;
    }
    if (word.kind === 'question') {
      const answering = this.#replied(word).finally(() => this.#answering.delete(answering));
      this.#answering.add(answering);
      return;
    }
    const asker = this.waiting.get(word.id);
    if (word.kind === 'news') {
      asker?.news(word.news);
      return;
    }
    this.waiting.delete(word.id);
    if (word.kind === 'answer') asker?.answer(word.answer);
    else asker?.fail(this.#whyItFailed(word.error, asker.yesGiven));
  }

  /** After a yes, an error nobody here knows says nothing of whether it left. */
  #whyItFailed(error: CrossedError, yesGiven: boolean): unknown {
    /* What an asker's own answer threw comes back to it as it was. */
    const { thrownHere } = error;
    if (thrownHere !== undefined && this.#thrown.has(thrownHere)) return this.#thrown.get(thrownHere);
    const cause = madeAgain(error);
    return yesGiven && !isMadeAgain(error) ? new WalletWorkerGone(error.message, true, { cause }) : cause;
  }

  /** Answers one question. A yes to `leave` is given in the same step as the last look, and what was put on record for a
   * no is taken back. */
  async #replied(word: QuestionOf<QuestionName>): Promise<void> {
    const { question } = word;
    const saidNo = (error: CrossedError): void => {
      if (!this.#over) this.post({ kind: 'refused', question, error });
    };
    const refused = (why: unknown): void => {
      this.#thrown.set(question, why);
      saidNo({ ...acrossAs(why), thrownHere: question });
    };
    const asker = this.waiting.get(word.id);
    if (asker === undefined) return refused(new Error('nobody asks for this any more'));
    const isLeave = word.name === 'leave';
    /*
     * This refusal is not stored as thrown here. The first yes may already have let the send leave, so the ask is
     * judged by that yes.
     */
    if (isLeave && asker.leaving) return saidNo(acrossAs(new Error('this was already asked, and a yes is used once')));
    const mayLeave = (): boolean => !this.#over && this.waiting.get(word.id) === asker && asker.mayLeave();
    if (isLeave) asker.leaving = true;
    try {
      if (isLeave && !mayLeave()) throw new Error('this may not leave');
      const answer = await asker.asked(word);
      if (isLeave && !mayLeave()) {
        await asker.asked({ ...word, name: 'not-left', asks: null });
        throw new Error('this may not leave');
      }
      if (isLeave) asker.yesGiven = true;
      if (word.name === 'not-left') {
        asker.yesGiven = false;
        asker.leaving = false;
      }
      if (!this.#over) this.post({ kind: 'reply', question, answer });
    } catch (why) {
      if (isLeave) asker.leaving = false;
      refused(why);
    }
  }
}

/** Has the asker answer one question. */
async function answeredBy<Q extends QuestionName>(
  questions: Answers,
  { name, asks }: { readonly name: Q; readonly asks: WalletQuestions[Q]['asks'] }
): Promise<WalletQuestions[Q]['answer']> {
  const answer = questions[name];
  if (answer === undefined) throw new Error(`this ask answers no question of the kind ${name}`);
  return answer(asks);
}

/**
 * The worker of the open wallet, started at the first ask. One that fails ends every ask waiting on it, and the next ask
 * starts another; no ask is ended for the time it takes. `spawn` lets a test answer.
 */
export function walletWorker(
  wallet: WalletToOpen,
  spawn: () => WalletWorkerLike = startTheWorker,
  limits: { readonly startsWithinMs: number; readonly stopsWithinMs: number } = WORKER_LIMITS
): WalletWorker {
  const { walletId, savedStateKey } = wallet;
  const answering = new Set<Promise<void>>();
  let running: Started | null = null;
  let closed = false;
  let next = 1;

  const openSendsChanged = (): void => {
    if (wallet.openSends !== undefined && running?.listens === true)
      running.post({ kind: 'open-sends', from: wallet.openSends() });
  };

  const started = (): Started => {
    if (closed) throw new WalletWorkerGone('this wallet was closed', false);
    running ??= new Started(
      spawn(),
      () => {
        running?.post({ kind: 'open', walletId, network: NETWORK, savedStateKey });
        openSendsChanged();
      },
      limits.startsWithinMs,
      (which) => {
        /* One that ends late says nothing of the one started after it. */
        if (running === which) running = null;
      },
      answering
    );
    return running;
  };

  const ask = <K extends AskName>(name: K, what: WalletAsks[K]['ask'], asker: Asker<K> = {}): Asked<K> => {
    const id = next;
    next += 1;
    const said: Word[] = [];
    let post = (word: Word): void => {
      said.push(word);
    };
    const say = (word: Word): void => post(word);
    const answer = (async () => {
      if (wallet.startsAfter !== undefined) await wallet.startsAfter;
      const its = started();
      await its.ready;
      if (its.over) throw new WalletWorkerGone('it ended as it was asked', false);
      /* Reading a saved balance needs only public keys, so no secret keys are posted for it. */
      const account = 'account' in what && !('keys' in what) ? what.account : null;
      if (account !== null && !its.given.has(account)) {
        its.post({ kind: 'account', account, money: wallet.moneyAt(account) });
        its.given.add(account);
      }
      return new Promise<WalletAsks[K]['answer']>((resolve, reject) => {
        its.waiting.set(id, {
          news: (news: WalletAsks[K]['news']) => asker.news?.(news),
          answer: resolve,
          fail: reject,
          asked: (question) => answeredBy(asker.questions ?? {}, question),
          mayLeave: () => !closed && (asker.stillWanted?.() ?? true),
          yesGiven: false,
          leaving: false
        });
        const message: AskOf<K> = { kind: 'ask', id, ask: name, what };
        its.post(message);
        post = (word) => {
          if (its.waiting.has(id)) its.post({ kind: 'said', id, word });
        };
        said.forEach(post);
      });
    })();
    return { answer, say, letGo: () => say('let-go') };
  };

  const endPretend = (name: string): void => {
    const its = running;
    its?.ready.then(
      () => its.post({ kind: 'end-pretend', name }),
      () => {
        /* It never listened, so no pretend chain runs in it. */
      }
    );
  };

  const stop = async (): Promise<void> => {
    closed = true;
    const its = running;
    its?.ready.then(
      () => its.post({ kind: 'stop' }),
      () => {
        /* It never listened, and was ended. */
      }
    );
    const allAnswered = Promise.resolve(its?.stopped).then(() => Promise.all(answering));
    await withinItsTime(allAnswered, limits.stopsWithinMs, () => undefined);
    its?.end('this wallet was closed');
  };

  return { ask, openSendsChanged, endPretend, stop };
}
