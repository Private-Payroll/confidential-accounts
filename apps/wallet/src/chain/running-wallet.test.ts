// @vitest-environment node
/** One wallet runs for an account, saved whole and opened whole by the real library, over a stand-in indexer. */
import { BehaviorSubject, config, firstValueFrom } from 'rxjs';
import type { DustPass, WatchedDust } from 'vaults-core/midnight/projections-dust-wallet.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  aSend,
  aWalletHere,
  chosenPayment,
  doorsHere,
  finished,
  onceHeard,
  onceRead,
  recordsThatFail,
  type WalletHere
} from './a-wallet-on-a-stand-in.test-support.js';
import { nightCoin, privateEventsOf } from './an-indexer-for-a-wallet.test-support.js';
import { secretKeysFor } from './balance.js';
import { NIGHT_RAW } from './balance-state.js';
import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import { ChainUnread } from './chain-read-wait.js';
import {
  forgetRunning,
  type RunningWallet,
  runningWallet,
  SAVE_EVERY_MS,
  stopEveryWallet,
  WalletTakesNoSend
} from './running-wallet.js';

/** What the wallet asked to be told of its DUST, and each part it restored with how often that part was stopped. */
const seen = vi.hoisted(() => {
  const restored: { of: string; stopped: number }[] = [];
  return {
    watched: undefined as WatchedDust | undefined,
    restored,
    noted: <T extends { stop(): Promise<void> }>(of: string, part: T): T => {
      const kept = { of, stopped: 0 };
      restored.push(kept);
      const stop = part.stop.bind(part);
      part.stop = async () => {
        kept.stopped += 1;
        await stop();
      };
      return part;
    }
  };
});
/* So that a wait on a silent chain is given up while a test still waits. */
vi.mock('./balance-state.js', async (original) => ({ ...(await original<object>()), GIVE_UP_AFTER_MS: 700 }));
vi.mock(import('./balance.js'), async (original) => {
  const real = await original();
  return { ...real, walletRestoredFrom: (...of) => seen.noted('shielded', real.walletRestoredFrom(...of)) };
});
vi.mock(import('./unshielded.js'), async (original) => {
  const real = await original();
  return { ...real, unshieldedRestoredFrom: (...of) => seen.noted('unshielded', real.unshieldedRestoredFrom(...of)) };
});
vi.mock(import('./dust.js'), async (original) => {
  const real = await original();
  return {
    ...real,
    dustWalletFor: (identity, account, configuration, watched) => {
      seen.watched = watched;
      return real.dustWalletFor(identity, account, configuration, watched);
    },
    dustRestoredFrom: async (text, configuration, watched) => {
      seen.watched = watched;
      return seen.noted('dust', await real.dustRestoredFrom(text, configuration, watched));
    }
  };
});

