/** The one wallet running for an account in this place: held by whoever reads or pays from it, and saved as it goes. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { coreStateOf } from '@midnightntwrk/wallet-sdk/shielded/v2';
import { Option } from 'effect';
import type { CacheOfOne, openWalletCache, SavedStateKey } from 'midnight-identity/store';
import { firstValueFrom, type Observable } from 'rxjs';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import type { PoolRefusal } from 'vaults-core/midnight/pool-refusal.js';
import type { DustPass, WatchedDust } from 'vaults-core/midnight/projections-dust-wallet.js';

import { nameOf } from '../lib/failure-text.js';
import type { MoneyOf } from './balance.js';
import { untilRead } from './chain-read-wait.js';
import type { ChoosesCoins, CoinsInHand } from './coins-in-hand.js';
import { type DustRefusals, dustRefusals } from './dust-refused.js';
import { seedsFor } from './facade.js';
import { type OpenedWallet, openedWallet, type WalletDoors } from './opened-wallet.js';
import { type PartsKnown, PartsRead } from './parts-read.js';
import { publicKeysOf } from './public-address.js';
import {
  dropSaved,
  dropSavedDust,
  letGoOf,
  readSaved,
  type SavedPlace,
  type SavedWallet,
  writeSaved
} from './saved-wallet-state.js';
import { firstBlockHash, privateCoinsMade } from './the-live-chain.js';
import { PARTS, type StateOf, type WalletPart } from './wallet-parts.js';

/** A changed wallet is saved this long after the change, so it is never saved more often than this. */
export const SAVE_EVERY_MS = 5_000;

/** `saveNow` is waited for no longer than this, since what is saved is a cache; the save itself goes on. */
const SAVE_NOW_WITHIN_MS = 5_000;

/**
 * How long an ending wallet waits for a choice of coins that is still under way. A choice that finishes later belongs
 * to a wallet that has already stopped.
 */
const CHOICE_WITHIN_MS = 10_000;

/** Once a wallet has read everything, the chain is asked no oftener than this whether it still has. */
const LOOK_AGAIN_MS = 30_000;

/** The person's open wallet, as far as running one of its accounts needs it. */
export interface OpenWallet extends MoneyOf {
  readonly walletId: string;
  readonly savedStateKey: SavedStateKey;
  /** This wallet's part of the browser's cache. */
  readonly cache: CacheOfOne;
  /** The lowest block that a payment of this account still open was made at, or null: its DUST is looked for from there. */
  readonly lookFrom?: (account: number) => bigint | null;
}

/**
 * Why the wallet takes no new send and ends after those it has. `failed`: a part stopped reporting, and the saved copy
 * stays. The others: the saved copy, or only its DUST, is read from nothing at the next opening.
 */
type WalletMark = 'read-again' | 'dust-read-again' | 'failed';

/**
 * Ordered from the smallest loss to the largest. A mark is only ever replaced by a later one in this list, so a larger
 * loss found later is not missed.
 */
const MARKS: readonly WalletMark[] = ['failed', 'dust-read-again', 'read-again'];

/** Why it ended: its mark, or `let-go` by its last holder, or `stopped` by a lock, a switch or a forget. */
export type WalletEnd = WalletMark | 'let-go' | 'stopped';

/**
 * Thrown when the wallet takes no new send: it is ending, or it is marked and will end after the sends it already has.
 * No coins were chosen.
 */
export class WalletTakesNoSend extends Error {
  readonly why: WalletMark | 'ending';
  constructor(why: WalletMark | 'ending') {
    super(
      why === 'ending'
        ? 'this wallet was closed'
        : 'this wallet is reading the chain again, so nothing can be sent from it yet. Try again in a moment'
    );
    this.name = 'WalletTakesNoSend';
    this.why = why;
  }
}

