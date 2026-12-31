/** The pair a server is handed pays DUST only, records what it paid, and follows the wallet its holder hands over. */
import { createServer } from 'node:http';

import { DustSecretKey, Intent, Transaction } from '@midnightntwrk/ledger-v9';
import { Option } from 'effect';
import { of } from 'rxjs';
import { endpointsOf, NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import { dustCannotDate } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { SponsoredFee } from 'vaults-core/midnight/sponsored-fees.js';
import { aDustChain } from 'vaults-core/testing/a-dust-chain.test-support.js';
import { describe, expect, it } from 'vitest';

import type { FeePayerHolder } from './fee-payer-held.js';
import {
  feePayerHeldOver,
  feePayerViewOf,
  indexerHttpOf,
  type LiveWalletParts,
  newestBlockTimeAt,
  sponsorWalletOver
} from './funded-wallets.js';

interface Call {
  method: string;
  args: unknown[];
}

/** A finalised transaction with one intent and no DUST spends, as the ledger shapes one. */
const spendsNoDust = () =>
  Transaction.fromParts('undeployed', undefined, undefined, Intent.new(new Date(Date.now() + 60_000))).bind();

/** A transaction as the company's side hands it over: something that writes itself out as bytes. */
const companyTx = { serialize: () => Uint8Array.of(1) };

const isLiveWalletParts = (parts: object): parts is LiveWalletParts =>
  ['provider', 'facade'].every((part) => typeof Reflect.get(parts, part) === 'object') &&
  typeof Reflect.get(parts, 'dust') === 'function';

/** A recording stand-in for a live wallet; `extra` adds members to its facade. */
const live = (calls: Call[], label: string, extra: object = {}): LiveWalletParts => {
  const rec =
    (method: string, answer: (...a: unknown[]) => unknown) =>
    (...args: unknown[]): Promise<unknown> => {
      calls.push({ method: `${label}.${method}`, args });
      return Promise.resolve(answer(...args));
    };
  const parts = {
    provider: {
      unshieldedKeystore: { signDataAsync: rec('signDataAsync', () => 'sig') },
      getCoinPublicKey: () => `${label}-coin`,
      getEncryptionPublicKey: () => `${label}-enc`
    },
    facade: {
      adoptTransaction: (bytes: Uint8Array, stage: string) => {
        calls.push({ method: `${label}.adoptTransaction`, args: [bytes, stage] });
        return { adopted: [...bytes] };
      },
      submitTransaction: rec('submitTransaction', () => 'ref-1'),
      estimateTransactionFee: rec('estimateTransactionFee', () => 700n),
      balanceFinalizedTransaction: rec('balanceFinalizedTransaction', (tx) => ({ recipe: tx })),
      balanceUnboundTransaction: rec('balanceUnboundTransaction', (tx) => ({ recipe: tx })),
      finalizeRecipe: rec('finalizeRecipe', () => spendsNoDust()),
      signRecipe: rec('signRecipe', (r) => r),
      revert: rec('revert', () => undefined),
      transactionLifecycleService: { state: () => of({ records: [] }) },
      ...extra
    },
    dust: () => 1n,
    night: () => 1n
  };
  if (!isLiveWalletParts(parts)) throw new Error('the stand-in lacks a part of a live wallet');
  return parts;
};

const sink = (records: SponsoredFee[]) => ({
  record: (e: SponsoredFee) => {
    records.push(e);
  }
});
const nothingPaid = () => Promise.resolve(null);
const unheard = () => undefined;

/** Above what the stand-in estimates, so the cases that are not about the ceiling pass. */
const CEILING = { perTransaction: 1_000n };

/** A holder over `first` that hands over `next` once rebuilt, and writes down every rebuild asked for. */
const holderOf = (first: LiveWalletParts, next: LiveWalletParts = first) => {
  let current = first;
  let waiting: LiveWalletParts | null = null;
  const recovered: string[] = [];
  const doubted: (readonly bigint[])[] = [];
  const holder: FeePayerHolder<LiveWalletParts> = {
    current: () => current,
    recover: (why) => {
      recovered.push(why);
    },
    neverLanded: (_, coins) => {
      doubted.push(coins);
    },
    waits: () => waiting !== null,
    feeGiven: () => Promise.resolve(),
    lastFeeEnds: () => null,
    noFeeBefore: () => null,
    settle: () => {
      if (waiting === null) return null;
      current = waiting;
      waiting = null;
      return current;
    },
    save: () => Promise.resolve(),
    watchHeight: () => unheard
  };
  return {
    holder,
    recovered,
    doubted,
    rebuilt: () => {
      waiting = next;
    }
  };
};

describe('the fee payer handed to the server', () => {
  /* RED WHEN: the fee payer's balancing widens past DUST or leaves the kinds to the default, or touches the company. */
  it('asks the paying wallet to balance dust and nothing else', async () => {
    const calls: Call[] = [];
    const payer = feePayerHeldOver(holderOf(live(calls, 'payer')).holder, nothingPaid, sink([]), unheard, CEILING);
    await payer.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000));
    const balance = calls.filter((c) => c.method === 'payer.balanceFinalizedTransaction').map((c) => c.args[1]);
    expect(balance).toMatchObject([{ tokenKindsToBalance: ['dust'] }]);
    expect(calls.filter((c) => c.method.startsWith('company.'))).toEqual([]);
  });

  /* RED WHEN: the refusal for a missing record is removed. */
  it('refuses to build a fee payer with nowhere to record what it pays', () => {
    const nowhere = { record: undefined };
    expect(() =>
      feePayerHeldOver(
        holderOf(live([], 'payer')).holder,
        nothingPaid,
        Object.assign(sink([]), nowhere),
        unheard,
        CEILING
      )
    ).toThrow(/nowhere to record what it pays/);
  });

  /* RED WHEN: the ceiling is not passed through, so the payer a server is handed pays whatever it is given. */
  it('the fee payer it builds refuses above the ceiling it was given, and is not built without one', async () => {
    const calls: Call[] = [];
    const payer = feePayerHeldOver(holderOf(live(calls, 'payer')).holder, nothingPaid, sink([]), unheard, {
      perTransaction: 699n
    });
    await expect(payer.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000))).rejects.toThrow(
      /expected to cost 700 SPECKs/
    );
    expect(calls.filter((c) => c.method === 'payer.balanceFinalizedTransaction')).toEqual([]);
    expect(() =>
      feePayerHeldOver(holderOf(live([], 'payer')).holder, nothingPaid, sink([]), unheard, { perTransaction: 0n })
    ).toThrow(/no ceiling/);
  });
});

