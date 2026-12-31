// @vitest-environment node
/** The screen's side and the wallet's side, over a channel that copies every word as a worker's does. */
import { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { DustWalletState } from '@midnightntwrk/wallet-sdk-dust-wallet';
import { UnshieldedWalletState } from '@midnightntwrk/wallet-sdk-unshielded-wallet';
import { testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { BehaviorSubject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { aWalletHere, recordsThatFail, type WalletHere } from './a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from './a-worker-in-this-process.test-support.js';
import { nightCoin, privateEventsOf } from './an-indexer-for-a-wallet.test-support.js';
import { secretKeysFor } from './balance.js';
import { NIGHT_RAW, NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import { publicKeysOf } from './public-address.js';
import { SAVE_EVERY_MS, stopEveryWallet } from './running-wallet.js';
import type { PartRead } from './wallet-asks.js';
import { PARTS, type WalletPart } from './wallet-parts.js';
import { type WalletWorker, walletWorker, WalletWorkerGone, type WalletWorkerLike } from './wallet-worker-client.js';

/** What a wait for a part that says nothing takes here, in the place of 45 seconds. */
vi.mock('./balance-state.js', async (original) => ({ ...(await original<object>()), GIVE_UP_AFTER_MS: 1_500 }));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* A finished call here only asks for its paid bytes: at once, or, where it names no transaction, a moment later. */
const A_MOMENT_MS = 150;
vi.mock('./finished-call-sent.js', () => ({
  finishedCallSent: async (_: unknown, mine: { identifiers: readonly string[] }, paid: () => Promise<string>) => {
    if (mine.identifiers.length === 0) await pause(A_MOMENT_MS);
    return paid();
  }
}));

let here: WalletHere;
let workers: WorkerHere[];
beforeEach(() => {
  here = aWalletHere();
  workers = [];
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  for (const worker of workers) worker.terminate();
  await stopEveryWallet();
  here.browser.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const aWorker = (how: Parameters<typeof aWorkerHere>[1] = {}): WorkerHere => {
  const worker = aWorkerHere(here, how);
  workers.push(worker);
  return worker;
};
const theWorker = (spawn = () => aWorker(), limits = { startsWithinMs: 5_000, stopsWithinMs: 5_000 }): WalletWorker =>
  walletWorker(here.open, spawn, limits);

/** Asks for each part of an account's balances, as a screen does, and keeps what it is told. */
const balances = (worker: WalletWorker, account = 0) => {
  const read: Record<WalletPart, PartRead[]> = { shielded: [], unshielded: [], dust: [] };
  const asked = PARTS.map((part) => worker.ask('balances', { account, part }, { news: (one) => read[part].push(one) }));
  const answer = Promise.all(asked.map((one) => one.answer));
  answer.catch(() => undefined);
  const last = (part: WalletPart) => read[part].at(-1);
  return { read, last, answer, letGo: () => asked.forEach((one) => one.letGo()) };
};
const nightTold = (told: ReturnType<typeof balances>) => told.last('unshielded')?.balances[NIGHT_UNSHIELDED_RAW];
/** Resolves once every part has been heard. */
const onceTold = (told: ReturnType<typeof balances>) =>
  vi.waitFor(() => expect(PARTS.every((part) => typeof told.last(part)?.asOf === 'number')).toBe(true));

describe('the balances of an account', () => {
  it('are told with how far each part has read, until the asker lets go, and the wallet is then saved', async () => {
    const told = balances(theWorker());
    await onceTold(told);
    expect(told.last('unshielded')).toEqual({
      balances: { [NIGHT_UNSHIELDED_RAW]: 12_000n },
      asOf: expect.any(Number),
      connected: true,
      complete: true,
      applied: 2n,
      highest: 2n,
      again: false
    });
    expect(told.last('shielded')).toMatchObject({ connected: true, complete: true });
    expect(told.last('dust')?.balances).toEqual({ '': 0n });
    told.letGo();
    /* RED WHEN: a screen that is left keeps the wallet running, or loses what it read. */
    expect(await told.answer).toEqual([null, null, null]);
    expect(await here.row()).toBeDefined();
    const so_far = told.read.unshielded.length;
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    await pause(300);
    expect(told.read.unshielded).toHaveLength(so_far);
  });

  it('half way through a later reading are the last whole ones, as of their own time', async () => {
    const [own, stranger] = [secretKeysFor(here.open, 0), secretKeysFor(here.open, 1)];
    const events = privateEventsOf([own, stranger, own, own].map((to) => ({ to, amount: 5n })));
    here.indexer.privateEvents = events.slice(0, 2);
    const worker = theWorker();
    const first = balances(worker);
    await onceTold(first);
    first.letGo();
    await first.answer;
    const whole = first.last('shielded');
    expect(whole?.balances).toEqual({ [NIGHT_RAW]: 5n });
    here.indexer.privateEvents = events;
    here.indexer.privateTold = 3;
    here.indexer.privateCoinsMade = 2;
    const again = balances(worker);
    await vi.waitFor(
      () => expect(again.last('shielded')).toMatchObject({ applied: 3n, highest: 4n, complete: false }),
      10_000
    );
    await vi.waitFor(() => expect(again.last('dust')?.asOf).toBeGreaterThan(whole?.asOf ?? 0), 10_000);
    await pause(300);
    /* RED WHEN: money the wallet has not finished counting is told, with a new time or with the old one. */
    expect(again.last('shielded')).toMatchObject({ balances: { [NIGHT_RAW]: 5n }, asOf: whole?.asOf });
    again.letGo();
    await again.answer;
    /* RED WHEN: a wallet saved half read shows, the next time, what it had counted as if it were the figure of then. */
    expect(await worker.ask('saved', { account: 0, keys: publicKeysOf(here.open, 0) }).answer).toMatchObject({
      shielded: null
    });
    expect((await here.saved())?.asOf).toMatchObject({ shielded: null, unshielded: expect.any(Number) });
  });

  it('come at most four times a second, the newest last', async () => {
    const told = balances(theWorker());
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    const before = told.read.unshielded.length;
    const began = Date.now();
    for (let i = 0; i < 40; i += 1) {
      here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
      await pause(25);
    }
    /* RED WHEN: every step of the read is sent to the screen, which then draws nothing else. */
    expect(told.read.unshielded.length - before).toBeLessThanOrEqual(2 + (Date.now() - began) / 250);
    /* RED WHEN: the last change of a burst is not told. */
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_040n), 10_000);
  });

  it('of an account no picker offers are refused in the words of the refusal', async () => {
    await expect(balances(theWorker(), 11).answer).rejects.toThrow('account 11 is not a wallet');
  });

  it('stand while the chain is silent; a saved wallet stuck there is read again only if the indexer answers', async () => {
    const worker = theWorker();
    const first = balances(worker);
    await onceTold(first);
    first.letGo();
    await first.answer;
    here.indexer.tells = false;
    const { firstBlock } = here.indexer;
    here.indexer.firstBlock = null;
    const silent = balances(worker);
    await vi.waitFor(() => expect(nightTold(silent)).toBe(12_000n), 10_000);
    await pause(1_700);
    /* RED WHEN: a saved figure is not shown while the chain is silent. */
    expect(nightTold(silent)).toBe(12_000n);
    await pause(200);
    expect(await here.row()).toBeDefined();
    silent.letGo();
    await silent.answer;
    here.indexer.firstBlock = firstBlock;
    const stuck = balances(worker);
    /* RED WHEN: nobody tells the wallet that a wait for it gave up. */
    await vi.waitFor(() => expect(stuck.last('unshielded')).toMatchObject({ again: true, asOf: null }), 5_000);
    expect(await here.row()).toBeUndefined();
  }, 30_000);
});

describe('the figures the list shows', () => {
  it('are what was saved, with no wallet started and no network asked', async () => {
    const worker = theWorker();
    expect(await worker.ask('saved', { account: 0, keys: publicKeysOf(here.open, 0) }).answer).toBeNull();
    /* RED WHEN: showing the list of accounts gives the worker the money keys of every one. */
    expect(workers[0]?.got.map(({ kind }) => kind)).not.toContain('account');
    const told = balances(worker);
    await onceTold(told);
    told.letGo();
    await told.answer;
    const asked = here.indexer.asked.length;
    const init = vi.spyOn(WalletFacade, 'init');
    const figure = await worker.ask('saved', { account: 0, keys: publicKeysOf(here.open, 0) }).answer;
    /* RED WHEN: the public money of an account that is not open is left out of the list. */
    expect(figure).toEqual({
      shielded: { balances: {}, asOf: expect.any(Number) },
      unshielded: { balances: { [NIGHT_UNSHIELDED_RAW]: 12_000n }, asOf: expect.any(Number) }
    });
    /* RED WHEN: opening the list reads the chain for every account, or starts a wallet for each. */
    expect(here.indexer.asked).toHaveLength(asked);
    expect(init).not.toHaveBeenCalled();
  });
});

describe('the keys given to the worker', () => {
  it('are one account\u2019s money keys, once, and the key of the saved states, all cleared when it stops', async () => {
    const worker = theWorker();
    const [one, two] = [balances(worker), balances(worker)];
    await vi.waitFor(() => expect(nightTold(one) ?? nightTold(two)).toBe(12_000n), 10_000);
    const got = workers[0]?.got ?? [];
    /* RED WHEN: a key crosses again with every ask, or one that no ask needs crosses at all. */
    expect(got.map(({ kind }) => kind)).toEqual(['open', 'account', ...Array(6).fill('ask')]);
    const crossed = got.flatMap((word) =>
      word.kind === 'open' ? [word.savedStateKey] : word.kind === 'account' ? Object.values(word.money) : []
    );
    expect(crossed).toHaveLength(4);
    expect(Object.keys(got[0] ?? {}).sort()).toEqual(['kind', 'network', 'savedStateKey', 'walletId']);
    await worker.stop();
    /* RED WHEN: a stopped worker still holds what spends the person's money. */
    expect(crossed.every((key) => key.every((byte: number) => byte === 0))).toBe(true);
    expect(here.open.savedStateKey.some((byte) => byte !== 0)).toBe(true);
    expect(here.open.moneyAt(0).night.some((byte) => byte !== 0)).toBe(true);
  });
});

describe('a part of the wallet that fails', () => {
  it('ends every ask of that wallet, and not the worker', async () => {
    /* The library reads these records with no handler of its own for their failure, as it does the three parts. */
    const records = new BehaviorSubject({ records: [] });
    const services = { transactionLifecycleService: () => recordsThatFail(records) };
    const worker = theWorker(() => aWorker({ services }));
    const [one, two] = [balances(worker), balances(worker)];
    await vi.waitFor(() => expect(nightTold(one) ?? nightTold(two)).toBe(12_000n), 10_000);
    records.error(new Error('Wallet.Sync: unknown block hash'));
    /* RED WHEN: the failure is thrown in the worker, which ends it with every other ask, or the asks are never answered. */
    for (const asker of [one, two]) await expect(asker.answer).rejects.toThrow('unknown block hash');
    await pause(50);
    expect(workers).toHaveLength(1);
    expect(workers[0]?.terminate).not.toHaveBeenCalled();
  });

  it('shows DUST whose balance cannot be worked out as not read, and goes on', async () => {
    const told = balances(theWorker());
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    vi.spyOn(DustWalletState.prototype, 'balance').mockImplementation(() => {
      throw new Error('no such time');
    });
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    /* RED WHEN: a figure that cannot be shown stops every new payment. */
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_001n), 10_000);
    await vi.waitFor(
      () => expect(told.last('dust')).toMatchObject({ balances: {}, complete: false, asOf: null }),
      10_000
    );
  });

  it('ends the ask whose balance cannot be worked out', async () => {
    const told = balances(theWorker());
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    vi.spyOn(UnshieldedWalletState.prototype, 'balances', 'get').mockImplementation(() => {
      throw new Error('no such time');
    });
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    /* RED WHEN: a screen goes on showing a wallet that tells it nothing more. */
    await expect(told.answer).rejects.toThrow('no such time');
  });
});

/** A worker of this test's own, whose words are written here. */
const scripted = () => {
  const posted: { readonly kind?: string }[] = [];
  let say: (data: unknown) => void = () => undefined;
  let dies: (message: string) => void = () => undefined;
  const spawn = (): WalletWorkerLike => ({
    postMessage: (word) => posted.push(structuredClone(word)),
    addEventListener: (type: string, listener: (event: { data: unknown; message?: string }) => void) => {
      if (type === 'message') say = (data) => listener({ data });
      if (type === 'error') dies = (message) => listener({ data: null, message });
    },
    terminate: () => undefined
  });
  return { posted, spawn, say: (data: unknown) => say(data), dies: (message: string) => dies(message) };
};
const LEAVES = { draft: { identifiers: ['aa'] }, before: new Set() };

describe('the question whether something may leave', () => {
  it('is put on no record before the person said so, nor for an ask that is not there', async () => {
    const { posted, spawn, say } = scripted();
    const worker = walletWorker(here.open, spawn);
    let wanted = false;
    const leave = vi.fn(async () => null);
    const asked = worker.ask(
      'send',
      { account: 0, recipientBech32: 'x', stars: 1n },
      { questions: { leave }, stillWanted: () => wanted }
    );
    await pause(0);
    say({ kind: 'ready' });
    await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ kind: 'ask' }), 10_000);
    const id = 1;
    say({ kind: 'question', id, question: 1, name: 'leave', asks: LEAVES });
    say({ kind: 'question', id: 9, question: 2, name: 'leave', asks: LEAVES });
    await vi.waitFor(() => expect(posted.filter(({ kind }) => kind === 'refused')).toHaveLength(2));
    /* RED WHEN: a worker that asks too early is given a yes, or has something written down as if it had left. */
    expect(leave).not.toHaveBeenCalled();
    wanted = true;
    say({ kind: 'question', id, question: 3, name: 'leave', asks: LEAVES });
    await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ kind: 'reply', question: 3 }), 10_000);
    /* RED WHEN: once a yes was given, an error nobody here knows is told as if nothing had left. */
    say({ kind: 'failed', id, error: { name: 'Odd', message: 'something', fields: {} } });
    await expect(asked.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: true });
  });

  it('is judged by its own yes when the worker dies: one may have left, the one beside it sent nothing', async () => {
    const { posted, spawn, say, dies } = scripted();
    const worker = walletWorker(here.open, spawn);
    const send = () =>
      worker.ask('send', { account: 0, recipientBech32: 'x', stars: 1n }, { questions: { leave: async () => null } });
    const [left, stayed] = [send(), send()];
    await pause(0);
    say({ kind: 'ready' });
    await vi.waitFor(() => expect(posted.filter(({ kind }) => kind === 'ask')).toHaveLength(2), 10_000);
    say({ kind: 'question', id: 1, question: 1, name: 'leave', asks: LEAVES });
    await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ kind: 'reply', question: 1 }), 10_000);
    dies('out of memory');
    /* RED WHEN: a payment that may have left is told as never sent, and is made again. */
    await expect(left.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: true });
    /* RED WHEN: a payment nobody let leave is told as one that may have, and holds the person up. */
    await expect(stayed.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: false });
  });
});

