// What this browser's wallets add up to, as the phase the screens draw.
import type { Identity, Secret } from 'midnight-identity';
import { passkeysAvailable } from 'midnight-identity/browser';
import type { Standing, StorageFailure } from 'midnight-identity/store';
import { StorageError, walletIdOf } from 'midnight-identity/store';
import { useEffect, useLayoutEffect } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { walletNameOf } from '../accounts/wallet-names.js';
import { heldWallets, lookOn, openWalletId } from '../accounts/wallets-held.js';
import { openTheWalletsWorker, theLastHasStopped } from '../chain/the-wallets-worker.js';

/** Why the last passkey opened nothing: the person did not use it, or it cannot open the wallet a window named. */
export type PasskeyRefused = 'not-used' | 'none-here' | 'other-wallet';

/** The open wallet's keys, held in memory alone. */
interface Open {
  readonly identity: Identity;
  readonly secret: Secret;
}

export type Phase =
  /* The wallets of this browser are being read; it ends within five seconds. */
  | { readonly name: 'opening' }
  /* The browser gave no wallet to read, and `code` says why. */
  | { readonly name: 'closed'; readonly code: StorageFailure }
  /* The browser cannot use passkeys. */
  | { readonly name: 'unsupported' }
  | { readonly name: 'welcome' }
  /* A wallet is stored, and only a passkey it has, its words or its pieces open it; `itself` when nobody used it and it locked itself. */
  | { readonly name: 'locked'; readonly itself?: true }
  | ({ readonly name: 'unlocked' } & Open)
  /* Covered, while it is looked at whether the wallet is kept in this browser; only then does its root go. */
  | ({ readonly name: 'locking'; readonly itself: boolean } & Open)
  /* The open wallet is no longer in this browser, or its row `wontOpen`, and this tab may hold the last copy. */
  | ({ readonly name: 'gone'; readonly proved: boolean; readonly wontOpen?: true } & Open)
  /* A stored wallet nothing can open, which one, and why. */
  | { readonly name: 'broken'; readonly walletId: string; readonly code: StorageFailure };

/** The phase with no wallet open in this window. */
export function derivePhase(): Phase {
  if (!passkeysAvailable()) return { name: 'unsupported' };
  const { state, error } = walletStore().standing();
  if (state === 'opening') return { name: 'opening' };
  if (state === 'closed') return { name: 'closed', code: error?.code ?? 'refused' };
  const here = lookOn();
  const wallet = walletStore()
    .wallets()
    .find(({ id }) => id === here);
  if (wallet === undefined) return { name: 'welcome' };
  if (wallet.state === 'newer') return { name: 'closed', code: 'newer' };
  if (wallet.state === 'damaged') return { name: 'broken', walletId: here, code: 'damaged' };
  return { name: 'locked' };
}

/** The phase of a wallet that no retry opens, or null for any other failure. */
export const brokenBy = (cause: unknown, walletId: string): Phase | null =>
  cause instanceof StorageError && (cause.code === 'unopenable' || cause.code === 'damaged')
    ? { name: 'broken', walletId, code: cause.code }
    : null;

/** Says which wallets this browser holds, for a refusal that has to leave the person somewhere to go. */
export function describeWhatIsHeld(): string {
  const held = heldWallets();
  if (held.length === 0) return 'This browser holds no wallet at all.';
  const names = held.map((wallet, i) => walletNameOf(wallet.id) ?? `wallet ${i + 1}`);
  return held.length === 1
    ? `This browser holds one wallet: ${names[0]}.`
    : `This browser holds ${held.length} wallets: ${names.join(', ')}.`;
}

/** One row of the list of wallets this browser holds. */
export interface HeldWalletView {
  readonly id: string;
  /** Null for a wallet that was never named. */
  readonly name: string | null;
  /** True for the wallet this window is looking at, open or locked. */
  readonly current: boolean;
}

const sameEntry = (a: Phase, b: Phase): boolean =>
  a.name === b.name &&
  (a.name !== 'closed' || (b.name === 'closed' && a.code === b.code)) &&
  (a.name !== 'broken' || (b.name === 'broken' && a.walletId === b.walletId && a.code === b.code));

/**
 * The phase after the store changed. A wallet that was forgotten, here or in another tab, is let go at once; one found gone
 * in any other way is kept, behind its cover.
 *
 * @param standing as it was when the store spoke: a forget can be over before this runs.
 * @param busy whether a ceremony is running here, which sets the phase itself when it ends.
 */
export function phaseAfter(now: Phase, standing: Standing, busy: boolean): Phase {
  if ('secret' in now) {
    const id = walletIdOf(now.secret);
    if (standing.forgotten.includes(id) || !heldWallets().some((held) => held.id === id)) return derivePhase();
    if (standing.gone.includes(id))
      return now.name === 'gone' ? now : { name: 'gone', identity: now.identity, secret: now.secret, proved: false };
    // Its row is there and does not open, so nothing the store says of it gives the root back.
    if (now.name === 'gone' && now.wontOpen === true) return now;
    if (standing.state === 'closed') return derivePhase();
    return now.name === 'gone' && !busy ? derivePhase() : now;
  }
  if (busy) return now;
  const next = derivePhase();
  // A wallet that would not open stays said until something is done about it, for its row alone looks whole; but never once
  // this window looks at another wallet.
  if (now.name === 'broken' && now.walletId === openWalletId() && next.name === 'locked') return now;
  return sameEntry(now, next) ? now : next;
}

/** The wallet a phase speaks of, which is the only one its screen may forget. */
export const walletOf = (phase: Phase): string =>
  'secret' in phase ? walletIdOf(phase.secret) : phase.name === 'broken' ? phase.walletId : openWalletId();

/**
 * Has a wallet's worker run while the wallet is open, and closes both however it is left: the worker as the new screen is
 * drawn, so that nothing leaves a wallet already seen as closed or gone, and the root once the worker's last answers are kept.
 */
export function useClosedWithItsRoot(phase: Phase): void {
  const open = 'secret' in phase ? walletIdOf(phase.secret) : null;
  const identity = phase.name === 'unlocked' ? phase.identity : null;
  useEffect(() => {
    if (open === null) return undefined;
    return () => {
      void theLastHasStopped().then(walletStore().closerOf(open));
    };
  }, [open]);
  useLayoutEffect(
    () => (identity === null || open === null ? undefined : openTheWalletsWorker(identity, open)),
    [identity, open]
  );
}
