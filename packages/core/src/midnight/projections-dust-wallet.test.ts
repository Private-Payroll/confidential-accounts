/** The DUST wallet a person's wallet and the service's fee payer both run: which ledger it starts on, and which spends it finds. */
import { DustSecretKey, LedgerParameters } from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, NoOpTransactionHistoryStorage, ProtocolVersion } from '@midnightntwrk/wallet-sdk';
import { CoreWallet, SyncService } from '@midnightntwrk/wallet-sdk/dust/v2';
import { DustSecretKey as V8DustSecretKey } from '@midnightntwrk/wallet-sdk/ledger/v8';
import { Effect, Stream } from 'effect';
import { filter, firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { aDustChain, DUST_NETWORK } from '../testing/a-dust-chain.test-support.js';
import { anIndexerOverItsSocket } from '../testing/an-indexer-over-its-socket.test-support.js';
import {
  chainShowsDustSpent,
  type DustPass,
  projectionsDustWallet,
  READ_AGAIN_BLOCKS,
  spendsSinceTheLastRead,
  tipProtocolVersion,
  type WatchedDust
} from './projections-dust-wallet.js';

const TIP = 'https://tip.invalid/api/v4/graphql';

describe("THE VERSION OF THE NETWORK'S NEWEST BLOCK, WHICH PICKS THE VARIANT A NEW WALLET STARTS ON", () => {
  it('asks the indexer for its newest block and answers its protocol version', async () => {
    const asked: { url: string; query: string }[] = [];
    const post = async (url: string, init: RequestInit) => {
      const said: { query: string } = JSON.parse(String(init.body));
      asked.push({ url, query: said.query });
      return { json: async () => ({ data: { block: { protocolVersion: 2001100 } } }) };
    };
    /* RED WHEN: the probe asks for the chain's first block (ledger 8 on preprod), starting the wallet on ledger 8. */
    await expect(tipProtocolVersion('https://i/api?k=1', post)).resolves.toBe(2001100n);
    expect(asked.map((a) => a.url)).toEqual(['https://i/api?k=1']);
    expect(asked[0]!.query).toMatch(/block\s*\{\s*protocolVersion\s*\}/);
    expect(asked[0]!.query).not.toMatch(/offset/);
  });

  it('refuses an answer without a block, or with a version that is not a number', async () => {
    for (const block of [null, {}, { protocolVersion: null }, { protocolVersion: true }, { protocolVersion: [9] }]) {
      const post = async () => ({ json: async () => ({ data: { block } }) });
      /* RED WHEN: an indexer that names no block, or a version that is no number, is read as some version. */
      await expect(tipProtocolVersion('u', post), JSON.stringify(block)).rejects.toThrow(/no newest block/);
    }
  });
});

describe("A NEW PROJECTIONS DUST WALLET STARTS ON THE NEWEST BLOCK'S LEDGER", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A projections DUST wallet started from one seed's keys, its newest-block read answered by `tip`. */
  const startedWith = async (tip: () => Promise<Response>) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => (String(url) === TIP ? tip() : Promise.reject(new Error('not there'))))
    );
    const seed = new Uint8Array(32).fill(7);
    const Wallet = await projectionsDustWallet({
      networkId: 'undeployed',
      costParameters: { feeBlocksMargin: 5 },
      indexerClientConnection: { indexerHttpUrl: TIP },
      txHistoryStorage: new NoOpTransactionHistoryStorage(),
      forks: DefaultForkSchedule
    });
    const wallet = await Wallet.startWithKeys({ v8: V8DustSecretKey.fromSeed(seed), v9: DustSecretKey.fromSeed(seed) });
    try {
      return (await firstValueFrom(wallet.state)).protocolVersion;
    } finally {
      await wallet.stop();
    }
  };

  it('a wallet whose start reads a newest block past the fork starts on ledger 9, though it never synced', async () => {
    const past = Number(DefaultForkSchedule.v9 + 1100n);
    const version = await startedWith(async () => Response.json({ data: { block: { protocolVersion: past } } }));
    /* RED WHEN: the wallet is built without asking the newest block, so it starts at the chain's first block, on ledger 8. */
    expect(version).toBe(BigInt(past));
  });

  it("a wallet whose start cannot read the newest block starts where the library's own would, before the fork", async () => {
    const version = await startedWith(async () => Response.json({ data: { block: null } }));
    /* RED WHEN: a start that learned nothing is placed past the fork anyway. */
    expect(version < DefaultForkSchedule.v9).toBe(true);
  });
});