/** One holder's running wallet. */
export interface RunningWallet {
  readonly facade: WalletFacade;
  readonly history: OpenedWallet['history'];
  /** Each part as it last stood with all the chain had for it, and when: what may be told of a part that is being read. */
  readonly parts: Observable<PartsKnown> & { readonly value: PartsKnown };
  /** Its last whole passes over the DUST. */
  readonly dustReadings: () => readonly DustPass[];
  /** What is read from the chain again because what was saved of it could not be used; null for a wallet never saved. */
  readonly readAgain: 'wallet' | 'dust' | null;
  /** Asks the chain now whether the private and the public part hold all it has. */
  readonly look: () => Promise<void>;
  /** What it `failed` with. */
  readonly failure: () => unknown;
  readonly over: Promise<WalletEnd>;
  /** Saves it at once, whatever else is in hand, and answers whether it was saved within five seconds. It never fails. */
  readonly saveNow: () => Promise<boolean>;
  /** Chooses a send's coins, given back as the wallet ends unless it has left. Warning: `choose` is the library's choice alone,
   * never a wait for the chain, a proof or a person. @throws WalletTakesNoSend with nothing chosen, or what `choose` threw. */
  readonly send: ChoosesCoins;
  /**
   * Waits until these parts have read the chain to its end. If the wait fails while it is still wanted and the chain
   * does answer, a saved copy that was not yet read on from is treated as stuck and is read again. @throws ChainUnread
   */
  readonly untilRead: (parts: readonly WalletPart[], stillWanted?: () => boolean) => Promise<void>;
  /** Told of the node's refusal of a send, with the DUST coins that send spent, each by its nullifier. */
  readonly refused: (refusal: Pick<PoolRefusal, 'custom'>, dust: readonly bigint[]) => void;
  /** Told when its state could not be read. */
  readonly failed: (cause: unknown) => void;
  /** Lets go. The wallet is saved and stopped with its last holder; an entry the library has yet to write is then lost. */
  readonly release: () => Promise<void>;
}

interface Sending {
  /** Waits for its coins to be chosen, and gives them back. */
  readonly giveBack: () => Promise<void>;
  left: boolean;
}

const report = (what: string, cause: unknown): void => console.warn(what, nameOf(cause));

class Running {
  readonly over: Promise<WalletEnd>;
  #tellOver!: (end: WalletEnd) => void;
  readonly #identity: OpenWallet;
  readonly #place: SavedPlace;
  readonly #refusals: DustRefusals;
  readonly #opened: Promise<OpenedWallet>;
  readonly #sends = new Set<Sending>();
  #holders = 0;
  /** Counts the sends that began choosing coins, so that a save taken while one began is thrown away. */
  #begun = 0;
  /** The hash of the chain's first block: the saved wallet's own until the chain itself has been asked. */
  #chain: string | null = null;
  #chainAsked = false;
  readonly #parts = new PartsRead();
  #readAgain: 'wallet' | 'dust' | null = null;
  #failure: unknown;
  #mark: WalletMark | null = null;
  #ending: Promise<void> | null = null;
  #mayKeep = true;
  #writing: Promise<unknown> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #watching: { unsubscribe(): void } | undefined;

  constructor(identity: OpenWallet, account: number, refusals: DustRefusals, doors: WalletDoors) {
    this.#identity = identity;
    this.#place = { cache: identity.cache, key: identity.savedStateKey, account };
    this.#refusals = refusals;
    this.over = new Promise((resolve) => {
      this.#tellOver = resolve;
    });
    this.#opened = this.#open(doors);
  }

  get walletId(): string {
    return this.#identity.walletId;
  }

  /** Lets nothing more be saved, and answers once a save under way has ended. */
  async keepNothing(): Promise<void> {
    this.#mayKeep = false;
    await this.#writing;
  }

  get ending(): boolean {
    return this.#ending !== null;
  }