let here: WalletHere;
beforeEach(() => {
  here = aWalletHere();
  seen.restored.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.useRealTimers();
  await stopEveryWallet();
  here.browser.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const opened = (account = 0) => runningWallet(here.open, account, doorsHere());
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const aSave = () => pause(SAVE_EVERY_MS + 500);
const nothing = async (): Promise<void> => undefined;
/** Resolves once a pass over the DUST that read to this block has ended and was heard. */
const passTo = (height: bigint): Promise<void> =>
  new Promise((resolve) => {
    const { watched } = seen;
    if (watched === undefined) throw new Error('no DUST is read');
    const { onPass } = watched;
    Object.assign(watched, {
      onPass: (pass: DustPass) => {
        onPass?.(pass);
        if (pass.readTo !== height) return;
        Object.assign(watched, { onPass });
        /* What hears it reads the wallet once more. */
        setTimeout(resolve, 50);
      }
    });
  });
const LATE = { lookedFrom: 0n, readTo: 1n, unspent: new Set<bigint>() };
const waitedInVain = (wallet: RunningWallet) =>
  expect(wallet.untilRead(['unshielded'])).rejects.toBeInstanceOf(ChainUnread);
/** The point of the public chain each opening asked to read on from: 0 is the beginning. */
const readFrom = () =>
  here.indexer.asked
    .filter(({ of }) => of === 'unshieldedTransactions')
    .map(({ variables }) => variables.transactionId);
const partIn = async (name: string): Promise<Record<string, unknown>> =>
  JSON.parse(String((await here.saved())?.[name]));
const coinsSaved = async () => {
  const { state }: { state: { availableUtxos: unknown[]; pendingUtxos: unknown[] } } = JSON.parse(
    String((await here.saved())?.unshielded)
  );
  return { free: state.availableUtxos.length, held: state.pendingUtxos.length };
};
/** Reads everything, saves it and lets go. */
const readAndSaved = async () => {
  const wallet = await opened();
  await onceHeard(wallet);
  await wallet.release();
};
/** Writes over the saved row what a test makes of it. */
const resaved = async (change: Record<string, unknown>, account = 0) =>
  here.open.cache.saveState(here.open.savedStateKey, String(account), { ...(await here.saved()), ...change });
/** A payment of 1,000 STARs handed to a node that has not answered. */
const onItsWay = async (giveBack?: () => Promise<void>) => {
  const wallet = await opened();
  await onceRead(wallet);
  const send = await (giveBack === undefined
    ? aSend(wallet)
    : wallet.send(() => chosenPayment(wallet, 1_000n), giveBack));
  const paid = await finished(wallet, here.open, send.chosen);
  void wallet.facade.submitTransaction(paid).catch(() => undefined);
  await vi.waitFor(async () => expect((await onceRead(wallet)).lifecycle[0]?.status._tag).toBe('Submitted'));
  expect(send.leaves()).toBe(true);
  await wallet.saveNow();
  return { wallet, send, row: await here.row(), identifiers: (await onceRead(wallet)).lifecycle[0]?.identifiers ?? [] };
};

describe('one wallet runs for an account', () => {
  it('a second caller holds the same one, which is saved and stopped with its last holder', async () => {
    const [one, two] = await Promise.all([opened(), opened()]);
    /* RED WHEN: a second caller opens a wallet of its own, which reads the chain a second time beside the first. */
    expect(two.facade).toBe(one.facade);
    await onceHeard(one);
    await one.release();
    await one.release();
    /* RED WHEN: the first holder to leave stops the wallet under the second. */
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    await vi.waitFor(async () => expect((await onceRead(two)).unshielded.balances[NIGHT_UNSHIELDED_RAW]).toBe(12_001n));
    await two.release();
    expect(await two.over).toBe('let-go');
    const again = await opened();
    /* RED WHEN: the wallet is not saved with its last holder, or the next opening reads the chain from the beginning. */
    expect(again.facade).not.toBe(one.facade);
    await onceRead(again);
    expect(readFrom()).toEqual([0, 3]);
    expect(Object.keys(again.parts.value)).toHaveLength(3);
  });

  it('one that is ending is waited for, and what it saved is what the next opens from', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    const { dust } = wallet.facade;
    const text = dust.serializeState.bind(dust);
    dust.serializeState = () => pause(200).then(text);
    void wallet.release();
    const next = await opened();
    await onceRead(next);
    /* RED WHEN: an opening does not wait, and reads beside a wallet still being saved. */
    expect(readFrom()).toEqual([0, 2]);
  });

  it('an account the pickers do not offer opens nothing', async () => {
    await expect(opened(11)).rejects.toThrow(/not a wallet/);
    await expect(opened(11)).rejects.toThrow(/not a wallet/);
  });
});

describe('a wallet saved with a payment on its way', () => {
  it('opens with its coins held, its record live and its history whole, and hears from the read that it landed', async () => {
    const { wallet, row, identifiers } = await onItsWay();
    await wallet.release();
    await here.putBack(row);
    const again = await opened();
    const state = await onceRead(again);
    /* RED WHEN: a wallet with a payment on its way is refused, or opens with that payment's coins free to pay twice. */
    expect(state.unshielded.pendingCoins.map(({ utxo }) => utxo.value)).toEqual([5_000n]);
    expect(state.unshielded.availableCoins.map(({ utxo }) => utxo.value)).toEqual([7_000n]);
    expect(state.lifecycle.map(({ status }) => status._tag)).toEqual(['Submitted']);
    /* RED WHEN: the history is not saved, or not given back to the library. */
    const kinds = (await again.history.getAll()).map(({ lifecycle }) => lifecycle.status);
    expect(kinds.sort()).toEqual(['finalized', 'finalized', 'pending']);

    here.indexer.move({
      created: [nightCoin(here.coins[0].owner, 4_000n)],
      spent: [here.coins[0]],
      identifiers
    });
    /* RED WHEN: the parts write past the history the facade hands them, so a landed send stays unanswered. */
    await vi.waitFor(async () => expect((await onceRead(again)).lifecycle[0]?.status._tag).toBe('Confirmed'));
    expect((await onceRead(again)).unshielded.balances[NIGHT_UNSHIELDED_RAW]).toBe(11_000n);
  });

  it('opens past the payment\u2019s deadline with those coins free', async () => {
    const { wallet, row } = await onItsWay();
    await wallet.release();
    await here.putBack(row);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60_000 });
    const again = await opened();
    /* RED WHEN: the coins of a payment that can no longer land stay held. */
    await vi.waitFor(async () => expect((await onceRead(again)).unshielded.availableCoins).toHaveLength(2));
  });

  it('opens from the row of every moment a page can be killed at', async () => {
    const rows: unknown[] = [];
    const wallet = await opened();
    expect(await wallet.saveNow()).toBe(true);
    rows.push(await here.row());
    await onceRead(wallet);
    const send = await aSend(wallet);
    await wallet.saveNow();
    rows.push(await here.row());
    send.leaves();
    await wallet.release();
    rows.push(await here.row());
    for (const row of rows) {
      await here.putBack(row);
      const again = await opened();
      const { unshielded } = await onceRead(again);
      expect(unshielded.pendingCoins.length + unshielded.availableCoins.length).toBe(2);
      await again.release();
    }
    /* RED WHEN: a row kept at one of those moments does not open, and the wallet is read from nothing. */
    expect(seen.restored).toHaveLength(9);
  });
});

