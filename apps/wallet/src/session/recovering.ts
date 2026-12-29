// Bringing a wallet onto this browser: from recovery pieces, or from another device.
import type { RecoverySession, Secret } from 'midnight-identity';
import {
  cancelRecovery,
  completeRecovery,
  fromBase64Url,
  identityFromSecret,
  offerPiece,
  readPieceHeader,
  startRecovery,
  withdrawPiece
} from 'midnight-identity';
import type { RowToKeep } from 'midnight-identity/store';
import type { Dispatch, SetStateAction } from 'react';
import { useCallback, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { placedAs } from '../accounts/pieces.js';
import { namedAs } from '../accounts/wallet-names.js';
import { heldWallets, openWallet } from '../accounts/wallets-held.js';
import { describeFailure } from '../lib/failure-text.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { askToBeKept } from './kept-by-the-browser.js';
import { settleWalletName } from './landing.js';
import { makePasskey } from './passkey-made.js';
import { derivePhase } from './phase.js';

/** The pieces gathered so far, and the ways to add, remove and drop them. */
export function useGatheredPieces(hand: Hand) {
  const { setError } = hand;

  // Held in memory only: enough pieces make up the whole secret, so they are never written.
  const [recovery, setRecovery] = useState<RecoverySession | null>(null);

  const offerRecoveryPiece = useCallback(
    (text: string, holder: string) => {
      setError(null);
      try {
        const bytes = fromBase64Url(text.replace(/\s+/g, ''));
        const now = Date.now();
        // Matched the way `offerPiece` replaces, so this names exactly the piece it swaps out.
        const replaced =
          recovery?.gathered.find((p) => p.holder.trim().toLowerCase() === holder.trim().toLowerCase())?.holder ?? null;
        // The threshold here is a floor; `offerPiece` reads the real one off the pieces.
        const base = recovery ?? startRecovery({ id: 'this-browser', threshold: 2, now });
        setRecovery(offerPiece(base, { holder, bytes }, now));
        return { ok: true, replaced };
      } catch (e) {
        setError(describeFailure(e));
        return { ok: false, replaced: null };
      }
    },
    [recovery, setError]
  );

  const withdrawRecoveryPiece = useCallback(
    (holder: string) => {
      if (!recovery) return;
      setError(null);
      try {
        setRecovery(withdrawPiece(recovery, holder, Date.now()));
      } catch (e) {
        setError(describeFailure(e));
      }
    },
    [recovery, setError]
  );

  const abandonRecovery = useCallback(() => {
    if (!recovery) return;
    setError(null);
    try {
      setRecovery(cancelRecovery(recovery, 'stopped on this device'));
    } catch (e) {
      setError(describeFailure(e));
    }
  }, [recovery, setError]);

  const resetRecovery = useCallback(() => {
    setError(null);
    setRecovery(null);
  }, [setError]);

  return { recovery, setRecovery, offerRecoveryPiece, withdrawRecoveryPiece, abandonRecovery, resetRecovery };
}

/** Gives a wallet that has just landed its passkey, and opens it. One cancelled leaves it here without a passkey. */
async function openedWithAPasskey(
  { challenges, setPhase }: Hand,
  secret: Secret,
  walletId: string,
  asked: { readonly walletName: string | null; readonly what: string }
): Promise<void> {
  try {
    await walletStore().keepPasskey(walletId, await makePasskey(challenges, asked));
    setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
  } catch (cause) {
    walletStore().closeRoot(walletId);
    setPhase(derivePhase());
    throw cause;
  }
}

/** The row that says which pieces rebuilt a wallet. A plan that does not stand up is left out: home then says so. */
async function piecesUsed(
  secret: Secret,
  threshold: number,
  used: RecoverySession['gathered']
): Promise<readonly RowToKeep[]> {
  const [first] = used;
  if (first === undefined) return [];
  try {
    const { fingerprint, setId } = readPieceHeader(first.bytes);
    const pieces = used.map(({ holder, bytes }) => ({ placement: { label: holder, holder }, bytes }));
    const seen = Object.fromEntries(used.map(({ holder }) => [holder, Date.now()]));
    return [await placedAs(secret, { threshold, fingerprint, setId, pieces }, seen, { partial: true })];
  } catch (cause) {
    console.warn('Which pieces brought this wallet back was not written down.', cause);
    return [];
  }
}

/** Keeps a wallet that came here with all it brings, then gives it a passkey. */
async function broughtHere(
  hand: Hand,
  came: {
    readonly secret: Secret;
    readonly arrived: 'recovered' | 'paired';
    readonly walletName: string | undefined;
    readonly records?: readonly RowToKeep[];
  },
  /** Told once it is kept, before its passkey is asked for. */
  kept: () => void
): Promise<void> {
  const { secret, arrived, walletName, records = [] } = came;
  const walletId = await walletStore().landWallet({
    root: secret,
    arrived,
    passkeys: [],
    records: [...namedAs(walletName), ...records],
    seen: heldWallets().map(({ id }) => id)
  });
  kept();
  openWallet(walletId);
  askToBeKept();
  await openedWithAPasskey(hand, secret, walletId, {
    walletName: await settleWalletName(walletId, walletName),
    what: arrived
  });
}

/** Rebuilds the secret from the gathered pieces, keeps it, then makes its passkey. */
export function useFinishRecovery(
  hand: Hand,
  recovery: RecoverySession | null,
  setRecovery: Dispatch<SetStateAction<RecoverySession | null>>
) {
  return useCallback(
    async (walletName?: string) => {
      if (!recovery) return;
      await ceremony(hand, async () => {
        const { secret, session } = await completeRecovery(recovery, Date.now());
        const records = await piecesUsed(secret, session.threshold, recovery.gathered);
        // Complete only once it is kept, so one that was refused can be tried again.
        await broughtHere(hand, { secret, arrived: 'recovered', walletName, records }, () => {
          setRecovery(session);
        });
      });
    },
    [hand, recovery, setRecovery]
  );
}

/** Keeps a secret another device sent, then makes its passkey; answers whether it was kept. */
export function useFinishPairing(hand: Hand) {
  const [paired, setPaired] = useState(false);
  const finishPairing = useCallback(
    async (secret: Secret, walletName?: string): Promise<boolean> => {
      // It tells the screen that its one-use pairing request may be spent.
      let landed = false;
      await ceremony(hand, () =>
        broughtHere(hand, { secret, arrived: 'paired', walletName }, () => {
          landed = true;
          setPaired(true);
        })
      );
      return landed;
    },
    [hand]
  );

  return { paired, finishPairing };
}
