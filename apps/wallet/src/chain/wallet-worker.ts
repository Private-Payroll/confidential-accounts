/** The worker's side of the open wallet. It holds the running wallets and answers what the screen's side asks. */
import type { MoneyKeys } from 'midnight-identity/keys/derivation';
import { openWalletCache, whenForgotten } from 'midnight-identity/store';
import { config } from 'rxjs';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

import { NETWORK } from '../config.js';
import { nameOf } from '../lib/failure-text.js';
import { balancesTold, savedFigures } from './balances-told.js';
import { acrossAs, madeAgain } from './errors-across.js';
import { finishedCallSent } from './finished-call-sent.js';
import type { WalletDoors } from './opened-wallet.js';
import { depositPaid, nightTurned, ownFeePaid } from './paid-in-the-worker.js';
import { paymentMade, pretendChains } from './payment-in-the-worker.js';
import {
  forgetRunning,
  type OpenWallet,
  type RunningWallet,
  runningWallet,
  stopEveryWallet
} from './running-wallet.js';
import type { OpenSends } from './send-record.js';
import { followsSends } from './sends-followed.js';
import { liveChain } from './the-live-chain.js';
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
import { lookedAtOnceMore } from './what-became-of-a-send.js';

/** The part of a worker's scope this needs. */
export interface WorkerScopeLike {
  postMessage(message: object): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
}

/** Asks the screen's side, which answers no by refusing, and has answered no once it has ended. */
export type AskTheScreen = <Q extends QuestionName>(
  name: Q,
  asks: WalletQuestions[Q]['asks']
) => Promise<WalletQuestions[Q]['answer']>;

/** What one ask is answered with. */
export interface Answering<K extends AskName> {
  readonly tell: (news: WalletAsks[K]['news']) => void;
  readonly askTheScreen: AskTheScreen;
  /** Listens for what the person says of this ask. Words said before it began to listen are given to it first. */
  readonly hear: (listener: (word: Word) => void) => void;
  readonly identity: OpenWallet;
  /** The wallet that runs for an account, which the ask then holds and releases. */
  readonly wallet: (account: number) => Promise<RunningWallet>;
}

interface Asker {
  readonly said: Word[];
  listener: ((word: Word) => void) | null;
}

interface Asking {
  answer(answer: WalletQuestions[QuestionName]['answer']): void;
  refuse(why: Error): void;
}

/**
 * How long the asks get to end after every wallet has stopped, in milliseconds. A proof still being made is not waited
 * for; it ends with the worker.
 */
const ASKS_END_WITHIN_MS = 250;

const CLOSED = 'this wallet was closed';

const isFromTheScreen = (data: unknown): data is ToTheWorker =>
  typeof data === 'object' && data !== null && 'kind' in data;

