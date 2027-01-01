// @vitest-environment node
/** A conversion asked for by a page, run whole by the wallet's own runner over its worker, on a chain with the converter. */
import { nativeToken, sampleRawTokenType } from '@midnightntwrk/ledger-v9';
import { identityFromSecret } from 'midnight-identity/keys/derivation';
import { readActEnded } from 'midnight-identity/profile/act-channel';
import type { ActEnded, ActingChannel } from 'midnight-identity/profile/channel';
import { type ActRequest, parseAsk } from 'midnight-identity/profile/request';
import { type RecordsOfOne, StorageError, WalletKinds } from 'midnight-identity/store';
import { converterOn } from 'native-token-converter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ownedAddressFor } from '../../accounts/owned-address.js';
import { aWalletHere, type WalletHere } from '../../chain/a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from '../../chain/a-worker-in-this-process.test-support.js';
import { heldAlone } from '../../chain/coins-in-hand.js';
import type * as Running from '../../chain/running-wallet.js';
import { type WalletWorker, walletWorker } from '../../chain/wallet-worker-client.js';
import { NETWORK } from '../../config.js';
import { type Asks, DEADLINE_MARGIN_MS, type RunEnded } from '../action-run-shapes.js';
import type { Words } from '../definition.js';
import { runAction } from '../run.js';
import { withNamedDoors } from '../with-named-doors.js';
import { ChainWithTheConverter } from './a-chain-with-the-converter.test-support.js';
import { aWalletInAStore, type WalletInAStore } from './a-wallet-in-a-store.test-support.js';
import { FacadeThatPays } from './a-wallet-that-converts.test-support.js';
import { type Direction, SENTENCES } from './conversion-words.js';
import { convertAction } from './convert.js';

const TOKEN = sampleRawTokenType();
const { address: converter } = converterOn(NETWORK);
const ORIGIN = 'https://convert.pay.example';
const WORDS = SENTENCES['en'] ?? {};

let chain: ChainWithTheConverter;
let facade: FacadeThatPays;
let here: WalletHere;
let store: WalletInAStore;
let records: RecordsOfOne;
let workers: WorkerHere[];
let worker: WalletWorker;

vi.mock('./providers.js', () => ({ conversionDoors: async () => chain.doors }));
/* The proofs here are empty, which the ledger's own check refuses. */
vi.mock('../../chain/a-finished-call-checked.js', () => ({ checkedByTheLedger: () => undefined }));
vi.mock('../../chain/running-wallet.js', async (real) => ({
  ...(await real<typeof Running>()),
  runningWallet: async () => ({
    facade,
    untilRead: async () => undefined,
    send: heldAlone,
    refused: () => undefined,
    saveNow: async () => true,
    release: async () => undefined
  })
}));

const aWorker = () =>
  walletWorker(
    here.open,
    () => {
      const one = aWorkerHere(here);
      workers.push(one);
      return one;
    },
    { startsWithinMs: 5_000, stopsWithinMs: 500 }
  );

