/**
 * The fee payer's wallet held in one place, built again in the background when its DUST stops following the chain, and
 * handed over only between two payments, so no payment is balanced by one wallet and finished by another.
 */
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { dustViewCovers } from 'vaults-core/midnight/fee-payer-view.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';

import { type PayerDust, saveWalletState, setSavedDustAside } from './dust-wallet.js';
import { feePayerViewOf } from './funded-wallets.js';
import { writeLastFee } from './last-fee-given.js';
import { bringUpWallet, type LiveWallet } from './wallet-bringup.js';

interface Stream {
  subscribe(told: { next: () => void; error: (e: unknown) => void }): { unsubscribe(): void };
}
/** What of a facade says that its reading of the chain failed. */
interface Watched {
  state?(): Stream;
  readonly dust?: { readonly state?: Stream };
}

/** The parts of a running wallet the sponsor uses: the provider, its facade, and its two balances. */
export interface HeldParts<Provider = unknown, Facade extends Watched = Watched> {
  readonly provider: Provider;
  readonly facade: Facade;
  /** What the DUST part says of itself; without it no DUST is ever read again on a sign. */
  readonly payerDust?: PayerDust;
  dust(): bigint;
  night(): bigint;
  stop?(): void;
}

export interface FeePayerHolder<Parts extends HeldParts = HeldParts> {
  /** The wallet every payment is made with until the next hand-over. */
  current(): Parts;
  /** Starts building the wallet again in the background, once; a second call while one is building does nothing. */
  recover(why: string): void;
  /** Whether a wallet built again waits to be handed over. */
  waits(): boolean;
  /**
   * Told of a paid transaction the chain never showed by its deadline, with this wallet's coins in it. A coin in two of
   * them is asked of the chain once, and the DUST is read again only when the chain shows that coin spent.
   */
  neverLanded(transaction: object, coins: readonly bigint[]): void;
  /** Writes down until when a fee given can land, whatever else is under way, for the next start of the service. */
  feeGiven(until: number): Promise<void>;
  /** Until when the last fee given can land, an earlier run's included; null when none was. */
  lastFeeEnds(): number | null;
  /** Until when no fee is given, because the wallet brought up does not know which coins an earlier run gave away. */
  noFeeBefore(): number | null;
  /**
   * Hands over a wallet built since the last payment, if there is one, and answers it; null when there was none.
   * Called only between two payments.
   */
  settle(): Parts | null;
  /** Saves the current wallet's state, so a restart of the service starts from it; never while a rebuild is under way. */
  save(): Promise<void>;
  /**
   * Reads the wallet's DUST height against the chain's every `everyMs`; a height that stays below the chain's for
   * `STUCK_MS` starts a rebuild. The wallet's own streams do not report a reading that has died, so this is what does.
   */
  watchHeight(
    read: () => Promise<{ readonly applied: bigint | null; readonly tip: bigint }>,
    everyMs?: number
  ): () => void;
}

export interface HolderDeps<Parts extends HeldParts = HeldParts> {
  /** Builds the wallet again; `fromTheChain` sets its saved DUST aside first. */
  readonly rebuild: (fromTheChain: boolean) => Promise<Parts>;
  readonly save: (parts: Parts) => Promise<unknown>;
  /** Writes down until when the last fee given can land. */
  readonly feeGiven: (until: number) => void;
  readonly note: (line: string) => void;
  readonly now?: () => number;
}

/** A failure this soon after the last rebuild means the saved state fails the same way, so the next rebuild reads the chain. */
export const AGAIN_SOON_MS = 30 * 60_000;

/** The least time between two readings of the DUST from the chain: each may take half an hour and thousands of answers. */
export const DUST_READ_AGAIN_EVERY_MS = 60 * 60_000;

/** How long the wallet's DUST height may stay below the chain's, without moving, before the wallet is built again. */
export const STUCK_MS = 5 * 60_000;

const say = (e: unknown): string => messageOf(e).slice(0, 200);

/** The coins in a paid transaction the chain never showed, each with that transaction, for one wallet. */
function coinsInDoubt(watch: PayerDust | undefined, spent: (why: string) => void, note: (line: string) => void) {
  const doubted = new Map<bigint, object>();
  const ask = async (coin: bigint): Promise<void> => {
    try {
      const shown = await watch?.chainShowsSpent(coin);
      if (shown === true) spent('the chain shows a DUST coin spent that this wallet still paid two fees from');
      else doubted.delete(coin);
    } catch (e) {
      note(`whether a DUST coin is spent was asked and not answered (${say(e)}); its next lost fee asks again`);
    }
  };
  return (transaction: object, coins: readonly bigint[]): void => {
    for (const coin of coins) {
      const before = doubted.get(coin) ?? transaction;
      doubted.set(coin, transaction);
      if (before !== transaction) void ask(coin);
    }
  };
}

