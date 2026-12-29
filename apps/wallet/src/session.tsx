// What this browser holds, and the passkey ceremonies that change it, for every screen.
import type { ChallengeStore, RecoverySession, Secret } from 'midnight-identity';
import { MemoryChallengeStore } from 'midnight-identity';
import type { ReactNode } from 'react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useText } from 'vaults-ui';

import { openWalletId } from './accounts/wallets-held.js';
import type { Hand } from './session/hand.js';
import { useKeptAgain } from './session/kept-again.js';
import { useAdoptPasskey, useCreateAccount } from './session/landing.js';
import type { HeldWalletView, PasskeyRefused, Phase } from './session/phase.js';
import { derivePhase, useClosedWithItsRoot, useStoredAccountCheck } from './session/phase.js';
import { useFinishPairing, useFinishRecovery, useGatheredPieces } from './session/recovering.js';
import { useStoreFollowed } from './session/store-followed.js';
import { useSwitching } from './session/switching.js';
import { useUnlock } from './session/unlocking.js';

export type { HeldWalletView, PasskeyRefused, Phase };

export interface Session {
  readonly phase: Phase;
  /** Set while a passkey ceremony is in flight. */
  readonly busy: string | null;
  /** The last failure, cleared when a ceremony starts. */
  readonly error: string | null;
  /** Why the last passkey opened nothing for a wallet the window named, else null. */
  readonly passkeyRefused: PasskeyRefused | null;
  /** The name is taken before the call because a passkey cannot be renamed afterwards. */
  createAccount(walletName?: string): Promise<void>;
  /** `onlyTheOpenWallet` offers only its passkeys; `onlyThatWallet` also refuses any other wallet's. */
  unlock(options?: { onlyTheOpenWallet?: boolean; onlyThatWallet?: boolean }): Promise<void>;
  /** Registers a new passkey for the stored wallet and opens it, keeping the wallet's name. */
  adoptPasskey(): Promise<void>;
  /** Lives across navigation but not a reload: enough pieces are the whole secret. */
  readonly recovery: RecoverySession | null;
  /** A second piece from one holder replaces the first; `replaced` names that holder. */
  offerRecoveryPiece(
    text: string,
    holder: string
  ): {
    readonly ok: boolean;
    readonly replaced: string | null;
  };
  withdrawRecoveryPiece(holder: string): void;
  /** Seals the rebuilt secret, then registers a passkey. A name typed here wins over one on record. */
  finishRecovery(walletName?: string): Promise<void>;
  /** Cancels and drops the gathered pieces. */
  abandonRecovery(): void;
  /** Returns to a clean start after a finished recovery. */
  resetRecovery(): void;
  /** True once the secret is sealed here, even if the passkey ceremony then failed. */
  finishPairing(secret: Secret, walletName?: string): Promise<boolean>;
  /** True once a pairing has landed a wallet. */
  readonly paired: boolean;
  /** Drops the keys from memory; the sealed copy stays. */
  lock(): void;
  /** Forgets the open wallet; offered only where recovery cannot help. */
  startOver(): void;

  readonly wallets: readonly HeldWalletView[];
  /** The open wallet, so a screen and what it renders from cannot disagree. */
  readonly walletId: string;
  /** Locks and turns to another wallet; call `unlock` only if the phase returned can be unlocked. */
  switchTo(walletId: string): Phase;
  /** Destroys a wallet in this browser; the calling screen owns the confirmation. */
  removeWallet(walletId: string): Promise<void>;

  /** Asks for one of the passkeys this tab still holds of a wallet that is gone from the browser. */
  proveItIsYou(): Promise<void>;
  /** Keeps that wallet here again, once a passkey is proved. */
  keepHereAgain(): Promise<void>;
  /** Tries again to open this browser's wallets. */
  tryAgain(): void;
}

const SessionContext = createContext<Session | null>(null);

// Every ceremony runs as: issue a challenge, prompt, take it once, verify, and only then write.
export function SessionProvider({
  children,
  challenges: injected
}: {
  readonly children: ReactNode;
  /** Replaceable so a test can prove a challenge is used once. */
  readonly challenges?: ChallengeStore;
}): ReactNode {
  const [challenges] = useState<ChallengeStore>(() => injected ?? new MemoryChallengeStore());
  const [phase, setPhase] = useState<Phase>(derivePhase);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [passkeyRefused, setPasskeyRefused] = useState<PasskeyRefused | null>(null);
  // Read through a ref so the callbacks stay the same.
  const say = useText();
  const sayNow = useRef(say);
  useEffect(() => {
    sayNow.current = say;
  });
  const hand = useMemo<Hand>(
    () => ({ challenges, sayNow, setPhase, setBusy, setError, setPasskeyRefused }),
    [challenges]
  );
  const createAccount = useCreateAccount(hand);
  const unlock = useUnlock(hand);
  const adoptPasskey = useAdoptPasskey(hand);
  const { setRecovery, ...pieces } = useGatheredPieces(hand);
  const finishRecovery = useFinishRecovery(hand, pieces.recovery, setRecovery);
  const pairing = useFinishPairing(hand);
  const switching = useSwitching(hand, phase);
  const keptAgain = useKeptAgain(hand, phase);
  const tryAgain = useStoreFollowed(hand, phase, busy);
  useClosedWithItsRoot(phase);
  useStoredAccountCheck(phase, setPhase);

  const session: Session = {
    phase,
    busy,
    error,
    passkeyRefused,
    createAccount,
    unlock,
    adoptPasskey,
    finishRecovery,
    ...pieces,
    ...pairing,
    ...switching,
    ...keptAgain,
    tryAgain,
    walletId: openWalletId()
  };

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession outside SessionProvider — a bug in the shell.');
  return session;
}