beforeEach(async () => {
  chain = new ChainWithTheConverter();
  here = aWalletHere();
  facade = new FacadeThatPays(here.open.moneyAt(0), { token: TOKEN, converter }, chain);
  store = await aWalletInAStore();
  ({ records } = await store.tab());
  vi.stubGlobal('indexedDB', store.browser.factory);
  workers = [];
  worker = aWorker();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await worker.stop();
  store.browser.close();
  here.browser.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Asked {
  readonly direction?: Direction;
  readonly amount?: string;
  readonly token?: string;
  readonly payment?: string;
  readonly look?: boolean;
  /** The account the person picked. */
  readonly account?: number;
  /** How long the whole action may take, in milliseconds. */
  readonly within?: number;
}
const PAYMENT = 'a1'.repeat(32);
const ANOTHER = 'b2'.repeat(32);

const askOf = ({
  direction = 'wrap',
  amount = '60',
  token = TOKEN,
  payment = PAYMENT,
  look = false,
  within = 20 * 60_000
}: Asked): ActRequest => {
  const read = parseAsk(
    {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: { name: 'Token Converter', rdns: 'example.pay.convert' },
      purpose: 'To convert your token.',
      nonce: 'n1',
      expiresAt: Date.now() + within + DEADLINE_MARGIN_MS,
      intent: { name: direction, token, amount, payment, lookAgain: look ? 'yes' : 'no' }
    },
    ORIGIN,
    Date.now()
  );
  if (read.kind !== 'act') throw new Error('that asks for no action');
  return read;
};

/** What the person does at the question. */
type Answers = (lines: readonly Words[], stop: () => void) => boolean | Promise<boolean>;
const says = ({ key, values = {} }: Words): string =>
  Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    WORDS[key] ?? key
  );

/** One window: what was asked in it, how it ended, and what the page read of that. */
interface Window {
  readonly end: RunEnded;
  readonly page: ActEnded;
  readonly questions: { readonly asks: Asks | undefined; readonly lines: readonly string[] }[];
  readonly title: string;
  /** What it says first, and what it says beside that. */
  readonly text: string;
  readonly beside: string;
}

async function opened(
  asked: Asked = {},
  answers: Answers = () => true,
  over: { readonly by?: WalletWorker; readonly in?: RecordsOfOne; readonly stop?: AbortController } = {}
): Promise<Window> {
  const { by = worker, in: kept = records, stop = new AbortController() } = over;
  const request = askOf(asked);
  const sent: unknown[] = [];
  const refuse = (): never => {
    throw new Error('a conversion asks the page for nothing');
  };
  const channel: ActingChannel = {
    answer: (message) => sent.push(message) > 0,
    refuse,
    over: () => sent.length > 0,
    stop: () => undefined,
    step: () => true,
    keep: refuse,
    call: refuse
  };
  const definition = withNamedDoors(convertAction(asked.direction ?? 'wrap'), {
    worker: () => by,
    asks: 'conversion',
    records: () => kept,
    keeps: WalletKinds.conversions
  });
  const questions: Window['questions'] = [];
  const identity = identityFromSecret(here.secret);
  const end = await runAction({
    definition,
    request,
    channel,
    held: { identity, secret: here.secret, ...(asked.look === true ? {} : { account: asked.account ?? 0 }) },
    stop: stop.signal,
    confirm: async (lines, _cut, asks) => {
      questions.push({ asks, lines: lines.map(says) });
      return answers(lines, () => stop.abort());
    }
  });
  const [answer, ...more] = sent;
  const page = readActEnded(JSON.parse(JSON.stringify(answer)), { nonce: 'n1', intent: request.intent.name });
  if (page === null || more.length > 0) throw new Error('the page was not answered once, in its own words');
  const said = (await definition.own?.(request.intent))?.ended(end.ended, end.says);
  if (said === undefined) throw new Error('the window has nothing of its own to say');
  const [text = '', ...beside] = said.lines.map(says);
  return { end, page, questions, title: says(said.title), text, beside: beside.join(' ') };
}

const submitted = (): number => facade.done.filter((step) => step === 'submit').length;
const addressOf = (side: 'private' | 'public', account: number): string => {
  const owned = ownedAddressFor(identityFromSecret(here.secret), account, {}, NETWORK);
  return side === 'private' ? owned.address.bech32 : owned.unshieldedBech32;
};
/** The state and the code the page speaks from, and whether it was told that anything may still be on its way. */
const told = ({ page }: Window) => [page.outcome?.['state'], page.code, page.unconfirmed];
const sentAndUnheard = async (asked: Asked = {}): Promise<Window> => {
  facade.lands = false;
  const window = await opened(asked);
  facade.lands = true;
  facade.done.length = 0;
  return window;
};
/** A block past every time a try can land by. */
const itsTimeHasPassed = (): void => {
  here.indexer.newestBlock = { height: 20, time: Date.now() + 24 * 60 * 60_000 };
};

describe('a conversion that goes well', () => {
  it.each([
    ['wrap', 'private', 'It is now private'],
    ['unwrap', 'public', 'It is public again']
  ] as const)('a %s asks once, with the fee and who receives it, and lands', async (direction, side, title) => {
    const window = await opened({ direction });
    expect(window.questions).toHaveLength(1);
    const [{ asks, lines = [] } = { asks: undefined }] = window.questions;
    expect(asks).toBe('send');
    const text = lines.join('\n');
    /* RED WHEN: the person says yes without the fee, the amount, the token, or who receives it and who asked. */
    expect(text).toMatch(/Network fee, at most: [\d.]+ DUST/u);
    expect(text).toContain('60 of its smallest unit');
    expect(text).toContain(TOKEN);
    expect(text).toContain(`you, the ${side} balance of this wallet, Main wallet. ${addressOf(side, 0)}.`);
    expect(text).toContain(`Asked by ${ORIGIN}`);
    /* RED WHEN: a person says yes to sending without being told what of it is public. */
    expect(text).toContain('Everyone can see: which token, the amount, and your public address.');
    expect(text).not.toContain('before');
    expect(told(window)).toEqual(['landed', undefined, 0]);
    expect(window.page).toMatchObject({ ended: 'done', step: 4, steps: 4 });
    expect(window.page.outcome?.['landed']).toMatch(/^[0-9a-f]{64}$/u);
    expect(window.title).toBe(title);
    expect(submitted()).toBe(1);
    /* RED WHEN: a person with more than one account is not told which one it landed in, or the window closes on the words. */
    expect(window.text).toContain(`It arrived in the ${side} balance of Main wallet.`);
    expect(window.end.ended.stays).toBe(true);
  });

  it('is told as landed where the network writes its hash another way, and then with no hash', async () => {
    const { publicDataProvider } = chain;
    const shown = publicDataProvider.watchForTxData.bind(publicDataProvider);
    publicDataProvider.watchForTxData = async (...asked) => ({ ...(await shown(...asked)), txHash: '0xABC' });
    const window = await opened();
    /* RED WHEN: whoever runs the indexer can have a payment that landed told as nothing sent. */
    expect(window.page.outcome).toEqual({ state: 'landed' });
    expect(window.title).toBe('It is now private');
  });

  it('the same payment twice sends once, and is answered with the same transaction', async () => {
    const first = await opened();
    here.indexer.statusOf = () => 'SUCCESS';
    const again = await opened();
    /* RED WHEN: a page that lost its answer has the same payment made twice, or a proof made for nothing. */
    expect(submitted()).toBe(1);
    expect(again.questions).toEqual([]);
    expect(again.page.outcome).toEqual(first.page.outcome);
    const proofs = chain.proofs;
    /* RED WHEN: a landed payment is told as open because the network does not show it any more, and is paid again. */
    chain = new ChainWithTheConverter();
    here.indexer.statusOf = () => null;
    expect((await opened()).page.outcome).toEqual({ state: 'landed' });
    itsTimeHasPassed();
    const unseen = await opened();
    expect(unseen.page.outcome).toEqual({ state: 'landed' });
    expect([chain.proofs, proofs > 0, submitted()]).toEqual([0, true, 1]);
  });

  it('two windows at once land once, and both say so', async () => {
    const other = aWorker();
    const landing = facade.submitTransaction;
    let sent = 0;
    /* The chain takes one of the two, whose coins and private coin are the same. */
    facade.submitTransaction = async (handle) => {
      sent += 1;
      facade.lands = sent === 1;
      return landing(handle);
    };
    /* Neither says yes before both are asked. */
    let asked = 0;
    const both: Answers = async () => {
      asked += 1;
      while (asked < 2) await new Promise((resolve) => setTimeout(resolve, 5));
      return true;
    };
    const { records: theirs } = await store.tab();
    const windows = await Promise.all([opened({}, both), opened({}, both, { by: other, in: theirs })]);
    /* RED WHEN: the window whose try was refused tells its page that it was not paid, and it is paid again. */
    expect(windows.map((window) => told(window)[0])).toEqual(['landed', 'landed']);
    expect(new Set(windows.map(({ page }) => page.outcome?.['landed'])).size).toBe(1);
    await other.stop();
  });
});

it('one that may still land is looked for before it is sent again', async () => {
  await sentAndUnheard();
  here.indexer.statusOf = () => 'SUCCESS';
  const window = await opened();
  /* RED WHEN: a payment that has landed is proved again, or the person is asked for another fee. */
  expect([told(window)[0], window.questions, facade.done]).toEqual(['landed', [], []]);
});

describe('who is paid', () => {
  it('begun in one account and asked for again with another picked, it is the account it was begun in', async () => {
    await sentAndUnheard({ account: 0 });
    const again = await opened({ account: 3 });
    const [{ lines = [] } = {}] = again.questions;
    const text = lines.join('\n');
    /* RED WHEN: the window names the account picked this time, while the money goes to the one before. */
    expect(text).toContain(`Main wallet. ${addressOf('private', 0)}.`);
    expect(text).not.toContain(addressOf('private', 3));
    expect(text).toContain('You began this payment in Main wallet');
    /* RED WHEN: a second fee is asked for as if it were the first. */
    expect(lines[0]).toBe(WORDS['act.convert.asks.tried-before']);
    expect(told(again)[0]).toBe('landed');
    expect(submitted()).toBe(1);
  });

  it.each([
    ['that was sent before', {}, 'may-still-land'],
    ['that was never sent', { txIds: [], landsBy: null }, undefined]
  ])('a kept payment %s, and names somebody else, is not paid, and the person is not asked', async (_, over, state) => {
    await sentAndUnheard();
    const row = { kind: WalletKinds.conversions, sub: [NETWORK, 'wrap', TOKEN] };
    await records.change([row], ([found = []]) => {
      const [one] = found;
      if (one === undefined || !one.whole) throw new Error('nothing is kept');
      const value = { ...JSON.parse(JSON.stringify(one.value)), ...over };
      value.request.to = addressOf('private', 5);
      return { put: [{ ...row, value }], answer: undefined };
    });
    const window = await opened();
    /* RED WHEN: "You" is said of an address that is not the account's own. */
    expect(window.questions).toEqual([]);
    /* RED WHEN: the page is told that nothing was sent, beside words that it may still arrive. */
    expect(told(window)).toEqual([state, 'not-read', 0]);
    expect(submitted()).toBe(0);
  });
});

describe('a conversion that sends nothing', () => {
  it('when the person says no, and then a new one may start', async () => {
    const window = await opened({}, () => false);
    expect(told(window)).toEqual(['not-sent', 'declined', 0]);
    expect([window.title, window.text]).toEqual(['Nothing was sent', WORDS['act.convert.why.declined']]);
    expect(submitted()).toBe(0);
    /* RED WHEN: the page is not given the time to show why, or a no holds the token up. */
    expect(window.page).toMatchObject({ ended: 'stopped', why: 'check-failed' });
    expect(told(await opened({ payment: ANOTHER }))[0]).toBe('landed');
  });

  it('when there is too little of the token, or of DUST, and says which', async () => {
    for (const [tokenType, code] of [
      [TOKEN, 'not-enough'],
      ['dust', 'no-dust']
    ] as const) {
      facade.first.balance = () => {
        throw Object.assign(new Error('Insufficient funds'), { tokenType, amount: 10n });
      };
      const window = await opened({ payment: code === 'no-dust' ? ANOTHER : PAYMENT });
      expect(told(window)).toEqual(['not-sent', code, 0]);
      expect(window.text).toBe(WORDS[`act.convert.why.${code}`]);
      expect(window.questions).toEqual([]);
    }
  });

  it('when what was made does not pass the wallet’s own check, or no proof is made', async () => {
    facade.changed = { makes: [{ value: 40n, owner: 'ab'.repeat(32), type: TOKEN }] };
    expect(told(await opened())).toEqual(['not-sent', 'would-not-pay', 0]);
    facade.changed = {};
    facade.first.finish = () => Promise.reject(new Error('no proof'));
    /* RED WHEN: a proof that failed is told as a problem that this wallet found in the payment. */
    expect(told(await opened({ payment: 'c3'.repeat(32) }))).toEqual(['not-sent', 'not-made', 0]);
    facade.first = {};
    vi.spyOn(chain.doors.proofProvider, 'proveTx').mockRejectedValue(new Error('unreachable'));
    const window = await opened({ payment: ANOTHER });
    expect(told(window)).toEqual(['not-sent', 'not-made', 0]);
    /* RED WHEN: a library's own words, which may name an amount or say that it was paid, reach the person or the page. */
    expect(`${window.text} ${JSON.stringify(window.page)}`).not.toMatch(/unreachable|may have been paid/u);
  });

  it('when it is NIGHT, before anything is asked, and lets private NIGHT be turned back', async () => {
    const NIGHT = nativeToken().raw;
    const refusedBefore = async (direction: Direction, token: string) =>
      (await convertAction(direction).own?.(askOf({ direction, token }).intent))?.refused?.title.key;
    /* RED WHEN: the person is asked to approve what this wallet will not do. */
    expect(await refusedBefore('wrap', NIGHT)).toBe('act.convert.night.title');
    expect(await refusedBefore('wrap', TOKEN)).toBeUndefined();
    expect(await refusedBefore('unwrap', NIGHT)).toBeUndefined();
    /* RED WHEN: a window that was opened all the same goes on to make it. */
    const window = await opened({ token: NIGHT });
    expect([window.page.refused, window.questions, chain.proofs]).toEqual(['act.convert.why.night', [], 0]);
  });

  it('when the amount is none, or more than one payment can carry', async () => {
    for (const amount of ['0', String(2n ** 64n)]) {
      const window = await opened({ amount });
      expect(told(window), amount).toEqual([undefined, 'cannot-be-made', 0]);
      expect(window.title).toBe('Nothing was sent just now');
    }
  });

  it('when the page gives one number to two payments', async () => {
    await opened();
    /* RED WHEN: the page is told of the payment that has this number as if it were the one it asked for. */
    expect(told(await opened({ amount: '7' }))).toEqual([undefined, 'another-payment', 0]);
    expect(told(await opened({ amount: '7', look: true }))).toEqual([undefined, 'another-payment', 0]);
    expect(told(await opened({ direction: 'unwrap' }))).toEqual([undefined, 'another-payment', 0]);
    expect(submitted()).toBe(1);
  });
});

describe('a window that is stopped or closed', () => {
  it('at the question sends nothing, says so, and leaves nothing behind', async () => {
    const window = await opened({}, (_lines, stop) => {
      stop();
      return true;
    });
    expect(submitted()).toBe(0);
    expect(facade.done).not.toContain('sign');
    expect(window.page).toMatchObject({ why: 'stopped', unconfirmed: 0, outcome: { state: 'not-sent' } });
    /* RED WHEN: a person who stopped it is told that it may still arrive, or the other way round. */
    expect([window.title, window.text]).toEqual(['Nothing was sent', WORDS['act.convert.why.stopped']]);
    expect(told(await opened({ look: true }))).toEqual(['not-sent', 'not-sent', 0]);
  });

  it('before the wallet has looked, says no more than that nothing was sent just now', async () => {
    await sentAndUnheard();
    const stop = new AbortController();
    const slow: RecordsOfOne = {
      ...records,
      read: async (names) => {
        stop.abort();
        return Promise.reject(new Error(`not read: ${names.length}`));
      }
    };
    const window = await opened({}, () => true, { stop, in: slow });
    /* RED WHEN: a person who stopped is told that their token has not moved, while an earlier try may still land. */
    expect(window.page.outcome).toBeUndefined();
    expect([window.title, window.text]).toEqual(['Nothing was sent just now', WORDS['act.convert.why.not-looked']]);
  });

  it('during the proof, sends nothing', async () => {
    const stop = new AbortController();
    const { proofProvider } = chain.doors;
    const prove = proofProvider.proveTx.bind(proofProvider);
    vi.spyOn(proofProvider, 'proveTx').mockImplementation(async (...asked) => {
      stop.abort();
      return prove(...asked);
    });
    const window = await opened({}, () => true, { stop });
    expect([window.questions, facade.done]).toEqual([[], []]);
    expect(window.page).toMatchObject({ why: 'stopped', step: 2, outcome: { state: 'not-sent' } });
    expect(window.text).toBe(WORDS['act.convert.why.stopped']);
  });

  it('as it leaves, says that it may still arrive', async () => {
    const stop = new AbortController();
    facade.lands = false;
    facade.first.submit = () => stop.abort();
    const window = await opened({}, () => true, { stop });
    /* RED WHEN: a payment that went out is told as stopped, and the person pays again. */
    expect(window.page).toMatchObject({ why: 'stopped', unconfirmed: 1, outcome: { state: 'may-still-land' } });
    expect(window.title).toBe('This wallet cannot tell yet how it ended');
    expect(window.text).toBe(WORDS['act.convert.why.may-still-land']);
  });

  it('as its time runs out just after it was sent, says that it may still arrive', async () => {
    facade.lands = false;
    /* As on a real chain, where the wait for a payment goes on for longer than the action has left. */
    chain.patienceMs = 60_000;
    facade.first.submit = () => new Promise(() => undefined);
    const window = await opened({ within: 6_500 });
    /* RED WHEN: the page is told only once the network has answered, and reads "nothing was sent" of a payment that left. */
    expect(window.page).toMatchObject({ why: 'out-of-time', unconfirmed: 1, outcome: { state: 'may-still-land' } });
    expect(window.text).toBe(WORDS['act.convert.why.may-still-land']);
  }, 20_000);

  it('at the question as its time runs out, sends nothing and says so', async () => {
    const window = await opened({ within: 6_500 }, () => new Promise(() => undefined));
    expect(told(window)).toEqual(['not-sent', 'out-of-time', 0]);
    expect(window.text).toBe(WORDS['act.convert.why.out-of-time']);
    expect(told(await opened({ payment: ANOTHER }))[0]).toBe('landed');
  }, 20_000);

  /** Has the wallet take this long, in milliseconds, to finish what the person said yes to. */
  const finishesAfter = (ms: number): Promise<void> => {
    let done!: () => void;
    const finished = new Promise<void>((resolve) => {
      done = resolve;
    });
    facade.first.finish = async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      done();
    };
    return finished;
  };

  it('after the yes, as its time runs out while it is finished, lets nothing leave', async () => {
    void finishesAfter(2_000);
    const window = await opened({ within: 6_500 });
    /* RED WHEN: a yes given before lets a payment out in the last seconds, when nobody is told how it ends. */
    expect([submitted(), window.questions.length]).toEqual([0, 1]);
    expect(told(window)).toEqual(['not-sent', 'out-of-time', 0]);
  }, 20_000);

  it('after the yes, with an end that comes too late, says only what its record says', async () => {
    const finished = finishesAfter(6_000);
    const window = await opened({ within: 6_500 });
    /* RED WHEN: a try that the record holds, and may be another window's, is told as nothing sent and no fee paid. */
    expect(told(window)).toEqual(['may-still-land', 'may-still-land', 0]);
    await finished;
    await vi.waitFor(async () => expect(told(await opened({ look: true }))[0]).toBe('not-sent'), { timeout: 5_000 });
    expect(submitted()).toBe(0);
  }, 20_000);

  it('at the question as its time runs out, says what another window has done meanwhile', async () => {
    const other = aWorker();
    const { records: theirs } = await store.tab();
    facade.lands = false;
    const window = await opened({ within: 7_500 }, async () => {
      await opened({}, () => true, { by: other, in: theirs });
      return new Promise(() => undefined);
    });
    expect(submitted()).toBe(1);
    /* RED WHEN: the window that ran out of time says that no fee was paid, of a payment that the other has sent. */
    expect(told(window)).toEqual(['may-still-land', 'may-still-land', 0]);
    await other.stop();
  }, 20_000);

  it.each([
    ['a record that no longer holds it', async () => []],
    [
      'a record that cannot be read',
      async () => {
        throw new Error('the store was closed');
      }
    ]
  ])(
    'after the yes, with an end that comes too late and %s, does not say that nothing was sent',
    async (_what, read) => {
      facade.first.finish = async () => {
        vi.spyOn(records, 'read').mockImplementation(read);
        await new Promise((resolve) => setTimeout(resolve, 6_000));
      };
      /* RED WHEN: a payment whose record is gone is told as unsent, and is made again while it may still arrive. */
      expect(told(await opened({ within: 6_500 }))).toEqual(['may-still-land', 'may-still-land', 0]);
    },
    20_000
  );

  it.each(['the proof', 'the question', 'the sending'] as const)(
    'with its worker gone at %s, leaves a true answer for the next window',
    async (at) => {
      const gone = () => void workers.at(-1)?.fail('the window was closed');
      const { proofProvider } = chain.doors;
      if (at === 'the proof')
        vi.spyOn(proofProvider, 'proveTx').mockImplementationOnce(() => {
          gone();
          return new Promise(() => undefined);
        });
      if (at === 'the sending') {
        facade.first.submit = () => {
          gone();
          return new Promise(() => undefined);
        };
      }
      const closed = await opened({}, () => {
        if (at === 'the question') gone();
        return true;
      });
      const state = at === 'the sending' ? 'may-still-land' : 'not-sent';
      expect(told(closed)[0]).toBe(state);
      facade.first = {};
      const next = await opened({ look: true });
      /* RED WHEN: the next window says of a payment what was not so when the last one closed. */
      expect(told(next)[0]).toBe(state);
      expect(next.questions).toEqual([]);
    }
  );
});