/** Holds the fee payer's wallet; `first` is the wallet the service brought up. */
export function feePayerHeld<Parts extends HeldParts>(first: Parts, deps: HolderDeps<Parts>): FeePayerHolder<Parts> {
  const now = deps.now ?? Date.now;
  let current = first;
  let built: Parts | null = null;
  let readFromTheChain = false;
  let building: Promise<void> | null = null;
  let lastRebuiltAt: number | null = null;
  let dustReadAt: number | null = null;
  /** Why the current wallet's DUST is to be read again, and what waits for the hour to pass. */
  let misread: string | null = null;
  let due: ReturnType<typeof setTimeout> | undefined;
  let doubt = inDoubtOf(first);
  const noFeeBefore = first.payerDust?.noFeeBefore ?? null;
  let lastFeeEnds = first.payerDust?.lastFeeEnds ?? null;
  let saving: Promise<void> = Promise.resolve();
  const watches: { unsubscribe(): void }[] = [];

  const build = (why: string, fromTheChain: boolean): void => {
    deps.note(
      `building the fee payer's wallet again ${fromTheChain ? 'with its DUST read from the chain' : 'from its saved state'}: ${why}`
    );
    readFromTheChain = fromTheChain;
    if (fromTheChain) dustReadAt = now();
    building = (async () => {
      try {
        await saving;
        built = await deps.rebuild(fromTheChain);
        deps.note("the fee payer's wallet is built again; the next fee is paid with it");
      } catch (e) {
        deps.note(
          `building the fee payer's wallet again failed (${say(e)}); the next failure tries again, reading the chain itself`
        );
      } finally {
        lastRebuiltAt = now();
        building = null;
      }
      readDustWhenDue();
    })();
  };

  function readDustWhenDue(): void {
    if (misread === null || building !== null || built !== null) return;
    const wait = dustReadAt === null ? 0 : dustReadAt + DUST_READ_AGAIN_EVERY_MS - now();
    if (wait <= 0) {
      build(misread, true);
      return;
    }
    const at = new Date(now() + wait).toLocaleTimeString();
    deps.note(`${misread}: its DUST is read from the chain at ${at}, an hour after the last reading`);
    clearTimeout(due);
    due = setTimeout(readDustWhenDue, wait);
    due.unref();
  }

  function readDustAgain(why: string): void {
    if (misread !== null) return;
    misread = why;
    readDustWhenDue();
  }

  /* A word on a wallet that was let go says nothing about the one that took over. */
  function inDoubtOf(parts: Parts) {
    const spent = (why: string) => {
      if (current === parts) readDustAgain(why);
    };
    return coinsInDoubt(parts.payerDust, spent, deps.note);
  }

  const holder: FeePayerHolder<Parts> = {
    current: () => current,
    recover: (why) => {
      if (building !== null || built !== null) return;
      build(why, lastRebuiltAt !== null && now() - lastRebuiltAt < AGAIN_SOON_MS);
    },
    waits: () => built !== null,
    neverLanded: (transaction, coins) => doubt(transaction, coins),
    feeGiven: (until) => {
      const last = Math.max(until, lastFeeEnds ?? until);
      lastFeeEnds = last;
      saving = saving.then(() => {
        try {
          deps.feeGiven(last);
        } catch (e) {
          deps.note(`until when a fee given can land was not written down (${say(e)})`);
        }
      });
      return saving;
    },
    lastFeeEnds: () => lastFeeEnds,
    noFeeBefore: () => (noFeeBefore !== null && now() < noFeeBefore ? noFeeBefore : null),
    settle: () => {
      if (built === null) return null;
      const old = current;
      current = built;
      built = null;
      doubt = inDoubtOf(current);
      /* A wallet built from its saved state may hold the very coin the sign was about. */
      if (readFromTheChain) misread = null;
      clearTimeout(due);
      watch(current);
      readDustWhenDue();
      try {
        old.stop?.();
      } catch {
        /* the old wallet is already being let go; its own stop failing changes nothing here */
      }
      void holder.save();
      return current;
    },
    save: () => {
      if (building !== null || built !== null) return saving;
      const parts = current;
      saving = saving.then(async () => {
        try {
          await deps.save(parts);
        } catch (e) {
          deps.note(`the fee payer's state was not saved (${say(e)})`);
        }
      });
      return saving;
    },
    watchHeight: (read, everyMs = 60_000) => {
      let last: bigint | null = null;
      let since = now();
      const timer = setInterval(() => {
        void read().then(
          ({ applied, tip }) => {
            if (dustViewCovers(applied, tip)) {
              last = applied;
              since = now();
              return;
            }
            if (applied !== last) {
              last = applied;
              since = now();
              return;
            }
            if (now() - since >= STUCK_MS) {
              since = now();
              holder.recover(`its DUST height stayed at ${String(applied)} below the chain's ${String(tip)}`);
            }
          },
          () => {
            /* an indexer that does not answer says nothing about the wallet; the next reading asks again */
          }
        );
      }, everyMs);
      (timer as { unref?: () => void }).unref?.();
      return () => clearInterval(timer);
    }
  };

  function watch(parts: HeldParts): void {
    for (const w of watches.splice(0)) {
      try {
        w.unsubscribe();
      } catch {
        /* already closed */
      }
    }
    const failed = (part: string) => (e: unknown) => holder.recover(`its ${part} failed (${say(e)})`);
    const facadeState = parts.facade?.state?.();
    if (facadeState?.subscribe) watches.push(facadeState.subscribe({ next: () => undefined, error: failed('wallet') }));
    const dustState = parts.facade?.dust?.state;
    if (dustState?.subscribe) watches.push(dustState.subscribe({ next: () => undefined, error: failed('DUST part') }));
    const late = parts.payerDust?.foundLate;
    if (late === undefined) return;
    const foundLate = () => readDustAgain('a DUST spend was found late, and its change is missing');
    if (late.aborted) foundLate();
    late.addEventListener('abort', foundLate);
    watches.push({ unsubscribe: () => late.removeEventListener('abort', foundLate) });
  }
  watch(current);
  return holder;
}

