/** The conversions of this page: starting one, looking for one, and the one state the screens draw. */
import { allKept } from './kept.js';
import { endOf } from './wallets/end-of.js';
import {
  type Asked,
  type Conversion,
  type ConversionEnd,
  isKept,
  type Next,
  type PageWallet,
  type Running,
  type RunStep,
  type WalletName,
  type Wanted,
  type Way
} from './wallets/wallet.js';

/**
 * A kept payment that this browser cannot read. While it is there, no new payment of that token, in that direction, can
 * start with that wallet.
 */
export interface UnreadRecord {
  readonly wallet: WalletName;
  readonly way: Way;
  readonly token: string;
}

/** What this browser keeps of conversions not yet known to be over. */
export type Unfinished =
  | { readonly of: 'reading' }
  | {
      readonly of: 'read';
      /** The newest first. */
      readonly conversions: readonly Conversion[];
      readonly notRead: readonly UnreadRecord[];
    }
  /** This browser's record cannot be read at all, so nothing new may start. */
  | { readonly of: 'not-read' };

/** What the page is doing with a conversion, or what became of the last one it was asked about. */
export type Now =
  | { readonly of: 'idle' }
  /**
   * `what` is the conversion being asked about. For a new payment that is not kept yet, it is what the person chose on
   * the form.
   */
  | { readonly of: 'running'; readonly what: Wanted | Conversion; readonly step: RunStep }
  | { readonly of: 'ended'; readonly what: Wanted | Conversion; readonly end: ConversionEnd };

/**
 * The one state the screens draw. Each change makes a new object, because `useSyncExternalStore` compares by identity.
 */
export interface ConversionState {
  readonly now: Now;
  readonly unfinished: Unfinished;
  /** The public ids of the tokens this browser has converted, which name private tokens that are not on the list. */
  readonly converted: readonly string[];
}

/**
 * Each call answers one press. None of them throws: what went wrong is in the state. While one runs, `start` and `next`
 * do nothing.
 */
export interface Conversions {
  readonly state: () => ConversionState;
  /** Calls `changed` at each change of the state, and returns the way to stop. */
  readonly watch: (changed: () => void) => () => void;
  /** Reads what this browser keeps. Call it when the page opens, and again where another tab may have changed it. */
  readonly read: () => Promise<void>;
  /**
   * Starts a new payment. It is refused while an earlier payment of the same token, in the same direction and wallet,
   * is unfinished.
   */
  readonly start: (wallet: PageWallet, wanted: Wanted) => Promise<void>;
  /**
   * Does what the last end offered. `same` sends this same payment again, `look` only asks what became of it, and
   * `clear` stops keeping it as unfinished.
   */
  readonly next: (wallet: PageWallet, conversion: Conversion, what: Exclude<Next, 'new'>) => Promise<void>;
  /**
   * Stops waiting for the payment that is running. The wallet may still finish it, so the page then offers only to look
   * for it.
   */
  readonly stopWaiting: () => void;
  /** Takes the end off the screen and shows the form again. An unfinished payment stays kept. */
  readonly done: () => void;
}

/** Whether the end on screen is of this very conversion. */
const isAbout = (now: Now, { id }: Conversion): now is Extract<Now, { of: 'ended' }> =>
  now.of === 'ended' && isKept(now.what) && now.what.id === id;

/** The page's conversions, over what this browser keeps. Make one for the whole page. */
export function conversions(): Conversions {
  let state: ConversionState = { now: { of: 'idle' }, unfinished: { of: 'reading' }, converted: [] };
  const watching = new Set<() => void>();
  const set = (more: Partial<ConversionState>): void => {
    state = { ...state, ...more };
    for (const changed of [...watching]) changed();
  };

  let reads = 0;
  const read = async (): Promise<void> => {
    const mine = (reads += 1);
    const kept = await allKept().catch(() => {
      /* Said on the screen as a record that cannot be read, which stops every new payment. */
      return null;
    });
    /* A later read has started since, so this older answer is dropped. */
    if (mine !== reads) return;
    if (kept === null) return set({ unfinished: { of: 'not-read' } });
    const { unfinished, notRead, converted } = kept;
    return set({ unfinished: { of: 'read', conversions: unfinished, notRead }, converted });
  };

  /*
   * Counts runs, so that only the newest one draws on the screen. A run the person stopped waiting for goes on, but no
   * longer draws.
   */
  let shown = 0;
  const run = async (what: Wanted | Conversion, go: (running: Running) => Promise<Asked>): Promise<void> => {
    if (state.now.of === 'running') return;
    const mine = (shown += 1);
    let about = what;
    const at = (step: RunStep): void => {
      if (mine === shown) set({ now: { of: 'running', what: about, step } });
    };
    at('asking');
    const { conversion, end } = await go({
      step: at,
      begun: (kept) => {
        about = kept;
        at('asking');
      }
    }).catch(() => ({ conversion: null, end: endOf('not-known', null, ['look']) }));
    if (conversion !== null) about = conversion;
    await read();
    /*
     * If the person stopped waiting, the screen says "we cannot tell yet". What is learned later about that same
     * payment still replaces it.
     */
    if (mine === shown || (isKept(about) && isAbout(state.now, about))) set({ now: { of: 'ended', what: about, end } });
  };

  const isOffered = (conversion: Conversion, what: Next): boolean =>
    isAbout(state.now, conversion) && state.now.end.next.includes(what);

  const clear = async (wallet: PageWallet, conversion: Conversion): Promise<void> => {
    const isOver = await wallet.clear(conversion).catch(() => {
      /* What was not let go of stays, and the screen says so. */
      return false;
    });
    await read();
    if (isAbout(state.now, conversion))
      set({
        now: isOver ? { of: 'idle' } : { of: 'ended', what: conversion, end: endOf('not-known', 'not-saved', ['look']) }
      });
  };

  return {
    state: () => state,
    watch: (changed) => {
      watching.add(changed);
      return () => {
        watching.delete(changed);
      };
    },
    read,
    start: (wallet, wanted) => run(wanted, (running) => wallet.convert(wanted, running)),
    next: async (wallet, conversion, what) => {
      if (state.now.of === 'running' || wallet.name !== conversion.wallet) return;
      const its = async (end: Promise<ConversionEnd>): Promise<Asked> => ({ conversion, end: await end });
      const { again } = wallet;
      if (what === 'look') await run(conversion, (running) => its(wallet.look(conversion, running)));
      else if (!isOffered(conversion, what)) return;
      else if (what === 'clear') await clear(wallet, conversion);
      else if (again !== null) await run(conversion, (running) => its(again(conversion, running)));
    },
    stopWaiting: () => {
      const { now } = state;
      /* Before the payment is kept, nothing has been asked of the wallet, so there is nothing to look for. */
      if (now.of !== 'running' || !isKept(now.what)) return;
      shown += 1;
      set({ now: { of: 'ended', what: now.what, end: endOf('not-known', 'stopped-waiting', ['look']) } });
    },
    done: () => {
      if (state.now.of === 'ended') set({ now: { of: 'idle' } });
    }
  };
}
