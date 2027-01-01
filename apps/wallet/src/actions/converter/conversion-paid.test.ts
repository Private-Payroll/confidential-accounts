// @vitest-environment node
/** A conversion made in the wallet's worker and kept on the screen's side, on a chain that holds the converter. */
import { nativeToken, sampleRawTokenType, ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { converterOn, redeemRequest, wrappedColour, wrapRequest } from 'native-token-converter';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aWalletHere, type WalletHere } from '../../chain/a-wallet-on-a-stand-in.test-support.js';
import { aWorkerHere, type WorkerHere } from '../../chain/a-worker-in-this-process.test-support.js';
import { heldAlone } from '../../chain/coins-in-hand.js';
import { privateCoinFor } from '../../chain/money-added.test-support.js';
import type * as Running from '../../chain/running-wallet.js';
import { type WalletWorker, walletWorker } from '../../chain/wallet-worker-client.js';
import { NETWORK } from '../../config.js';
import { ChainWithTheConverter, privateAddressOf, publicAddressOf } from './a-chain-with-the-converter.test-support.js';
import { aWalletInAStore, type WalletInAStore } from './a-wallet-in-a-store.test-support.js';
import { FacadeThatPays } from './a-wallet-that-converts.test-support.js';
import {
  type ConversionAsks,
  type ConversionDoor,
  type ConversionEnd,
  converted,
  lookedFor
} from './converted-here.js';
import { type ConversionsKept, conversionsKept, type KeptConversion } from './kept.js';

const TOKEN = sampleRawTokenType();
const { address: converter } = converterOn(NETWORK);
const PRIVATE_ID = toHex(wrappedColour(fromHex(TOKEN), converter));
const strangers = ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(9));

let chain: ChainWithTheConverter;
let facade: FacadeThatPays;
let here: WalletHere;
let store: WalletInAStore;
let kept: ConversionsKept;
let workers: WorkerHere[];
let worker: WalletWorker;
let refuses: () => void;
let untilRead: () => Promise<void>;

