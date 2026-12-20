import type { Identity } from 'midnight-identity/keys/derivation';

import { loadWalletCheckpoint } from '../accounts/storage.js';
import { openWalletId } from '../accounts/wallets-held.js';
import { coinPublicKeyOf, shieldedKeysFor } from './balance.js';
import type { BalanceDoors } from './balance-for-page.js';
import { dustKeysFor } from './dust.js';
import { facadeFor, startForAPage } from './facade.js';
import type { OwnFeeFacade } from './finished-paid-with-own-dust.js';
import type { ProofEvent } from './proving.js';
import { makeBrowserProvingService } from './proving.js';
import { unshieldedKeystoreFor } from './unshielded.js';

/** The live doors: the chosen wallet on the real network, proving here; its private part resumes from this browser's
 * checkpoint when one is held, and nothing here writes one. Its DUST part starts only through `ownFee`. */
export const liveBalanceDoors = (
  identity: Identity,
  account: number
): BalanceDoors & { stop: () => Promise<void>; ownFee: () => Promise<OwnFeeFacade> } => {
  /* Decided now, while this wallet is the one on screen; the balance engine captures it for the same reason. */
  const walletId = openWalletId();
  const proofWatchers = new Set<(event: ProofEvent) => void>();
  let running: Promise<Awaited<ReturnType<typeof facadeFor>>> | null = null;
  const facade = () => {
    running ??= (async () => {
      const checkpoint = await loadWalletCheckpoint(coinPublicKeyOf(identity, account), account, walletId);
      const proving = makeBrowserProvingService(undefined, {
        onProof: (event) => {
          for (const watch of proofWatchers) watch(event);
        }
      });
      const started = await facadeFor(identity, account, proving, {}, { restoreShieldedFrom: checkpoint?.serialized });
      await startForAPage(started, { shielded: shieldedKeysFor(identity, account) });
      return started;
    })();
    return running;
  };
  /* The DUST part is started once, on the first fee this wallet pays itself, and stops with the rest. */
  let dust: Promise<OwnFeeFacade> | null = null;
  const ownFee = () => {
    dust ??= facade().then(async (f) => {
      await f.dust.start(dustKeysFor(identity, account));
      return f;
    });
    return dust;
  };
  return {
    ledger: async () => import('@midnightntwrk/ledger-v9'),
    facade,
    ownFee,
    dustKeys: () => dustKeysFor(identity, account),
    signSegment: () => unshieldedKeystoreFor(identity, account).signDataAsync,
    ownPublicAddress: () => String(unshieldedKeystoreFor(identity, account).getAddress()),
    watchProofs: (watch) => {
      proofWatchers.add(watch);
      return () => {
        proofWatchers.delete(watch);
      };
    },
    stop: async () => {
      dust = null;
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