describe('a yes', () => {
  const asksToLeave = async (leave: () => Promise<null>, notLeft: () => Promise<null> = async () => null) => {
    const { posted, spawn, say, dies } = scripted();
    const asked = walletWorker(here.open, spawn).ask(
      'send',
      { account: 0, recipientBech32: 'x', stars: 1n },
      { questions: { leave, 'not-left': notLeft } }
    );
    await pause(0);
    say({ kind: 'ready' });
    await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ kind: 'ask' }), 10_000);
    const asks = (question: number, name: 'leave' | 'not-left') =>
      say({ kind: 'question', id: 1, question, name, asks: name === 'leave' ? LEAVES : null });
    const answered = (question: number, kind: 'reply' | 'refused') =>
      vi.waitFor(() => expect(posted).toContainEqual(expect.objectContaining({ kind, question })), 10_000);
    const refusalOf = (question: number): unknown =>
      posted.map((word) => ({ error: null, question: 0, ...word })).find((word) => word.question === question)?.error;
    const fails = (error: unknown) => say({ kind: 'failed', id: 1, error });
    return { asked, asks, answered, dies, refusalOf, fails };
  };

  it('is used once: a second question of the same ask is refused, whether the first is answered yet or not', async () => {
    let write = (): void => undefined;
    const leave = vi.fn(() => new Promise<null>((resolve) => (write = () => resolve(null))));
    const { asks, answered } = await asksToLeave(leave);
    asks(1, 'leave');
    asks(2, 'leave');
    /* RED WHEN: two transactions leave on one press, the second while the first's record is being written. */
    await answered(2, 'refused');
    write();
    await answered(1, 'reply');
    asks(3, 'leave');
    /* RED WHEN: a yes already given is given again. */
    await answered(3, 'refused');
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it('still says that something may have left when a worker that asked twice ends on the refusal', async () => {
    const { asked, asks, answered, refusalOf, fails } = await asksToLeave(async () => null);
    asks(1, 'leave');
    await answered(1, 'reply');
    asks(2, 'leave');
    await answered(2, 'refused');
    fails(refusalOf(2));
    /* RED WHEN: a payment that may have left is told as a plain failure, and is made again. */
    await expect(asked.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: true });
  });

  it('is asked for again once the first was refused, or did not leave', async () => {
    const leave = vi.fn(async () => null).mockRejectedValueOnce(new Error('the disk is full'));
    const { asks, answered } = await asksToLeave(leave);
    asks(1, 'leave');
    await answered(1, 'refused');
    asks(2, 'leave');
    await answered(2, 'reply');
    asks(3, 'not-left');
    await answered(3, 'reply');
    asks(4, 'leave');
    /* RED WHEN: a refusal, or a yes that was given back, keeps the person from trying again. */
    await answered(4, 'reply');
  });

  it('is given back when it did not leave, so a worker that then dies is told as having sent nothing', async () => {
    const { asked, asks, answered, dies } = await asksToLeave(async () => null);
    asks(1, 'leave');
    await answered(1, 'reply');
    asks(2, 'not-left');
    await answered(2, 'reply');
    dies('out of memory');
    /* RED WHEN: a payment that did not leave is told as one that may have, and holds the person up. */
    await expect(asked.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: false });
  });
});

