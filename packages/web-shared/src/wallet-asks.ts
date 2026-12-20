/** The asks this page makes of the person's own wallet that need no more of it than a press, and how the page
 * shows it is waiting for one: the window opens in the press and is put away when the ask fails. */
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';

import { sessionIsLive } from './service-transport.js';
import { askWalletToPay } from './wallet-balance.js';
import { askWalletToSignCommittee, type CommitteeAsked } from './wallet-committee.js';
import { walletInThisPage, walletQuietlyInThisPage } from './wallet-frame.js';
import {
  askWalletToSignRecordsKey,
  askWalletWhoHolds,
  type HoldersAsked,
  type HoldersRead,
  type RecordsKeyAsked,
  type RecordsKeySigned
} from './wallet-records-key.js';
import { type Openable, openWalletDialog, US_TO_A_WALLET, type WalletDialog } from './wallet-sign-in.js';

/* A person who sees nothing change after a press presses again, and a second press is a second ask: every ask opens its
 * dialog through `openTheWallet`, so the screen, subscribed once, draws the wait and its way out. */
type WalletWaiting = (dialog: WalletDialog | null) => void;

const watching = new Set<WalletWaiting>();

/** Returns the way to stop watching. Call it from an effect's cleanup. */
export function onWalletWaiting(watch: WalletWaiting): () => void {
  watching.add(watch);
  return () => {
    watching.delete(watch);
  };
}

const nowWaiting = (dialog: WalletDialog | null): void => {
  for (const watch of watching) watch(dialog);
};

/** Opens the wallet's window; every caller calls this before its first `await`. `already` is the dialog a longer
 * journey opened in its own press, so its second half opens no second window. */
export function openTheWallet(view: Openable, walletOrigin: string, already?: WalletDialog): WalletDialog {
  const dialog = already ?? openWalletDialog(view, walletOrigin);
  nowWaiting(dialog);
  return dialog;
}

/** Nothing is waiting on a wallet any more, however it ended. */
export const doneWaiting = (): void => {
  nowWaiting(null);
};

/** Announces a dialog a journey opened itself, so its wait offers a stop that refuses the ask in flight.
 * @returns the way to stop announcing; call it when the journey ends. */
export function showWaitingFor(dialog: WalletDialog): () => void {
  nowWaiting(dialog);
  return doneWaiting;
}

/** Puts a failed journey's wallet away before the page stops saying it waits; safe after anything, since a second
 * close is not a second event. */
export const putAway = (dialog: WalletDialog): void => {
  dialog.giveUp();
};

/** Asks this person's wallet to put in the coins a deposit needs, opened in the press. */
export async function payIntoAVaultFromTheWallet(
  walletOrigin: string,
  ask: { company: CompanyLabel; account: AccountAddress; vault: VaultAddress; transaction: string },
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin,
  already?: WalletDialog
): Promise<{ transaction: string; leaves: readonly unknown[] }> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openTheWallet(view, walletOrigin, already);
  try {
    return await askWalletToPay(
      view,
      walletOrigin,
      {
        ...ask,
        atOrigin,
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns
      },
      dialog
    );
  } catch (e) {
    if (!already) putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** Asks this person's wallet to sign a change to who holds their company's rules, opened in the press. */
export async function signCommitteeChangeFromTheWallet(
  walletOrigin: string,
  ask: Pick<CommitteeAsked, 'company' | 'account' | 'to' | 'contracts'>,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin,
  already?: WalletDialog
): Promise<Awaited<ReturnType<typeof askWalletToSignCommittee>>> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openTheWallet(view, walletOrigin, already);
  try {
    return await askWalletToSignCommittee(
      view,
      walletOrigin,
      {
        ...ask,
        atOrigin,
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns
      },
      dialog
    );
  } catch (e) {
    if (!already) putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** This person's records key for their seat, signed by their own wallet, with who holds the account as it read it,
 * asked right before a vault's secret is approved; with `firstSecret` the wallet also shows every reader first. */
export async function recordsKeyFromTheWallet(
  walletOrigin: string,
  ask: Pick<RecordsKeyAsked, 'company' | 'account' | 'seat' | 'vault' | 'signingKey' | 'invitedBy' | 'firstSecret'>,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin,
  already?: WalletDialog
): Promise<RecordsKeySigned> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openTheWallet(view, walletOrigin, already);
  try {
    return await askWalletToSignRecordsKey(
      view,
      walletOrigin,
      {
        ...ask,
        atOrigin,
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns
      },
      dialog
    );
  } catch (e) {
    if (!already) putAway(dialog);
    throw e;
  } finally {
    doneWaiting();
  }
}

/** The indexer this person's wallet last named in an answer it completed in this tab, or null until it names one. */
let walletsIndexer: { readonly indexerUri: string; readonly indexerWsUri: string } | null = null;

/** The indexer this person's wallet last named in this tab, or null until it has named one. */
export const walletsIndexerNamed = (): typeof walletsIndexer => walletsIndexer;

/** The indexer the wallet named belongs to the sign-in it was learnt in, so it is dropped with that sign-in. */
export const forgetTheWalletsIndexer = (): void => {
  walletsIndexer = null;
};

/** Who holds the company now, as this person's own wallet reads the chain: asked with no press in a frame nobody sees,
 * afresh for every read that believes a filing. */
export async function holdersFromTheWallet(
  walletOrigin: string,
  ask: Pick<HoldersAsked, 'company' | 'account' | 'foundingSealed' | 'roles'>,
  view: Openable = walletQuietlyInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<HoldersRead> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openWalletDialog(view, walletOrigin);
  try {
    const read = await askWalletWhoHolds(
      view,
      walletOrigin,
      {
        ...ask,
        atOrigin,
        name: US_TO_A_WALLET.name,
        rdns: US_TO_A_WALLET.rdns
      },
      dialog
    );
    if (read.indexer !== null) walletsIndexer = read.indexer;
    return read;
  } finally {
    putAway(dialog);
  }
}