const ANY_VERSION = ProtocolVersion.makeRange(ProtocolVersion.MinSupportedVersion, ProtocolVersion.MaxSupportedVersion);
const SEED = new Uint8Array(32).fill(7);
const INDEXER = { indexerHttpUrl: 'http://i.invalid/graphql', indexerWsUrl: 'ws://i.invalid/graphql/ws' };

const ASKED_AT = { networkId: DUST_NETWORK, indexerClientConnection: INDEXER };

/** A chain whose owner holds one DUST coin some way past the first block, and the indexer that tells of it. */
const aChainWithOneCoin = () => {
  const chain = aDustChain(DustSecretKey.fromSeed(SEED));
  chain.empty(2_000);
  chain.grant();
  chain.empty(20);
  const asked = anIndexerOverItsSocket(chain.answers, chain.tells);
  return { chain, asked };
};

/** What a wallet was told over its passes. */
const listening = (lookFrom?: () => bigint | null) => {
  const heard = {
    late: 0,
    unspent: [] as (readonly bigint[])[],
    passes: [] as DustPass[]
  };
  const watched: WatchedDust = {
    ...(lookFrom === undefined ? {} : { lookFrom }),
    foundLate: ({ unspent }) => {
      heard.late += 1;
      heard.unspent.push([...unspent]);
    },
    onPass: (pass) => {
      heard.passes.push(pass);
    }
  };
  return { heard, watched };
};