describe('what is saved, and when', () => {
  it('nothing from the choice of coins until the payment leaves, but for `saveNow`', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    const send = await aSend(wallet);
    await aSave();
    /* RED WHEN: a page closed at the confirm screen opens again with that payment's coins held. */
    expect(await here.row()).toBeUndefined();
    await wallet.saveNow();
    expect(await coinsSaved()).toEqual({ free: 1, held: 1 });
    send.leaves();
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    await aSave();
    /* RED WHEN: a wallet is not saved again once its payment has left. */
    expect(await coinsSaved()).toEqual({ free: 2, held: 1 });
  }, 30_000);

  it('a save being taken when coins are chosen is not kept', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    const { dust } = wallet.facade;
    const whole = dust.serializeState.bind(dust);
    let taken = (): void => undefined;
    const taking = new Promise<void>((resolve) => {
      dust.serializeState = async () => {
        resolve();
        await new Promise<void>((go) => {
          taken = go;
        });
        return whole();
      };
    });
    await taking;
    const send = await wallet.send(nothing, nothing);
    dust.serializeState = whole;
    send.over();
    taken();
    await pause(300);
    /* RED WHEN: texts taken partly before and partly after a choice of coins are kept. */
    expect(await here.row()).toBeUndefined();
    await aSave();
    expect(await coinsSaved()).toEqual({ free: 2, held: 0 });
  }, 30_000);

  it('a read stopped half way goes on from there, and has no time at which it was whole', async () => {
    const wallet = await opened();
    await vi.waitFor(async () => {
      await wallet.saveNow();
      expect(await coinsSaved()).toEqual({ free: 2, held: 0 });
    });
    await resaved({ asOf: { shielded: null, unshielded: null, dust: null } });
    const row = await here.row();
    await wallet.release();
    await here.putBack(row);
    here.indexer.tells = false;
    const again = await opened();
    expect(again.parts.value.unshielded).toBeUndefined();
    await vi.waitFor(() => expect(readFrom()).toEqual([0, 2]));
  });

  it('a browser that keeps nothing changes nothing', async () => {
    here.browser.fill('for-good');
    const wallet = await opened();
    await onceRead(wallet);
    /* RED WHEN: an act that saves first is stopped by a cache that failed. */
    await expect(wallet.saveNow()).resolves.toBe(false);
    expect((await onceRead(wallet)).unshielded.balances[NIGHT_UNSHIELDED_RAW]).toBe(12_000n);
  });
});

