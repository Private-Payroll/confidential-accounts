/** The ways back of a wallet kept here, read once, for a test that draws no screen. */
import { WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { type WaysBack, waysIn } from '../accounts/can-come-back.js';

export function waysBackOf(walletId: string): WaysBack {
  const rows = walletStore().of(walletId);
  return waysIn(
    walletId,
    rows.drawn(WalletKinds.words),
    rows.drawn(WalletKinds.pieces),
    rows.drawn(WalletKinds.piecesUsed)
  );
}