describe('the fee payer over a held wallet', () => {
  /* RED WHEN: the fee payer keeps paying, after a payment, with the wallet the holder has replaced. */
  it('pays with the wallet the holder hands over between two payments', async () => {
    const calls: Call[] = [];
    const { holder, rebuilt } = holderOf(live(calls, 'old'), live(calls, 'new'));
    const sponsor = feePayerHeldOver(holder, nothingPaid, sink([]), unheard, CEILING);
    await sponsor.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000));
    rebuilt();
    await sponsor.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000));
    expect(calls.filter((c) => c.method.endsWith('.balanceFinalizedTransaction')).map((c) => c.method)).toEqual([
      'old.balanceFinalizedTransaction',
      'new.balanceFinalizedTransaction'
    ]);
  });

  /* RED WHEN: the old wallet's lifecycle is not read, so a rebuilt wallet takes over while a fee may still land. */
  it('gives no fee from either wallet while a rebuilt one waits and the old one still awaits an answer', async () => {
    const calls: Call[] = [];
    const awaiting = {
      records: [
        {
          identifiers: ['h1'],
          state: { _tag: 'Submitted' },
          tx: Option.none(),
          submittedAt: Option.none(),
          protocolVersion: Option.none()
        }
      ]
    };
    const old = live(calls, 'old', { transactionLifecycleService: { state: () => of(awaiting) } });
    const { holder, rebuilt } = holderOf(old, live(calls, 'new'));
    const sponsor = feePayerHeldOver(holder, nothingPaid, sink([]), unheard, CEILING);
    rebuilt();
    await expect(sponsor.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000))).rejects.toMatchObject({
      code: 'fee-not-paid'
    });
    expect(calls).toEqual([]);
  });

  /* RED WHEN: a balancing the wallet cannot date leaves the holder unasked, so nothing builds the wallet again. */
  it('asks the holder to build the wallet again when its DUST cannot date a spend', async () => {
    const cannotDate = await dustCannotDate();
    const old = live([], 'old', { balanceFinalizedTransaction: () => Promise.reject(cannotDate) });
    const { holder, recovered } = holderOf(old, live([], 'new'));
    const sponsor = feePayerHeldOver(holder, nothingPaid, sink([]), unheard, CEILING);
    await expect(sponsor.addFeeToHandBack(companyTx, new Date(Date.now() + 60_000))).rejects.toBe(cannotDate);
    expect(recovered).toEqual(['its DUST could not date a spend']);
  });

  /* RED WHEN: the holder never hears that a coin the payer holds is spent, so no fee it adds with it ever lands. */
  it('tells the holder which coins of its own were in a fee that never landed', async () => {
    const chain = aDustChain(DustSecretKey.fromSeed(new Uint8Array(32).fill(7)));
    chain.grant();
    chain.empty(100);
    const past = live([], 'payer', {
      adoptTransaction: (bytes: Uint8Array) => Transaction.deserialize('signature', 'proof', 'binding', bytes),
      finalizeRecipe: () => Promise.resolve(chain.feeFrom().mockProve().bind()),
      state: () => of({ dust: { progress: { highestIndex: 5n, isStrictlyComplete: () => true } } }),
      queryTxHistoryByHash: () => Promise.resolve(undefined),
      dust: {
        constructor: { configuration: { indexerClientConnection: { indexerHttpUrl: 'https://indexer/graphql' } } }
      }
    });
    feePayerViewOf(
      past.facade,
      () => Promise.resolve(5n),
      unheard,
      () => Promise.resolve(Date.now() + 60_000)
    );
    const { holder, doubted } = holderOf(past, live([], 'new'));
    const sponsor = feePayerHeldOver(holder, nothingPaid, sink([]), unheard, { perTransaction: 10_000_000n });
    const theirs = () => Transaction.fromParts('undeployed', undefined, undefined, Intent.new(new Date())).mockProve();
    const [coin] = chain.feeFrom().intents?.get(1)?.dustActions?.spends ?? [];
    const { finalised } = await sponsor.addFeeToHandBack(theirs().bind(), new Date());
    expect(await sponsor.landed?.(finalised, new Date())).toBe(false);
    expect(doubted).toEqual([[coin?.oldNullifier]]);
  });
});