describe('a row that may not be opened', () => {
  const damagedPart = async (name: string, field: string) => ({
    [name]: JSON.stringify({ ...(await partIn(name)), [field]: 'ab' })
  });
  /* With each, the parts that had opened by then, and whether the node's client had: the history is read before any. */
  const five: readonly (readonly [string, string, string, readonly string[], number])[] = [
    ['private', 'shielded', 'state', [], 1],
    ['public', 'unshielded', 'state', ['shielded'], 1],
    ['DUST', 'dust', 'state', ['shielded', 'unshielded'], 1],
    ['records', 'records', 'records', [], 1],
    ['history', 'history', 'entries', [], 0]
  ];
  it.each(five)(
    'a damaged %s text begins it from nothing and stops what had opened',
    async (_name, text, field, parts, nodes) => {
      await readAndSaved();
      await resaved(await damagedPart(text, field));
      const dropped = vi.spyOn(here.open.cache, 'dropState');
      const close = vi.fn(async () => undefined);
      const submitTransaction = () => new Promise<never>(() => undefined);
      const wallet = await runningWallet(
        here.open,
        0,
        doorsHere({ submissionService: () => ({ submitTransaction, close }) })
      );
      /* RED WHEN: a wallet runs with a part missing, or a part that did open is left running beside the new one. */
      expect(seen.restored).toEqual(parts.map((of) => ({ of, stopped: 1 })));
      expect(close).toHaveBeenCalledTimes(nodes);
      expect(dropped).toHaveBeenCalledExactlyOnceWith('0');
      expect((await onceRead(wallet)).unshielded.balances[NIGHT_UNSHIELDED_RAW]).toBe(12_000n);
      expect(readFrom()).toEqual([0, 0]);
    }
  );

  const elsewhere = async (name: string) => ({
    [name]: JSON.stringify({ ...(await partIn(name)), networkId: 'preview' })
  });
  const others: readonly (readonly [string, () => Promise<Record<string, unknown>>])[] = [
    ['of another chain', async () => ({ chain: 'cc'.repeat(32) })],
    ['of another network', async () => ({ network: 'preview' })],
    ['whose private text is of another network', () => elsewhere('shielded')],
    ['whose public text is of another network', () => elsewhere('unshielded')],
    ['whose DUST text is of another network', () => elsewhere('dust')],
    ['of another version', async () => ({ v: 2 })],
    ['of the shape kept before', async () => ({ v: undefined, coinPublicKey: 'x', serialized: '{}', night: '1' })]
  ];
  it.each(others)('one %s is never opened, and is deleted', async (_name, change) => {
    await readAndSaved();
    await resaved(await change());
    await opened();
    expect(seen.restored).toEqual([]);
    expect(await here.row()).toBeUndefined();
  });

  it('one of another account is never opened', async () => {
    await readAndSaved();
    await resaved({}, 1);
    await opened(1);
    /* RED WHEN: an account pays from the coins of another that was saved under its name. */
    expect(seen.restored).toEqual([]);
  });

  it('one whose chain could not be asked is used, and let go of once the chain says it is another', async () => {
    await readAndSaved();
    here.indexer.firstBlock = null;
    const wallet = await opened();
    expect(seen.restored).toHaveLength(3);
    here.indexer.firstBlock = 'cc'.repeat(32);
    here.indexer.move({ created: [nightCoin(here.coins[0].owner, 1n)] });
    /* RED WHEN: a wallet of a chain that was begun again goes on, and is saved as if of the new one. */
    expect(await wallet.over).toBe('read-again');
    expect(await here.row()).toBeUndefined();
  }, 30_000);
});

describe('a saved wallet that opens and cannot go on', () => {
  const stuck = async () => {
    await readAndSaved();
    here.indexer.tells = false;
    return opened();
  };

  it('is kept while the indexer is silent, and let go of when a wait gives up on one that answers', async () => {
    const wallet = await stuck();
    /* RED WHEN: a saved figure is shown with no time, or with the time it was opened. */
    expect(wallet.parts.value.shielded?.at).toBe(Reflect.get(Object((await here.saved())?.asOf), 'shielded'));
    const { firstBlock } = here.indexer;
    here.indexer.firstBlock = null;
    await waitedInVain(wallet);
    /* RED WHEN: a person with no connection loses what was read. */
    expect(await here.row()).toBeDefined();
    here.indexer.firstBlock = firstBlock;
    await waitedInVain(wallet);
    /* RED WHEN: a saved wallet that cannot be read on from stays, and every opening after it is stuck the same way. */
    expect(await wallet.over).toBe('read-again');
    expect(await here.row()).toBeUndefined();
    here.indexer.tells = true;
    await onceRead(await opened());
    expect(readFrom().at(-1)).toBe(0);
  });

  it('runs on under a payment that holds its coins, saving nothing, until the last one lets go', async () => {
    const wallet = await stuck();
    const [one, two] = [await wallet.send(nothing, nothing), await wallet.send(nothing, nothing)];
    await waitedInVain(wallet);
    await wallet.saveNow();
    expect(await here.row()).toBeUndefined();
    let over = false;
    void wallet.over.then(() => {
      over = true;
    });
    expect(one.leaves()).toBe(true);
    one.over();
    await pause(100);
    /* RED WHEN: a payment handed over, or about to be, has its wallet stopped under it. */
    expect(over).toBe(false);
    two.over();
    expect(await wallet.over).toBe('read-again');
  });

  it('is let go of by no wait of a wallet begun from nothing, nor by one that nobody wants any more', async () => {
    here.indexer.tells = false;
    const begun = await opened();
    await waitedInVain(begun);
    await begun.release();
    /* RED WHEN: a chain that is slow to tell a new wallet anything ends it, and each opening after it. */
    expect(await begun.over).toBe('let-go');
    here.indexer.tells = true;
    const wallet = await stuck();
    await expect(wallet.untilRead(['unshielded'], () => false)).rejects.toBeInstanceOf(ChainUnread);
    /* RED WHEN: leaving a screen throws away what was read. */
    expect(await here.row()).toBeDefined();
    await wallet.release();
    expect(await wallet.over).toBe('let-go');
  });
});