describe('the end of a worker', () => {
  it('two errors of one worker end it once, and never lose sight of the one started after it', async () => {
    const worker = theWorker();
    const first = balances(worker);
    await vi.waitFor(() => expect(nightTold(first)).toBe(12_000n), 10_000);
    workers[0]?.fail('first');
    const second = balances(worker);
    workers[0]?.fail('second');
    await vi.waitFor(() => expect(nightTold(second)).toBe(12_000n), 10_000);
    await worker.stop();
    /* RED WHEN: a worker holds the money keys and runs on after the wallet was locked. */
    expect(workers).toHaveLength(2);
    expect(workers[1]?.got.at(-1)).toEqual({ kind: 'stop' });
    expect(workers[1]?.terminate).toHaveBeenCalledOnce();
    expect(await second.answer).toEqual([null, null, null]);
  });

  it('is told no to every question that is open as it stops, and asks none from then on', async () => {
    const worker = aWorker();
    const said: unknown[] = [];
    const ofKind = (kind: string) =>
      said.filter((word) => typeof word === 'object' && word !== null && 'kind' in word && word.kind === kind);
    worker.addEventListener('message', ({ data }) => said.push(data));
    const finishedCall = (id: number, identifiers: readonly string[]): void =>
      worker.postMessage({ kind: 'ask', id, ask: 'finished-call', what: { mine: { identifiers } } });
    const { walletId, savedStateKey } = here.open;
    worker.postMessage({ kind: 'open', walletId, network: NETWORK, savedStateKey });
    finishedCall(1, ['aa']);
    finishedCall(2, []);
    await vi.waitFor(() => expect(said).toContainEqual(expect.objectContaining({ kind: 'question', id: 1 })));
    worker.postMessage({ kind: 'stop' });
    await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ kind: 'stopped' }));
    /* RED WHEN: an ask waits on a person who has closed the wallet, or one of them is asked as it closes. */
    expect(ofKind('failed')).toEqual([expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 2 })]);
    expect(ofKind('question')).toHaveLength(1);
  });

  it('told to stop, it saves, says so and is ended, and nothing is asked of it again', async () => {
    const worker = theWorker();
    const told = balances(worker);
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    await worker.stop();
    expect(await told.answer).toEqual([null, null, null]);
    expect(await here.row()).toBeDefined();
    expect(workers[0]?.terminate).toHaveBeenCalled();
    await expect(balances(worker).answer).rejects.toBeInstanceOf(WalletWorkerGone);
    expect(workers).toHaveLength(1);
  });

  it('one that does not say it stopped is ended when its time is up', async () => {
    const deaf = theWorker(
      () => {
        const worker = aWorker();
        return {
          ...worker,
          postMessage: (word) => ('kind' in word && word.kind === 'stop' ? undefined : worker.postMessage(word))
        };
      },
      { startsWithinMs: 5_000, stopsWithinMs: 200 }
    );
    const told = balances(deaf);
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    await deaf.stop();
    /* RED WHEN: a locked wallet's worker goes on because it never answered. */
    expect(workers[0]?.terminate).toHaveBeenCalled();
    await expect(told.answer).rejects.toMatchObject({ name: 'WalletWorkerGone', yesGiven: false });
  });

  it('one that fails ends every ask, and the next ask starts another with its keys', async () => {
    const worker = theWorker();
    const told = balances(worker);
    await vi.waitFor(() => expect(nightTold(told)).toBe(12_000n), 10_000);
    workers[0]?.fail('out of memory');
    /* RED WHEN: an ask waits for ever on a worker that is gone. */
    await expect(told.answer).rejects.toThrow('out of memory');
    await expect(told.answer).rejects.toMatchObject({ yesGiven: false });
    const again = balances(worker);
    await vi.waitFor(() => expect(workers).toHaveLength(2), 10_000);
    await vi.waitFor(() => expect(nightTold(again)).toBe(12_000n), 10_000);
    expect(workers[1]?.got.map(({ kind }) => kind)).toEqual(['open', 'account', 'ask', 'ask', 'ask']);
  });

  it('one that cannot be given its first word ends the ask as one that sent nothing', async () => {
    const refuses = theWorker(() => ({
      ...aWorker(),
      postMessage: () => {
        throw new Error('it cannot be copied');
      }
    }));
    /* RED WHEN: an ask waits for ever on a worker that said it listens and was never given its keys. */
    await expect(balances(refuses).answer).rejects.toMatchObject({
      name: 'WalletWorkerGone',
      yesGiven: false,
      message: expect.stringContaining('it cannot be copied')
    });
    expect(workers[0]?.terminate).toHaveBeenCalled();
  });

  it('one that never listens is told as gone, and a stop while it loads ends it', async () => {
    const never = theWorker(() => aWorker({ starts: false }), { startsWithinMs: 100, stopsWithinMs: 100 });
    await expect(balances(never).answer).rejects.toThrow('did not start');
    const loading = theWorker(() => aWorker({ starts: false }), { startsWithinMs: 5_000, stopsWithinMs: 100 });
    const told = balances(loading);
    await loading.stop();
    await expect(told.answer).rejects.toBeInstanceOf(WalletWorkerGone);
    expect(workers[1]?.terminate).toHaveBeenCalled();
  });
});

it('a wallet forgotten in another tab ends here, and leaves no row however long this tab stays', async () => {
  const tab = here.browser.tab();
  const id = await tab.landWallet({ root: here.secret, arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
  expect(id).toBe(here.open.walletId);
  const worker = theWorker();
  const told = balances(worker);
  await vi.waitFor(async () => expect(await here.row()).toBeDefined(), 15_000);
  await tab.forgetWallet(id);
  /* RED WHEN: the worker does not hear the forget, and its next save brings the wallet back. */
  expect(await told.answer).toEqual([null, null, null]);
  here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
  /* RED WHEN: a wallet taken out of this browser is opened again by a screen that has not heard. */
  await expect(balances(worker).answer).rejects.toThrow('taken out of this browser');
  await pause(SAVE_EVERY_MS + 500);
  expect(await here.row()).toBeUndefined();
}, 30_000);