describe("the fee payer's view of the network's DUST", () => {
  /** A running wallet as the fee payer's view reads it: its state, its history, and its DUST wallet's indexer. */
  const running = (history: Record<string, unknown>, complete = true) => ({
    state: () => ({
      subscribe: ({ next }: { next: (s: unknown) => void }) => {
        next({ dust: { progress: { highestIndex: 41n, isStrictlyComplete: () => complete } } });
        return { unsubscribe: unheard };
      }
    }),
    queryTxHistoryByHash: (h: string) => Promise.resolve(history[h]),
    dust: { constructor: { configuration: { indexerClientConnection: { indexerHttpUrl: 'https://indexer/graphql' } } } }
  });

  /* RED WHEN: each fee payer built over a wallet has its own view, so one built per request forgets the last payment. */
  it('is one per wallet, shared by every fee payer built over it', () => {
    const parts = live([], 'payer', running({}));
    const first = sponsorWalletOver(parts, nothingPaid).view;
    expect(first).toBeDefined();
    expect(sponsorWalletOver(parts, nothingPaid).view).toBe(first);
  });

  /* RED WHEN: a payment shows without its DUST side, or the newest block is asked of anything but the wallet's indexer. */
  it("shows a payment only when the wallet's history holds its DUST side, and asks the wallet's own indexer", async () => {
    const asked: string[] = [];
    const view = feePayerViewOf(
      running({ shown: { dust: { spentUtxos: [] } }, partly: { unshielded: {} } }),
      (url) => {
        asked.push(url);
        return Promise.resolve(50n);
      },
      unheard
    );
    expect(await view?.shows('shown')).toBe(true);
    expect(await view?.shows('partly')).toBe(false);
    expect(await view?.shows('unknown')).toBe(false);
    expect(view?.applied()).toBe(41n);
    expect(await view?.tip()).toBe(50n);
    expect(asked).toEqual(['https://indexer/graphql']);
    expect(view?.numbers()).toMatch(/^dust view at block 41 of 50;/);
  });

  /* RED WHEN: a view part-way through a pass is said to cover the block its last pass reached. */
  it('covers no block while the wallet is part-way through catching up', () => {
    const view = feePayerViewOf(running({}, false), () => Promise.resolve(50n), unheard);
    expect(view?.applied()).toBeNull();
  });

  /* RED WHEN: an object that is not a running wallet is given a view that waits on nothing it can read. */
  it('gives no view for an object that is not a running wallet', () => {
    expect(feePayerViewOf({})).toBeUndefined();
    expect(feePayerViewOf(null)).toBeUndefined();
  });
});

describe('the indexer the fee payer asks for the newest block', () => {
  /* RED WHEN: the query address is cut from the subscription address by hand, losing a project token or a path. */
  it("IS THE RECORD'S OWN QUERY ADDRESS, CARRYING THE SUBSCRIPTION'S PROJECT TOKEN", () => {
    for (const id of NETWORK_IDS) {
      const record = networkRecord(id).endpoints;
      if (record === null) continue;
      const e = endpointsOf(id, () => 'aProjectToken42');
      expect(indexerHttpOf(e.indexerWs), id).toBe(e.indexer);
      if (record.projectToken !== null) {
        expect(new URL(indexerHttpOf(e.indexerWs)).searchParams.get('project_id'), id).toBe('aProjectToken42');
      }
    }
  });

  /* RED WHEN: an unrecorded subscription address loses its query or keeps its `/ws`. */
  it('an address no record names is the same path over http, without its /ws and with its query kept', () => {
    expect(indexerHttpOf('wss://indexer.example/graphql/ws?key=k')).toBe('https://indexer.example/graphql?key=k');
    expect(indexerHttpOf('ws://localhost:1/graphql/ws')).toBe('http://localhost:1/graphql');
  });

  /* RED WHEN: the newest block is asked for by another query than the wallet SDK's, or its time read from another field. */
  it("reads the newest block's time through the wallet SDK's own block query", async () => {
    const asked: unknown[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        asked.push(JSON.parse(body));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: { block: { height: 7, hash: 'ab', timestamp: 1_800_000_000_000 } } }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      expect(await newestBlockTimeAt(`http://127.0.0.1:${port}/graphql`)).toBe(1_800_000_000_000);
      expect(asked).toMatchObject([
        { variables: { offset: null }, query: expect.stringMatching(/query BlockHash\(/u) }
      ]);
    } finally {
      server.close();
    }
  });
});