describe('DUST that must be read again', () => {
  it('a spend of it found late empties it alone: the rest goes on from where it was', async () => {
    await readAndSaved();
    const wallet = await opened();
    seen.watched?.foundLate?.(LATE);
    seen.watched?.foundLate?.(LATE);
    expect(await wallet.over).toBe('dust-read-again');
    /* RED WHEN: the state with the change of that spend lost is saved, or everything else is read again with it. */
    expect((await here.saved())?.dust).toBeNull();
    expect(await coinsSaved()).toEqual({ free: 2, held: 0 });
    seen.restored.length = 0;
    const again = await opened();
    await onceRead(again);
    expect(seen.restored.map(({ of }) => of)).toEqual(['shielded', 'unshielded']);
    expect(readFrom()).toEqual([0, 2, 2]);
    await again.release();
    expect((await here.saved())?.dust).toBeTypeOf('string');
  });

  it('a refused proof of it empties it once in an opening', async () => {
    await readAndSaved();
    const wallet = await opened();
    wallet.refused({ custom: 170 }, []);
    expect(await wallet.over).toBe('dust-read-again');
    const again = await opened();
    again.refused({ custom: 170 }, []);
    await onceRead(again);
    await again.release();
    /* RED WHEN: a proof refused for another cause has the DUST read again at every press. */
    expect(await again.over).toBe('let-go');
    await stopEveryWallet();
    const later = await opened();
    later.refused({ custom: 170 }, []);
    expect(await later.over).toBe('dust-read-again');
  });
});

describe('a wallet locked, switched or forgotten', () => {
  it('gives back the coins of a payment that has not left, saves, and lets nothing leave', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    const send = await aSend(wallet);
    const stopping = stopEveryWallet();
    /* RED WHEN: a payment leaves after the wallet was told to stop. */
    expect(send.leaves()).toBe(false);
    await stopping;
    expect(await wallet.over).toBe('stopped');
    expect(await coinsSaved()).toEqual({ free: 2, held: 0 });
  });

  it('stops one that is opened as another ends', async () => {
    const wallet = await opened();
    void wallet.release();
    const waited = opened();
    await stopEveryWallet();
    /* RED WHEN: a wallet that someone waited for runs on after the lock. */
    const ended = await Promise.race([waited.then(({ over }) => over), pause(500)]);
    expect(ended).toBe('stopped');
  });

  it('keeps the coins of a payment that has left', async () => {
    const giveBack = vi.fn(nothing);
    const { wallet, send } = await onItsWay(giveBack);
    await stopEveryWallet();
    expect(await wallet.over).toBe('stopped');
    send.over();
    expect(giveBack).not.toHaveBeenCalled();
    /* RED WHEN: the coins of a payment that may land are saved as free. */
    expect(await coinsSaved()).toEqual({ free: 1, held: 1 });
  });

  it('one that is forgotten leaves no row, whatever was being saved, and is saved no more', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    await wallet.saveNow();
    const row = await here.row();
    void wallet.saveNow();
    await forgetRunning(here.open.walletId, here.cache);
    expect(await wallet.over).toBe('stopped');
    /* RED WHEN: a save under way, or a later one, brings back a wallet the person took out of this browser. */
    expect(await here.row()).toBeUndefined();
    /* A row written after the other tab's own deletion, by a wallet that has ended since. */
    await here.putBack(row);
    await forgetRunning(here.open.walletId, here.cache);
    /* RED WHEN: only the rows of wallets still running go, and this one stays until the next start. */
    expect(await here.row()).toBeUndefined();
    const again = await opened();
    await onceHeard(again);
    await again.release();
    /* RED WHEN: a wallet added again after a forget is never saved. */
    expect(await here.row()).toBeDefined();
  });
});