describe('looking again', () => {
  it('with nothing kept says so, sends nothing and keeps nothing', async () => {
    const window = await opened({ look: true });
    expect(told(window)).toEqual(['no-record', 'no-record', 0]);
    /* RED WHEN: it is said that nothing was ever sent, by a wallet that was only just recovered. */
    expect(window.title).toBe('This wallet has no record of this');
    expect(window.text).toMatch(/look at your private balance/u);
    expect(window.page.steps).toBe(1);
    /* RED WHEN: a look begins the payment it asks after. */
    expect([workers.length, chain.proofs, facade.done]).toEqual([0, 0, []]);
    expect(told(await opened({ look: true }))[0]).toBe('no-record');
  });

  it('finds one that landed after all, and sends nothing', async () => {
    const lost = await sentAndUnheard();
    expect(told(lost)).toEqual(['may-still-land', 'may-still-land', 1]);
    expect(told(await opened({ look: true }))[0]).toBe('may-still-land');
    const [its] = facade.finished;
    if (its === undefined) throw new Error('nothing was finished');
    chain.land(its);
    here.indexer.statusOf = () => 'SUCCESS';
    const window = await opened({ look: true });
    expect(window.page).toMatchObject({ ended: 'done', step: 1, steps: 1, outcome: { state: 'landed' } });
    expect(window.page.outcome?.['landed']).toMatch(/^[0-9a-f]{64}$/u);
    expect(window.text).toContain('the private balance of Main wallet.');
    expect([facade.done, window.questions]).toEqual([[], []]);
  });

  it('is true of one that landed where the network does not show its transaction', async () => {
    await sentAndUnheard();
    here.indexer.statusOf = () => 'SUCCESS';
    const window = await opened({ look: true });
    /* RED WHEN: a landing with no hash is told with one, or as none. */
    expect(window.page.outcome).toEqual({ state: 'landed' });
    expect(window.title).toBe('It is now private');
  });

  it('says that the network refused it, or that it never arrived, only once its time has passed', async () => {
    await sentAndUnheard();
    here.indexer.statusOf = () => 'FAILURE';
    expect(told(await opened({ look: true }))[0]).toBe('may-still-land');
    itsTimeHasPassed();
    const refused = await opened({ look: true });
    expect(told(refused)).toEqual(['refused', 'refused', 0]);
    expect(refused.title).toBe('The network refused this');
    /* RED WHEN: a fee that may have been taken is kept from the person. */
    expect(refused.text).toMatch(/can keep a fee/u);
    await sentAndUnheard({ payment: ANOTHER });
    here.indexer.statusOf = () => null;
    itsTimeHasPassed();
    expect(told(await opened({ payment: ANOTHER, look: true }))).toEqual(['never-landed', 'never-landed', 0]);
  });

  it('that cannot be done leaves it as it stood', async () => {
    await sentAndUnheard();
    const window = await opened({ look: true }, () => true, {
      by: {
        ...worker,
        ask: () => {
          throw new Error('this wallet was closed');
        }
      }
    });
    /* RED WHEN: a wallet that could not look says that nothing was sent. */
    expect(told(window)).toEqual(['may-still-land', 'may-still-land', 0]);
  });
});

