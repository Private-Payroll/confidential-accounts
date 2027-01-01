// What another device sent, opened. Loaded when it comes: most wallets never arrive this way.
import type { PairingRequest, SealedKeys, Secret } from 'midnight-identity';
import { acceptKeys } from 'midnight-identity';
import { BundleRefused, rowsIn } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import type { CameWithIt } from './arriving.js';

/** @throws PairingError when it does not open, or nobody said that the numbers match. */
export async function openedFromDevice(
  request: PairingRequest,
  revealed: string,
  sealed: SealedKeys
): Promise<{ readonly secret: Secret; readonly came: CameWithIt }> {
  const { secret, bundle } = acceptKeys(request, revealed, sealed, Date.now());
  try {
    return { secret, came: await rowsIn(bundle, 'pairing', walletStore().kinds) };
  } catch (cause) {
    if (!(cause instanceof BundleRefused)) throw cause;
    console.warn('The records that came with this wallet could not be read.', cause);
    return { secret, came: null };
  }
}