describe('the private part', () => {
  /** Two coins of the wallet's own, 5 and 7, each beside two strangers'. */
  const withPrivateCoins = () => {
    const own = secretKeysFor(here.open, 0);
    const stranger = secretKeysFor(here.open, 1);
    here.indexer.privateEvents = privateEventsOf(
      [stranger, own, stranger, stranger, own, stranger].map((to, i) => ({ to, amount: i === 1 ? 5n : 7n }))
    );
  };
  const privateCoins = async (wallet: RunningWallet) => {
    const { shielded } = await onceRead(wallet);
    return {
      free: shielded.availableCoins.map(({ coin }) => Number(coin.value)).sort((a, b) => a - b),
      setAside: shielded.reservedCoins.length
    };
  };
  const readPrivateFrom = () =>
    here.indexer.asked.filter(({ of }) => of === 'zswapLedgerEvents').map(({ variables }) => variables.id);

  it('a payment saved after its coins were chosen opens with them held, and past its deadline with them free', async () => {
    withPrivateCoins();
    const wallet = await opened();
    await onceHeard(wallet);
    await wallet.send(() => chosenPayment(wallet, 4n, 'private'), nothing);
    await wallet.saveNow();
    const row = await here.row();
    await wallet.release();
    await here.putBack(row);
    const again = await opened();
    /* RED WHEN: a private coin of a payment that may still land is free to pay with again. */
    expect(await privateCoins(again)).toEqual({ free: [7], setAside: 1 });
    expect((await onceRead(again)).lifecycle.map(({ status }) => status._tag)).toEqual(['Balanced']);
    await again.release();
    await here.putBack(row);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60_000 });
    const late = await opened();
    await vi.waitFor(async () => expect((await privateCoins(late)).free).toHaveLength(2));
    expect((await onceRead(late)).shielded.balances[NIGHT_RAW]).toBe(12n);
  });

  it('read half way goes on from there, and has no time until it holds all there is', async () => {
    withPrivateCoins();
    here.indexer.privateTold = 3;
    const wallet = await opened();
    const applied = async () => (await firstValueFrom(wallet.facade.shielded.state)).progress.appliedIndex;
    await vi.waitFor(async () => expect(await applied()).toBe(3n));
    await wallet.release();
    here.indexer.privateTold = Infinity;
    const again = await opened();
    expect(again.parts.value.shielded).toBeUndefined();
    await onceHeard(again);
    /* RED WHEN: a private read that was stopped begins the chain again. */
    expect(readPrivateFrom()).toEqual([null, 2]);
    expect(await privateCoins(again)).toEqual({ free: [5, 7], setAside: 0 });
  });

  it.each([
    ['whose newest block counts fewer coins than its events make', 3, 2],
    ['that has not told it of a spend', 6, 6]
  ])('has no time while it reads on, on a chain %s', async (_, told, coins) => {
    withPrivateCoins();
    here.indexer.privateEvents = [...here.indexer.privateEvents, 'a spend'];
    here.indexer.privateTold = told;
    here.indexer.privateCoinsMade = coins;
    const wallet = await opened();
    await vi.waitFor(async () =>
      expect((await firstValueFrom(wallet.facade.shielded.state)).progress.appliedIndex).toBe(BigInt(told))
    );
    await vi.waitFor(() => expect(wallet.parts.value.dust).toBeDefined());
    await wallet.look();
    /* RED WHEN: a balance half way through the reading is told as the person's money, as of now. */
    expect(wallet.parts.value.shielded).toBeUndefined();
    expect(wallet.parts.value.unshielded).toBeDefined();
  });

  it('that hears no more of the chain moves no time on, though the library calls it complete', async () => {
    withPrivateCoins();
    const wallet = await opened();
    const at = (await onceHeard(wallet)).shielded?.at;
    /* A coin the chain has made since and this part is not told of. */
    here.indexer.privateEvents = [...here.indexer.privateEvents, ''];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    await aSave();
    expect((await onceRead(wallet)).isSynced).toBe(true);
    /* RED WHEN: a balance is shown as of a time at which nothing was heard. */
    expect(wallet.parts.value.shielded?.at).toBe(at);
    here.indexer.privateEvents = here.indexer.privateEvents.slice(0, -1);
    await vi.waitFor(() => expect(wallet.parts.value.shielded?.at).toBeGreaterThan(at ?? 0), 12_000);
  }, 40_000);
});