vi.mock('./providers.js', () => ({ conversionDoors: async () => chain.doors }));
/* The proofs here are empty, which the ledger's own check refuses. */
vi.mock('../../chain/a-finished-call-checked.js', () => ({ checkedByTheLedger: () => refuses() }));
vi.mock('../../chain/running-wallet.js', async (real) => ({
  ...(await real<typeof Running>()),
  runningWallet: async () => ({
    facade,
    untilRead: () => untilRead(),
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

const doorOf =
  (by: WalletWorker): ConversionDoor =>
  (what, asker) =>
    by.ask('conversion', what, asker);

beforeEach(async () => {
  chain = new ChainWithTheConverter();
  here = aWalletHere();
  facade = new FacadeThatPays(here.open.moneyAt(0), { token: TOKEN, converter }, chain);
  store = await aWalletInAStore();
  kept = conversionsKept((await store.tab()).records);
  workers = [];
  refuses = () => undefined;
  untilRead = async () => undefined;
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

const asked = { networkId: NETWORK, token: TOKEN, amount: 60n };
const aWrap = () => wrapRequest({ ...asked, to: privateAddressOf(facade.zswap) });
const anUnwrap = () => redeemRequest({ ...asked, to: publicAddressOf(facade.address) });
const begun = (
  request: ReturnType<typeof aWrap> | ReturnType<typeof anUnwrap>,
  payment: string = crypto.randomUUID()
) => kept.begin({ payment, account: 0, request });

/** What was asked and told, in the order it came. */
let told: string[];
const asks = (over: Partial<ConversionAsks> = {}): ConversionAsks => {
  told = [];
  return {
    stillWanted: () => true,
    confirm: async (fee) => {
      told.push(fee > 0n ? 'fee' : 'no fee');
      facade.done.push('asked');
      return true;
    },
    leaves: () => {
      told.push('leaves');
      facade.done.push('leaves');
    },
    notLeft: () => void told.push('not left'),
    ...over
  };
};
const make = async (conversion: KeptConversion, over: Partial<ConversionAsks> = {}): Promise<ConversionEnd> =>
  converted(doorOf(worker), kept, conversion, asks(over));

describe('a conversion that goes well', () => {
  it('makes a public token private from two coins, and is kept as landed', async () => {
    const conversion = await begun(aWrap());
    const end = await make(conversion);
    expect(end).toMatchObject({ became: 'landed', stopped: null, failure: undefined });
    expect(end.txHash).toMatch(/^[0-9a-f]{64}$/u);
    /* RED WHEN: it is signed before the person has seen the fee, or leaves before it is told that it may land. */
    expect(facade.done).toEqual(['balance', 'asked', 'sign', 'finish', 'leaves', 'submit']);
    expect(told).toEqual(['fee', 'leaves']);
    expect(await kept.at(conversion.request)).toMatchObject({ ended: 'landed', txIds: [expect.any(String)] });
    /* RED WHEN: private money may be spent for a wrap, or the wallet's own part outlives the call. */
    expect(facade.balancedWith).toEqual([{ ttl: expect.any(Date), tokenKindsToBalance: ['unshielded', 'dust'] }]);
    const { landsBy } = (await kept.at(conversion.request)) ?? {};
    expect(facade.balancedWith[0]?.ttl.getTime()).toBeLessThanOrEqual(landsBy ?? 0);
  });

  it('turns a private token back with change that is ours', async () => {
    const conversion = await begun(anUnwrap());
    expect(await make(conversion)).toMatchObject({ became: 'landed' });
    expect(facade.balancedWith).toEqual([{ ttl: expect.any(Date), tokenKindsToBalance: ['shielded', 'dust'] }]);
  });

  it('asked for again once it has landed, sends nothing and answers with the same transaction', async () => {
    const request = aWrap();
    const first = await make(await begun(request, 'one'));
    facade.done.length = 0;
    const again = await make(await begun(aWrap(), 'one'));
    /* RED WHEN: a page that lost its answer has the same payment made twice. */
    expect(again).toMatchObject({ became: 'landed', txHash: first.txHash });
    expect(facade.done).toEqual([]);
  });
});

describe('a conversion this wallet does not pay', () => {
  const nothingLeft = async (conversion: KeptConversion, end: ConversionEnd) => {
    expect(end.became).toBe('not-sent');
    expect(facade.done).not.toContain('submit');
    expect(facade.done.filter((step) => step === 'given back')).toHaveLength(facade.done.includes('balance') ? 1 : 0);
    /* RED WHEN: after a no this token waits for half an hour. */
    expect(await kept.at(conversion.request)).toMatchObject({ ended: 'not-sent', txIds: [] });
  };

  it('when the person says no to the fee', async () => {
    const conversion = await begun(aWrap());
    const end = await make(conversion, { confirm: async () => false });
    expect(end.stopped).toMatchObject({ why: 'declined', hasLeft: false });
    /* RED WHEN: a no still puts the person's signature on the payment. */
    expect(facade.done).not.toContain('sign');
    await nothingLeft(conversion, end);
  });

  it('when it holds too little', async () => {
    const conversion = await begun(aWrap());
    facade.first.balance = () => {
      facade.done.length = 0;
      const short = Object.assign(new Error('Insufficient funds'), { tokenType: TOKEN, amount: 10n });
      throw short;
    };
    const end = await make(conversion);
    expect(end.stopped).toMatchObject({
      why: 'not-enough',
      short: { token: TOKEN, amount: '10' }
    });
    await nothingLeft(conversion, end);
  });

  it.each<[string, 'wrap' | 'redeem', () => FacadeThatPays['changed']]>([
    [
      'one extra token',
      'wrap',
      () => ({ spends: [facade.coin(50n), facade.coin(50n), facade.coin(1n, sampleRawTokenType())] })
    ],
    ['public change for a stranger', 'wrap', () => ({ makes: [{ value: 40n, owner: 'ab'.repeat(32), type: TOKEN }] })],
    ['private change for a stranger', 'redeem', () => ({ change: [privateCoinFor(PRIVATE_ID, 40n, strangers)] })],
    [
      'private change a stranger can see and we can spend',
      'redeem',
      () => ({
        change: [
          privateCoinFor(PRIVATE_ID, 40n, {
            coinPublicKey: facade.zswap.coinPublicKey,
            encryptionPublicKey: strangers.encryptionPublicKey
          })
        ]
      })
    ],
    [
      'a stranger’s change beside ours',
      'redeem',
      () => ({
        change: [privateCoinFor(PRIVATE_ID, 10n, facade.zswap), privateCoinFor(PRIVATE_ID, 30n, strangers)]
      })
    ]
  ])('when balancing added %s', async (_, kind, changed) => {
    const conversion = await begun(kind === 'wrap' ? aWrap() : anUnwrap());
    facade.changed = changed();
    const end = await make(conversion);
    expect(end.stopped).toMatchObject({ why: 'refused' });
    /* RED WHEN: the person is asked for, or signs, a transaction that takes more than the conversion. */
    expect(told).toEqual([]);
    expect(facade.done).not.toContain('sign');
    await nothingLeft(conversion, end);
  });

  it('when it is NIGHT, before anything is built', async () => {
    const request = wrapRequest({ ...asked, token: nativeToken().raw, to: privateAddressOf(facade.zswap) });
    const conversion = await begun(request);
    const end = await make(conversion);
    /* RED WHEN: the person waits for a proof of what this wallet will not send. */
    expect(chain.proofs).toBe(0);
    expect(end.failure).toMatchObject({ name: 'BalanceRefused' });
    await nothingLeft(conversion, end);
  });

  it('when it cannot read what it holds, sign for it, or have the ledger take it', async () => {
    const failures: [Partial<FacadeThatPays['first']>, () => void, string[]][] = [
      [
        { sign: () => Promise.reject(new Error('no signature')) },
        () => undefined,
        ['balance', 'asked', 'sign', 'given back']
      ],
      [
        {},
        () => {
          throw new Error('invalid balance');
        },
        ['balance', 'asked', 'sign', 'finish', 'given back']
      ]
    ];
    for (const [first, check, steps] of failures) {
      const conversion = await begun(aWrap());
      facade.done.length = 0;
      facade.first = first;
      refuses = check;
      const end = await make(conversion);
      /* RED WHEN: a proof or a chain that failed is told as a payment this wallet looked at and would not make. */
      expect(end.stopped).toMatchObject({ why: 'failed' });
      /* RED WHEN: the coins of a payment that was not sent stay set aside, or are given back twice. */
      expect(facade.done).toEqual(steps);
      await nothingLeft(conversion, end);
    }
    const conversion = await begun(aWrap());
    facade.done.length = 0;
    untilRead = () => Promise.reject(new Error('the chain was not read'));
    await nothingLeft(conversion, await make(conversion));
  });

  it('when it cannot be finished, whose coins the library has given back itself', async () => {
    const conversion = await begun(aWrap());
    facade.first.finish = () => Promise.reject(new Error('no proof'));
    const end = await make(conversion);
    expect(end).toMatchObject({ became: 'not-sent', stopped: { why: 'failed' } });
    /* RED WHEN: coins that another payment took meanwhile are given back a second time. */
    expect(facade.done).toEqual(['balance', 'asked', 'sign', 'finish']);
  });
});

describe('a conversion that is stopped', () => {
  it('during the proof sends nothing, and leaves no try behind', async () => {
    const conversion = await begun(aWrap());
    const end = await make(conversion, { stillWanted: () => chain.proofs === 0 });
    expect(chain.proofs).toBeGreaterThan(0);
    /* RED WHEN: a stop during the proof goes on to the wallet. */
    expect(facade.done).toEqual([]);
    expect(end.became).toBe('not-sent');
    await expect(begun(aWrap())).resolves.toBeDefined();
  });

  it.each(['sign', 'finish'] as const)('after the yes, at the %s, never leaves', async (at) => {
    const conversion = await begun(aWrap());
    let isWanted = true;
    facade.first[at] = () => {
      isWanted = false;
    };
    /* As on a real chain, where whoever waits for a payment that is not there waits for a minute and more. */
    chain.patienceMs = 60_000;
    const begunAt = Date.now();
    const end = await make(conversion, { stillWanted: () => isWanted });
    /* RED WHEN: a person who stopped waits a minute for an answer, their coins and the token held meanwhile. */
    expect(Date.now() - begunAt).toBeLessThan(5_000);
    /* RED WHEN: a payment goes out after the person stopped it. */
    expect(facade.done).not.toContain('submit');
    expect(facade.done.filter((step) => step === 'given back')).toHaveLength(1);
    expect(told).toEqual(['fee']);
    expect(end).toMatchObject({ became: 'not-sent', stopped: { hasLeft: false } });
    expect(await kept.at(conversion.request)).toMatchObject({ ended: 'not-sent', txIds: [] });
  });

  it('after it was sent may still land, and its coins stay set aside', async () => {
    const conversion = await begun(aWrap());
    let isWanted = true;
    facade.lands = false;
    facade.first.submit = () => {
      isWanted = false;
      return Promise.reject(new Error('the node did not answer'));
    };
    const end = await make(conversion, { stillWanted: () => isWanted });
    /* RED WHEN: a payment that did go out is no longer waited for, so one that lands a moment later is not found. */
    expect(chain.waitedOut).toBeGreaterThan(0);
    /* RED WHEN: silence after the yes is told as nothing sent, and the person pays again. */
    expect(end).toMatchObject({ became: 'may-still-land', stopped: { hasLeft: true } });
    expect(facade.done).not.toContain('given back');
    await expect(begun(aWrap())).rejects.toMatchObject({ name: 'AnotherConversionOpen' });
  });

  it('by the end of its worker is told by whether the yes was given', async () => {
    const before = await begun(aWrap());
    const ended = await make(before, {
      confirm: async () => {
        workers[0]?.fail('gone');
        return true;
      }
    });
    expect(ended).toMatchObject({ became: 'not-sent', failure: { name: 'WalletWorkerGone' } });
    const after = await begun(aWrap());
    facade.lands = false;
    facade.first.submit = () => {
      workers[1]?.fail('gone');
      return new Promise(() => undefined);
    };
    /* RED WHEN: a worker that ends as it sends is told as one that sent nothing. */
    expect(await make(after)).toMatchObject({ became: 'may-still-land', failure: { name: 'WalletWorkerGone' } });
  });
});

it('asked for again after a plain no, is answered with that no', async () => {
  const conversion = await begun(aWrap(), 'one');
  await make(conversion, { confirm: async () => false });
  const proofs = chain.proofs;
  /* RED WHEN: a payment that is over is proved again, or paid after all. */
  expect(await make(await begun(aWrap(), 'one'))).toMatchObject({ became: 'not-sent' });
  expect(chain.proofs).toBe(proofs);
});

describe('two windows', () => {
  it('that make the same payment at once are both answered with the one that landed', async () => {
    const other = conversionsKept((await store.tab()).records);
    const theirs = aWorker();
    const one = await begun(aWrap(), 'same');
    const same = await other.begin({ payment: 'same', account: 0, request: aWrap() });
    expect(same.request).toEqual(one.request);
    const landing = facade.submitTransaction;
    let sent = 0;
    /* The chain takes one of the two, whose coins and private coin are the same. */
    facade.submitTransaction = async (handle) => {
      sent += 1;
      facade.lands = sent === 1;
      return landing(handle);
    };
    const ends = await Promise.all([make(one), converted(doorOf(theirs), other, same, asks())]);
    /* RED WHEN: the window whose payment was refused tells the person that it was not paid, and it is paid again. */
    expect(ends.map(({ became }) => became)).toEqual(['landed', 'landed']);
    expect(new Set(ends.map(({ txHash }) => txHash)).size).toBe(1);
    await theirs.stop();
  });
});

describe('a look at one that may still land', () => {
  const sentAndUnheard = async (): Promise<KeptConversion> => {
    const conversion = await begun(aWrap());
    facade.lands = false;
    await make(conversion);
    const now = await kept.at(conversion.request);
    if (now === null) throw new Error('nothing is kept');
    facade.done.length = 0;
    return now;
  };
  const past = ({ landsBy }: KeptConversion): number => (landsBy ?? 0) + 5 * 60_000 + 1;

  it('says it never landed only when a block past its time was read and every try was answered as not there', async () => {
    const conversion = await sentAndUnheard();
    /* Before its time. */
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'may-still-land' });
    /* Past its time, and the indexer is silent about the payment. */
    here.indexer.newestBlock = { height: 20, time: past(conversion) };
    here.indexer.statusOf = () => {
      throw new Error('no answer');
    };
    /* RED WHEN: an indexer that is down or behind lets a second conversion start beside the first. */
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'may-still-land' });
    here.indexer.statusOf = () => null;
    here.indexer.newestBlock = { height: 19, time: past(conversion) - 1 };
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'may-still-land' });
    here.indexer.newestBlock = { height: 20, time: past(conversion) };
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'never-landed' });
    expect(await kept.at(conversion.request)).toMatchObject({ ended: 'never-landed' });
    expect(facade.done).toEqual([]);
    await expect(begun(aWrap())).resolves.toBeDefined();
  });

  it('takes the chain’s word that it landed, whatever is shown of it', async () => {
    const conversion = await sentAndUnheard();
    const [its] = facade.finished;
    if (its === undefined) throw new Error('nothing was finished');
    here.indexer.statusOf = () => 'SUCCESS';
    /* The chain lists it twice, and the first of the two is its failure. */
    chain.land(its, 'FailEntirely');
    /* RED WHEN: a payment that failed in one block and landed in a later one is told as refused, and is paid again. */
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({
      became: 'landed',
      txHash: expect.stringMatching(/^[0-9a-f]{64}$/u)
    });
    expect(await kept.at(conversion.request)).toMatchObject({ ended: 'landed' });
  });

  it('closes one the chain refused whole only once its time has passed', async () => {
    const conversion = await sentAndUnheard();
    here.indexer.statusOf = () => 'FAILURE';
    here.indexer.newestBlock = { height: 19, time: past(conversion) - 1 };
    /* RED WHEN: a payment whose bytes can still be applied is let go, and a second is made beside it. */
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'may-still-land' });
    await expect(begun(aWrap())).rejects.toMatchObject({ name: 'AnotherConversionOpen' });
    here.indexer.newestBlock = { height: 20, time: past(conversion) };
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'refused' });
  });

  it('closes one that was never tried as never sent, and answers for one that has ended without asking', async () => {
    const conversion = await begun(aWrap());
    expect(await lookedFor(doorOf(worker), kept, conversion)).toMatchObject({ became: 'not-sent' });
    const ended = await kept.at(conversion.request);
    if (ended === null) throw new Error('nothing is kept');
    expect(await lookedFor(doorOf(worker), kept, { ...ended, ended: 'landed' })).toMatchObject({ became: 'landed' });
    expect(workers).toEqual([]);
  });
});