  async hold(): Promise<RunningWallet> {
    this.#holders += 1;
    let held = true;
    const release = async (): Promise<void> => {
      if (!held) return;
      held = false;
      this.#holders -= 1;
      if (this.#holders === 0) await this.end('let-go');
    };
    try {
      const { facade, history } = await this.#opened;
      return {
        facade,
        history,
        parts: this.#parts.known,
        dustReadings: () => this.#parts.dustReadings,
        readAgain: this.#readAgain,
        look: () => this.#look(['shielded', 'unshielded']),
        failure: () => this.#failure,
        over: this.over,
        saveNow: () =>
          withinItsTime(this.#save(true), SAVE_NOW_WITHIN_MS, () => {
            console.warn('A running wallet took too long to save, and what waited for it goes on.');
            return false;
          }),
        send: (choose, giveBack) => this.#send(choose, giveBack),
        untilRead: (parts, stillWanted = () => true) =>
          untilRead(facade, parts, async () => {
            if (stillWanted()) await this.#waitGaveUp();
          }),
        refused: (refusal, dust) => {
          if (this.#refusals.refused(refusal, dust)) this.#marks('dust-read-again', 'the node refused it');
        },
        failed: (cause) => this.#failed(cause),
        release
      };
    } catch (cause) {
      await release();
      throw cause;
    }
  }

  /** Gives back what has not left, saves the wallet unless it may not be, and stops it. */
  end(why: WalletEnd): Promise<void> {
    this.#ending ??= this.#end(why);
    return this.#ending;
  }

  async #open(doors: WalletDoors): Promise<OpenedWallet> {
    const { account } = this.#place;
    await this.#askTheChain();
    const watched: WatchedDust = {
      lookFrom: () => this.#identity.lookFrom?.(account) ?? null,
      foundLate: (pass) => this.#marks('dust-read-again', 'a spend of it was found late', pass),
      onPass: (pass) => {
        this.#refusals.passed();
        this.#passEnded(pass).catch((cause: unknown) => report('A pass over the DUST told nothing.', cause));
      }
    };
    const open = (from: SavedWallet | null) => openedWallet(this.#identity, account, from, watched, doors);
    const row = await readSaved(this.#place, publicKeysOf(this.#identity, account), this.#chain);
    const saved = row === 'dropped' ? null : row;
    if (row === 'dropped') this.#readAgain = 'wallet';
    else if (row?.dust === null) this.#readAgain = 'dust';
    const restored = saved && (await open(saved).catch((cause: unknown) => this.#notRestored(nameOf(cause))));
    if (saved && restored) this.#chain = saved.chain;
    const opened = restored ?? (await open(null));
    /* Nothing has started, so each part is still what was saved. */
    if (saved && restored) this.#parts.restored(await firstValueFrom(restored.facade.state()), saved.asOf);
    this.#watch(opened);
    try {
      await opened.facade.start(seedsFor(this.#identity, account));
    } catch (cause) {
      this.#watching?.unsubscribe();
      await opened.facade.stop();
      throw cause;
    }
    return opened;
  }

  async #notRestored(why: string): Promise<null> {
    this.#readAgain = 'wallet';
    letGoOf('A saved wallet', why);
    await dropSaved(this.#place);
    return null;
  }

  #watch({ facade }: OpenedWallet): void {
    this.#watching = facade.state().subscribe({
      next: (state) => {
        this.#parts.heard(state);
        this.#changed();
      },
      error: (cause: unknown) => this.#failed(cause)
    });
  }

  async #passEnded(pass: DustPass): Promise<void> {
    const opened = await this.#opened.catch(() => {
      /* Whoever holds it was told why. */
      return null;
    });
    if (opened === null) return;
    const dust = await firstValueFrom<StateOf<'dust'>>(opened.facade.dust.state);
    this.#parts.passEnded(dust);
    /* If the wallet has not yet applied this pass, the pass says nothing about what the wallet holds. */
    if (dust.progress.highestIndex === pass.readTo) this.#parts.dustRead(pass);
    if (Date.now() - this.#parts.agreedAt >= LOOK_AGAIN_MS) await this.#look(PARTS);
  }

  /** Moves the time of these parts to now, once the chain says the private one holds as many coins as were ever made; only
   * the public one takes back its word by itself. */
  async #look(parts: readonly WalletPart[]): Promise<void> {
    const at = Date.now();
    try {
      const made = await privateCoinsMade();
      const { facade } = await this.#opened;
      const [shielded, unshielded, dust] = await Promise.all([
        firstValueFrom(facade.shielded.state),
        firstValueFrom(facade.unshielded.state),
        firstValueFrom(facade.dust.state)
      ]);
      const read = Option.getOrNull(coreStateOf(shielded))?.state.firstFree;
      if (made === null || read === undefined || read < made) return;
      /*
       * Having seen as many coins as were ever made does not prove that every spend was read, so each part must also
       * have read to its end.
       */
      if (!shielded.progress.isStrictlyComplete() || !unshielded.progress.isStrictlyComplete()) return;
      this.#parts.agreed({ shielded, unshielded, ...(parts.includes('dust') && { dust }) }, at);
      this.#changed();
    } catch {
      /* Nothing was heard, so the time stays; the next pass looks again. */
    }
  }