describe('a part whose state fails', () => {
  it('ends a wallet that nobody is reading', async () => {
    const records = new BehaviorSubject({ records: [] });
    const service = { ...recordsThatFail(records) };
    const wallet = await runningWallet(here.open, 0, doorsHere({ transactionLifecycleService: () => service }));
    const { onUnhandledError } = config;
    config.onUnhandledError = () => undefined; // the library's own watches of its parts have no handler
    records.error(new Error('gone'));
    /* RED WHEN: a wallet that tells its state no more is handed to every caller after it. */
    expect(await Promise.race([wallet.over, pause(2_000)])).toBe('failed');
    await pause(50);
    config.onUnhandledError = onUnhandledError;
  });

  it('ends the wallet with its row kept, once no payment holds its coins, and the next opening goes on', async () => {
    await readAndSaved();
    const row = await here.row();
    const wallet = await opened();
    await onceRead(wallet);
    const send = await aSend(wallet);
    wallet.failed(new Error('5000 STARs'));
    await expect(aSend(wallet)).rejects.toMatchObject({ name: 'WalletTakesNoSend', why: 'failed' });
    /* RED WHEN: a payment being prepared loses its wallet because another part failed. */
    expect(send.leaves()).toBe(true);
    send.over();
    expect(await wallet.over).toBe('failed');
    expect(await here.row()).toEqual(row);
    /* RED WHEN: what a failure says of the person's money is written in the console. */
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('5000');
    await onceRead(await opened());
    expect(readFrom()).toEqual([0, 2, 2]);
  });
});

describe('the DUST read for a payment', () => {
  it('is kept as its last two whole passes to different blocks, and dropped once the DUST is to be read again', async () => {
    const wallet = await opened();
    const readTo = () => wallet.dustReadings().map((one) => one.readTo);
    /* The library makes a pass five seconds after the last: each is waited for by its own end, and not by a clock. */
    await passTo(10n);
    expect(readTo()).toEqual([10n]);
    expect(wallet.dustReadings()[0]).toEqual({ lookedFrom: 0n, readTo: 10n, unspent: new Set() });
    seen.watched?.onPass?.({ lookedFrom: 0n, readTo: 99n, unspent: new Set([5n]) });
    await pause(50);
    /* RED WHEN: a pass the wallet has not applied is taken for what it holds. */
    expect(readTo()).toEqual([10n]);
    here.indexer.newestBlock.height = 11;
    await passTo(11n);
    expect(readTo()).toEqual([10n, 11n]);
    here.indexer.newestBlock.height = 12;
    await passTo(12n);
    expect(readTo()).toEqual([11n, 12n]);
    const send = await aSend(wallet);
    seen.watched?.foundLate?.({ lookedFrom: 1n, readTo: 13n, unspent: new Set([5n]) });
    /* RED WHEN: the pass that found a payment's DUST spent is thrown away, or an earlier one that missed it is kept. */
    expect(wallet.dustReadings()).toEqual([{ lookedFrom: 1n, readTo: 13n, unspent: new Set([5n]) }]);
    send.over();
    expect(await wallet.over).toBe('dust-read-again');
  }, 60_000);
});