/** Reads the chain one pass at a time, with the library's own sync, from the state a pass left. */
const reader = async (watched?: WatchedDust) => {
  const key = DustSecretKey.fromSeed(SEED);
  const sync = (await spendsSinceTheLastRead(watched))(ASKED_AT);
  const { applyUpdate } = SyncService.makeEventLessSyncCapability();
  const nothing = CoreWallet.initEmpty(LedgerParameters.initialParameters().dust, key, DUST_NETWORK);
  const pass = (from: CoreWallet = nothing): Promise<CoreWallet> =>
    sync.updates(from, key).pipe(
      Stream.runFold(from, (state, update) => applyUpdate(state, update, ANY_VERSION)[0]),
      Effect.scoped,
      Effect.runPromise
    );
  return { key, pass };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('A WALLET LOOKS FOR ITS OWN SPENDS FROM THE BLOCK IT HAD READ', () => {
  const spendsAskedFrom = (asked: readonly Record<string, unknown>[]) =>
    asked.filter((v) => 'nullifierLeBytesPrefixes' in v).map((v) => v.fromBlock);

  it('a new wallet looks from block 0, and the next pass from the block read, a little earlier', async () => {
    const { chain, asked } = aChainWithOneCoin();
    const { heard, watched } = listening();
    const { pass } = await reader(watched);
    const first = await pass();
    const readTo = chain.height();
    chain.empty();
    await pass(first);
    /* RED WHEN: a wallet that has read nothing misses the spends before the tip, or every pass looks through the whole chain. */
    expect(spendsAskedFrom(asked)).toEqual([0, readTo - READ_AGAIN_BLOCKS]);
    /* RED WHEN: a reading cannot say which blocks it looked in. */
    expect(heard.passes).toMatchObject([
      { lookedFrom: 0n, readTo: BigInt(readTo) },
      { lookedFrom: BigInt(readTo - READ_AGAIN_BLOCKS), readTo: BigInt(readTo + 1) }
    ]);
  });

  it('while a send is open it looks from the block that send left from, and never from below the first', async () => {
    const { chain, asked } = aChainWithOneCoin();
    const open = { from: null as bigint | null };
    const { pass } = await reader({ lookFrom: () => open.from });
    const first = await pass();
    const readTo = chain.height();
    for (const from of [BigInt(readTo) - 100n, 300n, BigInt(readTo) + 9n]) {
      open.from = from;
      await pass(first);
    }
    /* RED WHEN: an open send's block is not asked for at every pass, or one later than the last read narrows the search. */
    expect(spendsAskedFrom(asked)).toEqual([0, readTo - 100 - READ_AGAIN_BLOCKS, 0, readTo - READ_AGAIN_BLOCKS]);
  });
});

describe('what a pass tells of the coins it leaves', () => {
  it('names each the wallet then holds, one set aside among them, and none that was spent', async () => {
    const { chain } = aChainWithOneCoin();
    const { heard, watched } = listening();
    const { key, pass } = await reader(watched);
    const told = () => [...(heard.passes.at(-1)?.unspent ?? [])];
    const first = await pass();
    const names = [...first.state.nullifiers.keys()];
    expect(names).toHaveLength(1);
    /* RED WHEN: a coin new to the wallet is left out, and a payment that uses it later reads as gone through. */
    expect(told()).toEqual(names);
    chain.empty();
    await pass(spentBy(first, key));
    /* RED WHEN: DUST held for a payment that never left reads as spent by it. */
    expect(told()).toEqual(names);
    chain.payFrom();
    const after = await pass(first);
    /* RED WHEN: the coin a payment spent is told as still here. */
    expect(told()).toEqual([...after.state.nullifiers.keys()]);
    expect(told()).not.toContain(names[0]);
  });
});

describe('A SPEND THE INDEXER SHOWS LATE', () => {
  /** A chain and a state that read past a spend its indexer kept back, `blocks` ago. */
  const readPastAHiddenSpend = async (pass: (from?: CoreWallet) => Promise<CoreWallet>, blocks = 3) => {
    const { chain } = aChainWithOneCoin();
    const before = await pass();
    const leftFrom = BigInt(chain.height());
    chain.hidesSpends = true;
    chain.payFrom();
    chain.empty(blocks);
    const past = await pass(before);
    chain.hidesSpends = false;
    chain.empty();
    return { chain, past, leftFrom };
  };

  it('is told, and the DUST begun again from nothing holds its change', async () => {
    const { heard, watched } = listening();
    const { pass } = await reader(watched);
    const { chain, past } = await readPastAHiddenSpend(pass);
    expect(heard.late).toBe(0);
    await pass(past);
    /* RED WHEN: a wallet goes on without its change, and pays no fee for good. */
    expect(heard.late).toBe(1);
    const again = await pass();
    expect(again.state.utxos).toEqual(chain.coins());
    /* RED WHEN: a DUST begun again is told to begin again, for ever. */
    chain.empty();
    await pass(again);
    expect(heard.late).toBe(1);
  });

  it('is told of a wallet that made the spend itself and still has its coin set aside', async () => {
    const { chain } = aChainWithOneCoin();
    const { heard, watched } = listening();
    const { key, pass } = await reader(watched);
    const setAside = spentBy(await pass(), key);
    chain.hidesSpends = true;
    chain.payFrom();
    chain.empty(3);
    const past = await pass(setAside);
    chain.hidesSpends = false;
    await pass(past);
    /* RED WHEN: only coins still free to spend are looked at, so the payer of a late spend loses its change unseen. */
    expect(heard.late).toBe(1);
    /* RED WHEN: the coin that pass found spent is told as still here, so a payment that landed reads as not known. */
    expect(heard.unspent).toHaveLength(1);
    expect(heard.unspent[0]).not.toContain(setAside.pendingDust[0]?.nullifier);
  });

  it('is found more than the usual blocks back while its send is open, and not looked for without one', async () => {
    const open = { from: null as bigint | null };
    const { heard, watched } = listening(() => open.from);
    const { pass } = await reader(watched);
    const { past, leftFrom } = await readPastAHiddenSpend(pass, READ_AGAIN_BLOCKS + 50);
    const unfound = await pass(past);
    expect(heard.late).toBe(0);
    expect(unfound.state.utxos).toHaveLength(1);
    open.from = leftFrom;
    await pass(past);
    /* RED WHEN: an open send's own spend is never looked for again once enough blocks have passed. */
    expect(heard.late).toBe(1);
  });

  it('raises no alarm when the change went on in a block not read yet, because nothing is lost', async () => {
    const { heard, watched } = listening();
    const { pass } = await reader(watched);
    const { chain, past } = await readPastAHiddenSpend(pass);
    chain.payFrom();
    const next = await pass(past);
    /* RED WHEN: a whole read of the DUST is asked for though every coin is there. */
    expect(next.state.utxos).toEqual(chain.coins());
    expect(heard.late).toBe(0);
  });
});

/** The state of a wallet that has just paid a fee from its first coin, which is then set aside. */
function spentBy(state: CoreWallet, key: DustSecretKey): CoreWallet {
  const [token] = state.state.utxos;
  if (token === undefined) throw new Error('the wallet holds no DUST');
  const coins = [{ token, value: 1_000n }] as const;
  return CoreWallet.spendCoins(state, key, coins, new Date(state.state.syncTime))[1];
}

describe('A SPEND SEEN IN ITS OWN TIME RAISES NO ALARM', () => {
  it("whether it is the wallet's own, came before the first pass, or followed its coin between two passes", async () => {
    const { chain } = aChainWithOneCoin();
    chain.payFrom();
    chain.empty();
    const { heard, watched } = listening();
    const { key, pass } = await reader(watched);
    const first = await pass();
    expect(first.state.utxos).toEqual(chain.coins());
    chain.payFrom();
    const own = await pass(spentBy(first, key));
    expect(own.state.utxos).toEqual(chain.coins());
    expect(own.pendingDust).toEqual([]);
    const received = chain.grant();
    chain.empty(100);
    chain.payFrom(received);
    const both = await pass(own);
    expect(both.state.utxos).toHaveLength(2);
    chain.empty();
    await pass(both);
    /* RED WHEN: a spend read in its own pass, or read again in the blocks looked through twice, is taken as late. */
    expect(heard.late).toBe(0);
  });

  it('nor does one shown again of a coin put back, when its change is held already', async () => {
    const { chain } = aChainWithOneCoin();
    const { heard, watched } = listening();
    const { pass } = await reader(watched);
    const before = await pass();
    chain.payFrom();
    const after = await pass(before);
    const [spent] = before.state.nullifiers;
    if (spent === undefined) throw new Error('the wallet held no DUST');
    chain.empty();
    await pass({ ...after, state: after.state.addUtxo(...spent) });
    /* RED WHEN: a change the wallet holds is taken as lost, and the DUST is read whole for nothing. */
    expect(heard.late).toBe(0);
  });
});

describe('THE WALLET CLASS ITSELF, OVER A LATE SPEND', () => {
  /* The library's own setting for the pause between two passes, five seconds when it is not given. */
  const PASSES_AT_ONCE = { backgroundSyncInterval: 10 };
  const keys = () => ({ v8: V8DustSecretKey.fromSeed(SEED), v9: DustSecretKey.fromSeed(SEED) });
  const running = async (watched: WatchedDust, saved?: string) => {
    const Wallet = await projectionsDustWallet(
      {
        networkId: DUST_NETWORK,
        costParameters: { feeBlocksMargin: 5 },
        indexerClientConnection: INDEXER,
        txHistoryStorage: new NoOpTransactionHistoryStorage(),
        forks: DefaultForkSchedule,
        ...PASSES_AT_ONCE
      },
      watched
    );
    const wallet = saved === undefined ? await Wallet.startWithKeys(keys()) : Wallet.restore(saved);
    await wallet.start(keys());
    const readTo = (height: number) =>
      firstValueFrom(
        wallet.state.pipe(
          filter(({ progress }) => progress.highestIndex >= BigInt(height) && progress.isStrictlyComplete())
        )
      );
    return { wallet, readTo };
  };

  it('opened again from its saved text it still tells, and one begun from nothing holds the change', async () => {
    const { chain } = aChainWithOneCoin();
    const { heard, watched } = listening();
    const first = await running(watched);
    await first.readTo(chain.height());
    chain.hidesSpends = true;
    chain.payFrom();
    chain.empty(3);
    await first.readTo(chain.height());
    const saved = await first.wallet.serializeState();
    await first.wallet.stop();
    expect(heard.late).toBe(0);
    chain.hidesSpends = false;
    chain.empty();
    const opened = await running(watched, saved);
    await opened.readTo(chain.height());
    await opened.wallet.stop();
    /* RED WHEN: a wallet opened from what was saved before the spend showed goes on without its change. */
    expect(heard.late).toBe(1);
    const fresh = await running(watched);
    const { totalCoins } = await fresh.readTo(chain.height());
    await fresh.wallet.stop();
    expect(totalCoins.map(({ token }) => token)).toEqual(chain.coins());
    expect(heard.late).toBe(1);
  });
});

describe('WHETHER THE CHAIN SHOWS ONE COIN SPENT', () => {
  it('is asked once, for that coin alone, from the first block to the newest, and an indexer away is no answer', async () => {
    const { chain, asked } = aChainWithOneCoin();
    const [coin] = (await (await reader()).pass()).state.nullifiers.keys();
    if (coin === undefined) throw new Error('the wallet holds no DUST');
    const before = asked.length;
    await expect(chainShowsDustSpent(ASKED_AT, coin)).resolves.toBe(false);
    chain.payFrom();
    chain.empty(READ_AGAIN_BLOCKS + 50);
    /* RED WHEN: a spend further back than a pass looks is not found. */
    await expect(chainShowsDustSpent(ASKED_AT, coin)).resolves.toBe(true);
    await expect(chainShowsDustSpent(ASKED_AT, coin + 1n)).resolves.toBe(false);
    expect(asked.slice(before)).toHaveLength(3);
    expect(asked.at(-1)).toMatchObject({ fromBlock: 0, toBlock: chain.height() });
    vi.stubGlobal('fetch', () => Promise.reject(new Error('away')));
    /* RED WHEN: an indexer that does not answer is taken for a chain that shows no spend. */
    await expect(chainShowsDustSpent(ASKED_AT, coin)).rejects.toThrow();
  });
});
