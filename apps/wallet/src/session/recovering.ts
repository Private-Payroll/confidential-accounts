// Gathering a wallet's recovery pieces, and bringing a root that has come to this page into the browser.
import type { RecoverySession } from 'midnight-identity';
import type { Passkey } from 'midnight-identity';
import { fromBase64Url, offerPiece, PasskeyError, startRecovery, withdrawPiece } from 'midnight-identity';
import { identityFromSecret } from 'midnight-identity';
import { StorageError, walletIdOf, WalletKinds } from 'midnight-identity/store';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { namedAs, namesGiven, walletNameOf } from '../accounts/wallet-names.js';
import { heldWallets, openWallet } from '../accounts/wallets-held.js';
import { describeFailure } from '../lib/failure-text.js';
import type { ArrivingRoot, CameWithIt, HowItCame } from './arriving.js';
import type { Hand } from './hand.js';
import { ceremony } from './hand.js';
import { useIdleClock } from './idle-clock.js';
import { askToBeKept } from './kept-by-the-browser.js';
import { settleWalletName } from './landing.js';
import { makePasskey } from './passkey-made.js';
import type { Phase } from './phase.js';

/** The pieces gathered so far, and the ways to add, remove and drop them. */
export function useGatheredPieces(hand: Hand) {
  const { sayNow, setError } = hand;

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

  const dropPieces = useCallback(() => {
    setError(null);
    setRecovery(null);
  }, [setError]);

  // Enough pieces are the whole wallet, so they are dropped like an open one when nobody touches the page.
  useIdleClock(recovery === null ? null : 'pieces', () => {
    setRecovery(null);
    setError(sayNow.current('recover.dropped'));
  });

  return { recovery, offerRecoveryPiece, withdrawRecoveryPiece, dropPieces };
}

/** A root in this page that is not kept yet, as a screen may know it: never the root itself. */
export interface Arriving {
  readonly how: Exclude<HowItCame, 'made'>;
  /** Whether this browser holds the same wallet already. */
  readonly isHere: boolean;
  /** The name that came with it, which it has here unless the person types another. */
  readonly name: string | null;
  /** Why its passkey was asked for and not made, else null. */
  readonly notMade: 'cancelled' | 'failed' | null;
}

/** A wallet that came here a moment ago. */
export interface CameBack {
  readonly how: Exclude<HowItCame, 'made'>;
  readonly walletId: string;
  /** Whether this browser held it already, with its records. */
  readonly wasHere: boolean;
  /** What another device sent with it; undefined where none did. */
  readonly cameWithIt?: CameWithIt;
}

/** The name among the records that came with a root, or null. */
const nameThatCame = ({ records }: ArrivingRoot): string | null =>
  namesGiven(records.find(({ kind }) => kind === WalletKinds.names)?.value).wallet;

/** Whether a wallet's root is in this page: a lock alone lets go of one, once its kept copy is seen to open. */
const holdsARoot = (phase: Phase): boolean => 'secret' in phase;

/** @throws StorageError where a newer version of the wallet keeps it here, whose row this one may not write. */
function refuseNewerRow(walletId: string): void {
  const here = walletStore()
    .wallets()
    .find(({ id }) => id === walletId);
  if (here?.state === 'newer') throw new StorageError('newer', 'A newer version of this wallet keeps it here.');
}

/**
 * The one way a wallet is brought into this browser: its passkey is made first, and the two are kept together. Until then
 * nothing here has changed, and the root goes after five minutes without a touch.
 */
export function useArriving(hand: Hand, phase: Phase) {
  const { challenges, sayNow, setError, setPhase } = hand;
  const [root, setRoot] = useState<ArrivingRoot | null>(null);
  const [notMade, setNotMade] = useState<Arriving['notMade']>(null);
  const [cameBack, setCameBack] = useState<CameBack | null>(null);
  const now = useRef(root);
  const phaseNow = useRef(phase);
  useLayoutEffect(() => {
    now.current = root;
    phaseNow.current = phase;
  }, [root, phase]);
  /*
   * A passkey made for a wallet that could then not be kept, as when the disk is full. The next try uses it, so that no
   * press leaves another passkey behind.
   */
  const made = useRef<{ readonly root: ArrivingRoot; readonly passkey: Passkey } | null>(null);

  const turnTo = useCallback((next: ArrivingRoot | null) => {
    now.current = next;
    made.current = null;
    setRoot(next);
    setNotMade(null);
  }, []);
  const { whileWorking } = useIdleClock(root, () => {
    turnTo(null);
    setError(sayNow.current('arriving.dropped'));
  });

  /** Takes a root that has come; what was gathered to bring it is its screen's to drop. */
  const arrives = useCallback(
    (next: ArrivingRoot) => {
      setError(null);
      setCameBack(null);
      turnTo(next);
    },
    [setError, turnTo]
  );
  const stopArriving = useCallback(() => {
    setError(null);
    turnTo(null);
  }, [setError, turnTo]);

  const finishArriving = useCallback(
    async (walletName?: string): Promise<void> => {
      const coming = now.current;
      if (coming === null) return;
      if (holdsARoot(phaseNow.current)) {
        setError(sayNow.current('arriving.one-is-open'));
        return;
      }
      const { how, secret, records } = coming;
      const walletId = walletIdOf(secret);
      const seen = heldWallets().map(({ id }) => id);
      setNotMade(null);
      await ceremony(
        hand,
        async () => {
          refuseNewerRow(walletId);
          const asked = (walletName ?? '').trim();
          const passkey =
            made.current?.root === coming
              ? made.current.passkey
              : await makePasskey(challenges, coming, {
                  walletId,
                  walletName: asked === '' ? (walletNameOf(walletId) ?? nameThatCame(coming)) : asked,
                  what: how === 'device' ? 'paired' : 'recovered'
                });
          // Dropped while the prompt was up: nobody is there to be given an open wallet.
          if (now.current !== coming || holdsARoot(phaseNow.current)) return;
          made.current = { root: coming, passkey };
          const land = async (): Promise<void> => {
            await walletStore().landWallet({
              root: secret,
              arrived: how === 'device' ? 'paired' : 'recovered',
              passkeys: [passkey],
              records: [...namedAs(walletName), ...records],
              seen
            });
            openWallet(walletId);
            askToBeKept();
            await settleWalletName(walletId, walletName);
          };
          // The clock is held here: otherwise the wallet could be dropped, and said not to be kept, while it is being
          // written.
          await whileWorking(land());
          turnTo(null);
          const wasHere = seen.includes(walletId);
          const { cameWithIt } = coming;
          setCameBack({ how, walletId, wasHere, ...(cameWithIt === undefined ? {} : { cameWithIt }) });
          setPhase({ name: 'unlocked', identity: identityFromSecret(secret), secret });
        },
        (cause) => {
          if (cause instanceof PasskeyError) setNotMade(cause.code === 'cancelled' ? 'cancelled' : 'failed');
        }
      );
    },
    [challenges, hand, sayNow, setError, setPhase, turnTo, whileWorking]
  );

  const arriving: Arriving | null =
    root === null
      ? null
      : {
          how: root.how,
          isHere: heldWallets().some(({ id }) => id === walletIdOf(root.secret)),
          name: nameThatCame(root),
          notMade
        };
  const doneComingBack = useCallback(() => {
    setCameBack(null);
  }, []);
  return { arriving, arrives, stopArriving, finishArriving, cameBack, doneComingBack };
}
