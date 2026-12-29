/** The live chain's side of reading a balance and paying. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import type { Identity } from 'midnight-identity/keys/derivation';

import { loadWalletCheckpoint } from '../accounts/saved-balances.js';
import { openWalletId } from '../accounts/wallets-held.js';
import { coinPublicKeyOf, shieldedKeysFor } from './balance.js';
import type { BalanceDoors } from './deposit-paid-here.js';
import { dustKeysFor } from './dust.js';
import { facadeFor, startForAPage } from './facade.js';
import { makeBrowserProvingService } from './proving.js';
import { unshieldedKeystoreFor } from './unshielded.js';

/** The live doors hand out the whole facade, for a caller that registers NIGHT as well as one that pays. */
interface LiveBalanceDoors extends BalanceDoors {
  readonly facade: () => Promise<WalletFacade>;
  readonly stop: () => Promise<void>;
}

/** The live doors: the chosen wallet on the real network, proving here; its private part resumes from this browser's
 * checkpoint when one is held, and nothing here writes one. Its DUST part is not started here. */
export const liveBalanceDoors = (identity: Identity, account: number): LiveBalanceDoors => {
  /* Decided now, while this wallet is the one on screen; the balance engine captures it for the same reason. */
  const walletId = openWalletId();
  let running: Promise<WalletFacade> | null = null;
  const facade = () => {
    running ??= (async () => {
      const checkpoint = await loadWalletCheckpoint({
        identity,
        walletId,
        account,
        coinPublicKey: coinPublicKeyOf(identity, account)
      });
      const started = await facadeFor(
        identity,
        account,
        makeBrowserProvingService(),
        {},
        { restoreShieldedFrom: checkpoint?.serialized }
      );
      await startForAPage(started, { shielded: shieldedKeysFor(identity, account) });
      return started;
    })();
    return running;
  };
  return {
    ledger: async () => import('@midnightntwrk/ledger-v9'),
    facade,
    dustKeys: () => dustKeysFor(identity, account),
    signSegment: () => unshieldedKeystoreFor(identity, account).signDataAsync,
    ownPublicAddress: () => String(unshieldedKeystoreFor(identity, account).getAddress()),
    stop: async () => {
      if (running === null) return;
      const f = await running.catch(() => {
        /* a wallet that never started has nothing to stop */ return null;
      });
      running = null;
      await f?.stop().catch(() => {
        /* already stopping */
      });
    }
  };
};
