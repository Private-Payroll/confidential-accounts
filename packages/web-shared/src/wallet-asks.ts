/** The asks this page makes of the person's own wallet that need no more of it than a press: the window opens in
 * the press and is put away when the ask fails. */

import { US_TO_A_WALLET } from 'vaults-core/core/wallet-sign-in-ask.js';

import { sessionIsLive } from './service-transport.js';
import { askWalletToSignCommittee, type CommitteeAsked } from './wallet-committee.js';
import { walletInThisPage } from './wallet-frame.js';
import { walletQuietlyInThisPage } from './wallet-quiet-frame.js';
import {
  askWalletToSignRecordsKey,
  askWalletWhoHolds,
  type HoldersAsked,
  type HoldersRead,
  type RecordsKeyAsked,
  type RecordsKeySigned
} from './wallet-records-key.js';
import { type Openable, openWalletDialog, type WalletDialog } from './wallet-sign-in.js';

/** Puts a failed journey's wallet away before the page stops saying it waits; safe after anything, since a second
 * close is not a second event. */
export const putAway = (dialog: WalletDialog): void => {
  dialog.giveUp();
};

/** Asks this person's wallet to sign a change to who holds their company's rules, opened in the press. */
export async function signCommitteeChangeFromTheWallet(
  walletOrigin: string,
  ask: Pick<CommitteeAsked, 'company' | 'account' | 'to' | 'contracts'>,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<Awaited<ReturnType<typeof askWalletToSignCommittee>>> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openWalletDialog(view, walletOrigin);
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
    putAway(dialog);
    throw e;
  }
}

/** This person's records key for their seat, signed by their own wallet, with who holds the account as it read it,
 * asked right before a vault's secret is approved; with `firstSecret` the wallet also shows every reader first. */
export async function recordsKeyFromTheWallet(
  walletOrigin: string,
  ask: Pick<RecordsKeyAsked, 'company' | 'account' | 'seat' | 'vault' | 'signingKey' | 'invitedBy' | 'firstSecret'>,
  view: Openable = walletInThisPage(window),
  atOrigin: string = window.location.origin
): Promise<RecordsKeySigned> {
  if (!sessionIsLive()) throw new Error('not signed in');
  const dialog = openWalletDialog(view, walletOrigin);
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
    putAway(dialog);
    throw e;
  }
}

/** The indexer this person's wallet last named in an answer it completed in this tab, or null until it names one. */
let walletsIndexer: { readonly indexerUri: string; readonly indexerWsUri: string } | null = null;

/** The indexer this person's wallet last named in this tab, or null until it has named one. */
export const walletsIndexerNamed = (): typeof walletsIndexer => walletsIndexer;

/** Keeps the indexer the wallet named in an answer it completed, whichever ask it answered. */
export const theWalletNamedItsIndexer = (named: NonNullable<typeof walletsIndexer>): void => {
  walletsIndexer = named;
};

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