describe('another payment of the same token', () => {
  it('that has not ended is not joined by a second', async () => {
    await sentAndUnheard();
    const window = await opened({ payment: ANOTHER });
    /* RED WHEN: a second payment starts beside one that may still arrive. */
    expect([submitted(), window.questions]).toEqual([0, []]);
    expect(told(window)).toEqual(['no-record', 'another-open', 0]);
    expect(window.title).toBe('Another payment has not ended');
  });

  it('that cannot be looked for now is not joined by a second', async () => {
    await sentAndUnheard();
    const closed: WalletWorker = {
      ...worker,
      ask: () => {
        throw new Error('this wallet was closed');
      }
    };
    const window = await opened({ payment: ANOTHER }, () => true, { by: closed });
    /* RED WHEN: an earlier payment that nobody could look for is taken for one that has ended. */
    expect(told(window)).toEqual(['no-record', 'another-open', 0]);
    expect([submitted(), window.questions]).toEqual([0, []]);
  });

  it('that has ended meanwhile is told of before the next is sent', async () => {
    await sentAndUnheard();
    here.indexer.statusOf = () => null;
    itsTimeHasPassed();
    const window = await opened({ payment: ANOTHER });
    /* RED WHEN: the person pays again without being told that the one before never arrived. */
    expect(window.questions[0]?.lines[0]).toMatch(/^Your earlier payment of 60 .* did not arrive/u);
    expect(told(window)[0]).toBe('landed');
    /* RED WHEN: the page asks after the first and is told of the second. */
    expect(told(await opened({ look: true }))[0]).toBe('no-record');
  });

  it('whose record cannot be read stops it, and is never said to be nothing', async () => {
    await opened();
    const unread: RecordsOfOne = {
      ...records,
      read: async (names) => {
        const why = new StorageError('refused', 'it did not open');
        return (await records.read(names)).map((rows) =>
          rows.map(({ sub }) => ({ whole: false, sub, why, until: null }))
        );
      }
    };
    const window = await opened({ payment: ANOTHER }, () => true, { in: unread });
    expect(told(window)).toEqual([undefined, 'not-read', 0]);
    expect(submitted()).toBe(1);
    expect(window.text).toMatch(/that payment may still arrive\. Check your public and private balances first/u);
  });
});