  async #end(why: WalletEnd): Promise<void> {
    clearTimeout(this.#timer);
    const opened = await this.#opened.catch(() => {
      /* Whoever holds it was told why. */
      return null;
    });
    this.#watching?.unsubscribe();
    const unsent = [...this.#sends].filter(({ left }) => !left);
    const back = await Promise.all(
      unsent.map(({ giveBack }) =>
        withinItsTime(giveBack(), CHOICE_WITHIN_MS, () => {
          throw new Error('the choice of its coins did not end');
        }).then(
          () => true,
          (cause: unknown) => {
            report('The coins of a send given up were not given back.', cause);
            return false;
          }
        )
      )
    );
    /*
     * When some coins could not be given back, the copy saved before they were chosen is the better one, so it is left
     * in place.
     */
    if (opened !== null && back.every(Boolean) && this.#mark !== 'failed') await this.#save(true);
    await opened?.facade.stop().catch((cause: unknown) => report('A running wallet did not stop cleanly.', cause));
    await this.#writing;
    this.#tellOver(this.#mark ?? why);
  }

  #changed(): void {
    if (this.#timer !== undefined || this.#ending !== null || !this.#mayKeep || this.#mark !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      /* The chain is asked before the save takes its turn, so that no `saveNow` waits behind the question. */
      void this.#askTheChain().then(() => (this.#chainAsked ? this.#save(false) : undefined));
    }, SAVE_EVERY_MS);
  }

  get #choosing(): boolean {
    return [...this.#sends].some(({ left }) => !left);
  }

  /** Saves one at a time. An ordinary save neither starts nor is kept while a send holds coins that have not left. */
  #save(now: boolean): Promise<boolean> {
    const saving = this.#writing
      .then(() => this.#saveOnce(now))
      .catch((cause: unknown) => {
        report('A running wallet was not saved.', cause);
        return false;
      });
    this.#writing = saving;
    return saving;
  }

  /**
   * When only the DUST is marked to be read again, only `saveNow` and the last save still write, and they leave the
   * DUST out.
   */
  async #saveOnce(now: boolean): Promise<boolean> {
    const begun = this.#begun;
    const mayKeep = (): boolean =>
      this.#mayKeep && (now || (this.#mark === null && !this.#choosing && begun === this.#begun));
    if (!mayKeep()) return false;
    if (this.#chain === null) {
      console.warn('A running wallet was not saved: the chain has not yet said which one it is.');
      return false;
    }
    const { texts, facade } = await this.#opened;
    const before = await firstValueFrom(facade.state());
    const taken = await texts();
    const after = await firstValueFrom(facade.state());
    if (!mayKeep()) {
      this.#changed();
      return false;
    }
    const dust = this.#mark === 'dust-read-again' ? null : taken.dust;
    /* A part that changed while it was being saved no longer matches its recorded time, so it is saved without one. */
    const times = this.#parts.timesOf(before, after);
    const asOf = { ...times, dust: dust === null ? null : times.dust };
    return writeSaved(this.#place, { chain: this.#chain, asOf, ...taken, dust });
  }

  /**
   * Asks which chain this is, until it has been answered once. If it is not the chain the saved wallet was read from,
   * that chain is gone and the saved wallet is dropped.
   */
  async #askTheChain(): Promise<void> {
    if (this.#chainAsked) return;
    const chain = await firstBlockHash().catch(() => {
      /* Unread: asked again before the next save. */
      return null;
    });
    if (chain === null) return;
    this.#chainAsked = true;
    if (this.#chain !== null && this.#chain !== chain) this.#marks('read-again', 'the chain it was read from is gone');
    this.#chain = chain;
  }

  async #send<T>(choose: () => Promise<T>, giveBack: (chosen: T) => Promise<void>): Promise<CoinsInHand<T>> {
    if (this.#ending !== null) throw new WalletTakesNoSend('ending');
    if (this.#mark !== null) throw new WalletTakesNoSend(this.#mark);
    this.#begun += 1;
    const choosing = choose();
    let back: Promise<void> | undefined;
    const sending: Sending = {
      left: false,
      giveBack: () =>
        (back ??= (async () => {
          const [choice] = await Promise.allSettled([choosing]);
          if (choice.status === 'fulfilled') await giveBack(choice.value);
        })())
    };
    this.#sends.add(sending);
    const over = (): void => {
      if (!this.#sends.delete(sending)) return;
      if (this.#mark !== null && this.#sends.size === 0) void this.end(this.#mark);
      else this.#changed();
    };
    try {
      return {
        chosen: await choosing,
        leaves: () => {
          if (this.#ending !== null) return false;
          sending.left = true;
          this.#changed();
          return true;
        },
        giveBack: (revert) => {
          if (revert !== undefined) back ??= revert();
          return sending.giveBack().finally(over);
        },
        over
      };
    } catch (cause) {
      over();
      throw cause;
    }
  }

  /** If the indexer answers and the parts still do not move on, the saved copy is what is stuck. */
  async #waitGaveUp(): Promise<void> {
    const answers = await firstBlockHash().then(
      () => true,
      () => {
        /* Silence says nothing of the saved state. */
        return false;
      }
    );
    if (answers && this.#parts.isUnproven && this.#ending === null)
      this.#marks('read-again', 'it did not go on while the chain answered');
  }

  #failed(cause: unknown): void {
    if (this.#mark !== null) return;
    this.#failure = cause;
    report('A running wallet stopped telling its state, and ends.', cause);
    this.#marks('failed');
  }

  /** It ends once no send holds its coins. */
  #marks(mark: WalletMark, why = '', late?: DustPass): void {
    if (this.#mark !== null && MARKS.indexOf(mark) <= MARKS.indexOf(this.#mark)) return;
    this.#mark = mark;
    this.#parts.leave(mark === 'dust-read-again' ? ['dust'] : PARTS, late);
    if (mark === 'read-again') {
      this.#mayKeep = false;
      letGoOf('A saved wallet', why);
      this.#writing = this.#writing.then(() => dropSaved(this.#place));
    } else if (mark === 'dust-read-again') {
      letGoOf('The DUST of a saved wallet', why);
      this.#writing = this.#writing.then(() => dropSavedDust(this.#place));
    }
    if (this.#sends.size === 0) void this.end(mark);
  }
}

const running = new Map<string, Running>();
const refusals = new Map<string, DustRefusals>();

/**
 * The one wallet running for an account of the open wallet. A second caller holds the same one; one that is ending is
 * waited for, so that what it saves is what the next opens from.
 *
 * @throws for an account the pickers do not offer, or when the wallet cannot be made ready.
 */
export async function runningWallet(
  identity: OpenWallet,
  account: number,
  doors: WalletDoors = {}
): Promise<RunningWallet> {
  const name = JSON.stringify([identity.walletId, account]);
  for (;;) {
    const there = running.get(name);
    if (there === undefined) break;
    if (!there.ending) return there.hold();
    await there.over;
  }
  const refused = refusals.get(name) ?? dustRefusals();
  refusals.set(name, refused);
  const begun = new Running(identity, account, refused, doors);
  running.set(name, begun);
  void begun.over.then(() => running.delete(name));
  return begun.hold();
}

/** Ends every running wallet: a send that has not left is given up, and one that has is followed by its own record. */
export async function stopEveryWallet(): Promise<void> {
  /* Whoever waited for one that was ending opens another as it ends. */
  while (running.size > 0) await Promise.all([...running.values()].map((one) => one.end('stopped')));
  refusals.clear();
}

/** Ends the running wallets of one that was taken out of this browser, and leaves no row of it, running or not. */
export async function forgetRunning(
  walletId: string,
  cache: Pick<ReturnType<typeof openWalletCache>, 'forget'>
): Promise<void> {
  const mine = (): readonly Running[] => [...running.values()].filter((one) => one.walletId === walletId);
  do {
    const ending = mine();
    await Promise.all(ending.map((one) => one.keepNothing()));
    await cache.forget(walletId);
    await Promise.all(ending.map((one) => one.end('stopped')));
  } while (mine().length > 0);
}
