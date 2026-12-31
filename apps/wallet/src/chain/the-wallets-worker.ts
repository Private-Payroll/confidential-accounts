/** The one worker of the wallet open on this page. */
import type { Identity } from 'midnight-identity';
import { savedStateKeyOf } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { openSendsFrom } from './pending.js';
import { type WalletWorker, walletWorker, WalletWorkerGone, type WalletWorkerLike } from './wallet-worker-client.js';

let here: { readonly identity: Identity; readonly worker: WalletWorker } | null = null;
let lastStopped: Promise<void> = Promise.resolve();

/** Tells the worker of each change to where the payments still open left from. */
function followedSends(walletId: string, worker: WalletWorker): () => void {
  const said = (): string => JSON.stringify([...openSendsFrom(walletId)].map(([account, at]) => [account, String(at)]));
  let last = said();
  return walletStore().subscribe(() => {
    const now = said();
    if (now === last) return;
    last = now;
    worker.openSendsChanged();
  });
}

/**
 * Makes ready the worker of a wallet just opened, whose process starts at its first ask and after the one before has stopped.
 *
 * @param spawn Lets a test answer in the worker's place.
 * @returns What lets go of it: from that call on nothing leaves the wallet, and its worker gives back, saves and stops.
 */
export function openTheWalletsWorker(identity: Identity, walletId: string, spawn?: () => WalletWorkerLike): () => void {
  const savedStateKey = savedStateKeyOf(identity);
  const openSends = () => openSendsFrom(walletId);
  const moneyAt = (account: number) => identity.moneyAt(account);
  const worker = walletWorker({ walletId, savedStateKey, moneyAt, openSends, startsAfter: lastStopped }, spawn);
  const stopFollowing = followedSends(walletId, worker);
  const mine = { identity, worker };
  here = mine;
  return () => {
    if (here === mine) here = null;
    stopFollowing();
    lastStopped = Promise.all([lastStopped, worker.stop()]).then(() => {
      savedStateKey.fill(0);
    });
  };
}

/** Resolves once every worker let go of so far has given its last answers, and they are written down. */
export const theLastHasStopped = (): Promise<void> => lastStopped;

/** @throws WalletWorkerGone for a wallet that is not the one open. */
export function theWalletsWorker(identity: Identity): WalletWorker {
  if (here?.identity !== identity) throw new WalletWorkerGone('this wallet was closed', false);
  return here.worker;
}