/** Starts the wallet's side in a worker, and says it is ready once it listens, so that no ask is dropped. */
export function startWalletWorker(
  scope: WorkerScopeLike,
  doors: WalletDoors & Required<Pick<WalletDoors, 'proving'>>,
  openCache: () => ReturnType<typeof openWalletCache> = openWalletCache
): void {
  /*
   * The wallet library leaves some failures of its own parts unhandled. Unhandled, one would end this worker and every
   * other ask with it. The running wallet learns of the failure separately, and ends.
   */
  config.onUnhandledError = (cause) => console.warn('A part of a running wallet failed.', nameOf(cause));
  const post = <Q extends QuestionName>(message: Exclude<FromTheWorker, { kind: 'question' }> | QuestionOf<Q>): void =>
    scope.postMessage(message);
  const cache = openCache();
  const money = new Map<number, MoneyKeys>();
  const askers = new Map<number, Asker & { readonly done: Promise<void> }>();
  const questions = new Map<number, Asking>();
  const pretend = pretendChains();
  let lastQuestion = 0;
  let openSends: OpenSends = new Map();
  let open: OpenWallet | null = null;
  let isGone = false;
  let isStopping = false;
  let stopHearing = (): void => undefined;

  const opened = ({ walletId, network, savedStateKey }: Extract<ToTheWorker, { kind: 'open' }>): void => {
    if (network !== NETWORK) return;
    open = {
      walletId,
      savedStateKey,
      cache: cache.of(walletId),
      lookFrom: (account) => openSends.get(account) ?? null,
      moneyAt: (account) => {
        const keys = money.get(account);
        if (keys === undefined) throw new Error(`the wallet was not given the keys of account ${account}`);
        return keys;
      }
    };
    stopHearing = whenForgotten((id) => {
      if (id !== walletId) return;
      isGone = true;
      void forgetRunning(id, cache);
    });
  };

  const ofAsk =
    (id: number): AskTheScreen =>
    <Q extends QuestionName>(name: Q, asks: WalletQuestions[Q]['asks']) =>
      new Promise<WalletQuestions[Q]['answer']>((resolve, reject) => {
        if (isStopping) {
          reject(new Error(CLOSED));
          return;
        }
        lastQuestion += 1;
        questions.set(lastQuestion, { answer: resolve, refuse: reject });
        const asked: QuestionOf<Q> = { kind: 'question', id, question: lastQuestion, name, asks };
        post(asked);
      });

  const acts: {
    readonly [K in AskName]: (what: WalletAsks[K]['ask'], by: Answering<K>) => Promise<WalletAsks[K]['answer']>;
  } = {
    balances: ({ account, part }, { tell, hear, wallet }) =>
      balancesTold(() => wallet(account), part, tell, new Promise((resolve) => hear(resolve))),
    saved: (what, { identity }) => savedFigures(identity, what),
    send: async (what, by) => paymentMade(what, by, pretend),
    'sends-followed': followsSends(liveChain),
    'look-once-more': (send) => lookedAtOnceMore(send, liveChain),
    deposit: depositPaid,
    'own-fee': ownFeePaid,
    'finished-call': ({ mine }, { askTheScreen }) =>
      finishedCallSent({ chain: liveChain }, mine, async () => {
        const paid = await askTheScreen('leave', null);
        if (paid === null) throw new Error('no paid call was handed over');
        return paid;
      }),
    /* Loaded when it is first asked for, since few who open the wallet convert anything. */
    conversion: async (what, by) => {
      const { conversionPaid } = await import('../actions/converter/conversion-paid.js');
      return conversionPaid(what, by);
    },
    'night-into-dust': nightTurned
  };

  const answered = async <K extends AskName>({ id, ask, what }: AskOf<K>, asker: Asker): Promise<void> => {
    try {
      if (isGone) throw new Error('this wallet was taken out of this browser');
      if (open === null) throw new Error('the wallet is not open here on the network this one was built for');
      const identity = open;
      const answer = await acts[ask](what, {
        tell: (news) => post({ kind: 'news', id, news }),
        askTheScreen: ofAsk(id),
        hear: (listener) => {
          for (const word of asker.said) listener(word);
          asker.listener = listener;
        },
        identity,
        wallet: (account) => runningWallet(identity, account, doors)
      });
      post({ kind: 'answer', id, answer });
    } catch (cause) {
      post({ kind: 'failed', id, error: acrossAs(cause) });
    } finally {
      askers.delete(id);
    }
  };

  const say = (asker: Asker, word: Word): void => {
    asker.said.push(word);
    asker.listener?.(word);
  };

  /** The screen's side has ended, so every question still open is answered with no. */
  const stopped = async (): Promise<void> => {
    isStopping = true;
    for (const { refuse } of questions.values()) refuse(new Error(CLOSED));
    questions.clear();
    await stopEveryWallet();
    for (const asker of askers.values()) say(asker, 'cancel');
    await withinItsTime(Promise.all([...askers.values()].map(({ done }) => done)), ASKS_END_WITHIN_MS, () => undefined);
    await pretend.end();
    stopHearing();
    cache.close();
    for (const keys of money.values()) for (const key of Object.values(keys)) key.fill(0);
    open?.savedStateKey.fill(0);
    open = null;
    post({ kind: 'stopped' });
  };

  const replied = (question: number, give: (asking: Asking) => void): void => {
    const asking = questions.get(question);
    questions.delete(question);
    if (asking !== undefined) give(asking);
  };

  scope.addEventListener('message', ({ data }) => {
    if (!isFromTheScreen(data)) return;
    switch (data.kind) {
      case 'open':
        opened(data);
        break;
      case 'account':
        money.set(data.account, data.money);
        break;
      case 'open-sends':
        openSends = data.from;
        break;
      case 'ask': {
        const asker: Asker = { said: [], listener: null };
        askers.set(data.id, Object.assign(asker, { done: Promise.resolve().then(() => answered(data, asker)) }));
        break;
      }
      case 'said': {
        const asker = askers.get(data.id);
        if (asker !== undefined) say(asker, data.word);
        break;
      }
      case 'reply':
        replied(data.question, (asking) => asking.answer(data.answer));
        break;
      case 'refused':
        replied(data.question, (asking) => asking.refuse(madeAgain(data.error)));
        break;
      case 'end-pretend':
        void pretend.end(data.name);
        break;
      case 'stop':
        void stopped();
    }
  });
  post({ kind: 'ready' });
}