/** Where a wallet's state is kept on this machine: the seed it was brought up from, its network, and the repository. */
export interface HeldWalletStore {
  readonly seed: string;
  readonly network: NetworkName;
  readonly root: string;
}

/** The parts of a wallet the service brought up, as the holder keeps them; stopping them stops the wallet. */
type LiveHeld = HeldParts<LiveWallet['wallet'], LiveWallet['wallet']['wallet']>;
const heldPartsOf = (live: LiveWallet): LiveHeld => ({
  provider: live.wallet,
  facade: live.wallet.wallet,
  payerDust: live.payerDust,
  dust: () => live.dust(),
  night: () => live.night(),
  stop: () => {
    live.stop();
    void live.wallet.stop().catch(() => undefined);
  }
});

/**
 * Holds the wallet the service brought up: a rebuild brings it up again with `bringUp`, from the chain itself by first
 * setting its saved DUST aside; its state is saved where `store` names.
 */
export function feePayerHeldFrom(
  first: LiveWallet,
  bringUp: () => Promise<LiveWallet>,
  store: HeldWalletStore,
  note: (line: string) => void
): FeePayerHolder<LiveHeld> {
  const holder = feePayerHeld(heldPartsOf(first), {
    rebuild: async (fromTheChain) => {
      if (fromTheChain) note(setSavedDustAside(store.root, store.network, store.seed));
      return heldPartsOf(await bringUp());
    },
    save: (parts) => saveWalletState(parts.provider, store.seed, store.network, store.root),
    feeGiven: (until) => writeLastFee(store.root, store.network, store.seed, until),
    note
  });
  holder.watchHeight(async () => {
    const view = feePayerViewOf(holder.current().facade);
    if (!view) throw new Error("the fee payer's wallet has no DUST view to read");
    const tip = await view.tip();
    return { applied: view.applied(), tip };
  });
  return holder;
}

/**
 * Brings up the wallet that pays and holds it, as every process that pays does: what it read is kept at once, because a
 * run closed before its first fee would otherwise lose the whole read.
 *
 * @param logger What the wallet's own library writes to.
 * @param cfg The network's configuration, as the test environment gives it.
 * @param store The wallet's seed, and where its state is kept.
 * @param note Told how the bring-up goes, and later why the wallet is built again.
 * @returns The wallet as it was brought up, and what holds it from then on.
 */
export async function heldFeePayer(
  logger: unknown,
  cfg: unknown,
  store: HeldWalletStore,
  note: (line: string) => void
): Promise<{ live: LiveWallet; holder: FeePayerHolder<LiveHeld> }> {
  const bringUp = () =>
    bringUpWallet(logger, cfg, store.seed, store.network, store.root, {
      withDust: true,
      requireDust: true,
      onNote: note
    });
  const live = await bringUp();
  await saveWalletState(live.wallet, store.seed, store.network, store.root);
  note(`the wallet that pays holds ${live.night()} NIGHT and ${live.dust()} DUST`);
  return { live, holder: feePayerHeldFrom(live, bringUp, store, note) };
}