describe('a payment and the end of its wallet', () => {
  it('leaves the DUST out of what is saved when a spend of it is found late after another part failed', async () => {
    const wallet = await opened();
    await onceHeard(wallet);
    await wallet.saveNow();
    const send = await aSend(wallet);
    wallet.failed(new Error('gone'));
    seen.watched?.foundLate?.(LATE);
    expect(send.leaves()).toBe(true);
    await wallet.saveNow();
    /* RED WHEN: the first mark stands, and the DUST is kept with the change of that spend lost for good. */
    expect((await here.saved())?.dust).toBeNull();
    expect(await coinsSaved()).toEqual({ free: 1, held: 1 });
    send.over();
    expect(await wallet.over).toBe('dust-read-again');
  });

  it('keeps the last whole figure of the DUST that is to be read again, whatever a later pass says of it', async () => {
    const wallet = await opened();
    await onceHeard(wallet);
    const send = await aSend(wallet);
    const { dust: whole } = wallet.parts.value;
    seen.watched?.foundLate?.(LATE);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    seen.watched?.onPass?.(LATE);
    await pause(50);
    /* RED WHEN: DUST that lost the change of a spend is shown as the person's, as of now. */
    expect(wallet.parts.value.dust).toEqual({ ...whole, isLeft: true });
    send.over();
    expect(await wallet.over).toBe('dust-read-again');
  });

  it('whose choice of coins never ends holds the account for a while and not for ever, and nothing is saved of it', async () => {
    await readAndSaved();
    const row = await here.row();
    const wallet = await opened();
    await onceRead(wallet);
    void wallet.send(() => new Promise(() => undefined), nothing);
    const released = wallet.release().then(() => 'released');
    /* RED WHEN: every later opening of the account waits behind a choice that never comes. */
    expect(await Promise.race([released, pause(12_000)])).toBe('released');
    expect(await here.row()).toEqual(row);
    await onceRead(await opened());
  }, 20_000);

  it('that leaves a wallet marked for its DUST is saved with it, its DUST left out', async () => {
    const wallet = await opened();
    await onceHeard(wallet);
    await wallet.saveNow();
    const send = await aSend(wallet);
    seen.watched?.foundLate?.(LATE);
    /* RED WHEN: a new caller is given coins of a wallet that is about to end. */
    await expect(aSend(wallet)).rejects.toBeInstanceOf(WalletTakesNoSend);
    expect(send.leaves()).toBe(true);
    await wallet.saveNow();
    /* RED WHEN: the next opening has no record of a payment on its way, and counts its coins free. */
    expect(await coinsSaved()).toEqual({ free: 1, held: 1 });
    expect((await here.saved())?.dust).toBeNull();
    send.over();
    expect(await wallet.over).toBe('dust-read-again');
    const state = await onceRead(await opened());
    expect(state.unshielded.pendingCoins).toHaveLength(1);
    expect(state.lifecycle).toHaveLength(1);
  });

  it('whose coins are being chosen as it ends is waited for, given back, and saved as free', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    const sending = wallet.send(
      async () => {
        await pause(200);
        return chosenPayment(wallet, 1_000n);
      },
      (chosen) => wallet.facade.revert(chosen)
    );
    /* Another whose coins take longer to give back than the first one's take to choose. */
    await wallet.send(nothing, () => pause(500).then(nothing));
    const stopping = stopEveryWallet();
    await expect(aSend(wallet)).rejects.toMatchObject({ why: 'ending' });
    await stopping;
    expect((await sending).leaves()).toBe(false);
    /* RED WHEN: coins chosen just after they were asked back stay held for a payment that never leaves. */
    expect(await coinsSaved()).toEqual({ free: 2, held: 0 });
  });

  it('whose coins cannot be given back is not saved: the row from before stays', async () => {
    await readAndSaved();
    const row = await here.row();
    const wallet = await opened();
    await onceRead(wallet);
    await wallet.send(
      () => chosenPayment(wallet, 1_000n),
      () => Promise.reject(new Error('refused'))
    );
    await stopEveryWallet();
    expect(await here.row()).toEqual(row);
  });

  it('whose choice fails holds nothing', async () => {
    const wallet = await opened();
    await onceRead(wallet);
    await expect(wallet.send(() => Promise.reject(new Error('too little')), nothing)).rejects.toThrow('too little');
    await aSave();
    /* RED WHEN: a payment that chose nothing stops every save after it. */
    expect(await here.row()).toBeDefined();
  }, 20_000);
});

it('`saveNow` does not wait behind the question of which chain this is, nor for longer than its time', async () => {
  const wallet = await opened();
  await onceHeard(wallet);
  const { dust } = wallet.facade;
  const text = dust.serializeState.bind(dust);
  dust.serializeState = () => pause(7_000).then(text);
  const began = performance.now();
  /* RED WHEN: a payment is told that the wallet is saved with it when it is not yet. */
  expect(await wallet.saveNow()).toBe(false);
  /* RED WHEN: a payment waits on a cache that is slow. */
  expect(performance.now() - began).toBeLessThan(6_000);
  dust.serializeState = text;
}, 20_000);
