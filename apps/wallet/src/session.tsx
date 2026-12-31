// What this browser holds, and the passkey ceremonies that change it, for every screen.
import type { ChallengeStore, RecoverySession } from 'midnight-identity';
import { MemoryChallengeStore } from 'midnight-identity';
import type { ReactNode } from 'react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useText } from 'vaults-ui';

import { openWalletId } from './accounts/wallets-held.js';
import { useAnotherPasskey } from './session/another-passkey.js';
import type { ArrivingRoot } from './session/arriving.js';
import type { AskAgain } from './session/ask-again.js';
import { isInUse, useAskAgain } from './session/ask-again.js';
import type { Hand } from './session/hand.js';
import type { IdleLock } from './session/idle-clock.js';
import { useIdleClock } from './session/idle-clock.js';
import { useKeptAgain } from './session/kept-again.js';
import { useCreateAccount } from './session/landing.js';
import { phaseLocked, useLetGoOnceKept } from './session/locking.js';
import type { OpenFor } from './session/open-for.js';
import { useOpenFor } from './session/open-for.js';
import type { HeldWalletView, PasskeyRefused, Phase } from './session/phase.js';
import { derivePhase, useClosedWithItsRoot } from './session/phase.js';
import type { Arriving, CameBack } from './session/recovering.js';
import { useArriving, useGatheredPieces } from './session/recovering.js';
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
  /** Why the last passkey opened nothing, else null. */
  readonly passkeyRefused: PasskeyRefused | null;
  /** Makes a wallet and answers which, or null. Its name is taken before, since a passkey cannot be renamed afterwards. */
  createAccount(walletName?: string): Promise<string | null>;
  /** The wallet that was made in this page, until its owner has been offered its words. */
  readonly justMade: string | null;
  wordsOffered(): void;
  /** `onlyTheOpenWallet` offers only its passkeys; `onlyThatWallet` also refuses any other wallet's. */
  unlock(options?: { onlyTheOpenWallet?: boolean; onlyThatWallet?: boolean }): Promise<void>;
  /** Asks for a passkey the open wallet has, before another is made; false when it was not used. */
  allowAnotherPasskey(): Promise<boolean>;
  readonly mayMakeAnother: boolean;
  /** Takes that back; it goes by itself with the tab, and a minute after it was given. */
  dropAnotherPasskey(): void;
  /** Makes another passkey for the open wallet, once allowed; false when it was not made. */
  makeAnotherPasskey(): Promise<boolean>;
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
  /** Drops the gathered pieces. */
  dropPieces(): void;
  /** A root that has come to this page and is not kept yet. It is kept, with a passkey, by `finishArriving` alone. */
  readonly arriving: Arriving | null;
  arrives(root: ArrivingRoot): void;
  /** Makes its passkey, then keeps the wallet and opens it. A name typed here wins over one on record. */
  finishArriving(walletName?: string): Promise<void>;
  /** Drops the root; nothing in this browser has changed. */
  stopArriving(): void;
  /** The wallet that was brought here in this page, until its last screen is left. */
  readonly cameBack: CameBack | null;
  doneComingBack(): void;
  /** Covers the wallet, and drops its keys from memory once the copy kept here is seen to open. */
  lock(): void;
  /** Asks for the open wallet's passkey again; null when it was not used, and nothing has changed. */
  readonly askAgain: AskAgain;
  /** Opens a locked wallet for one thing, with one passkey for both; null when it was not used. */
  readonly openFor: OpenFor;
  /** The five minutes after which an open wallet locks itself. */
  readonly idle: IdleLock;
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

/** Exported for a screen's own test; every screen reads it through `useSession`. */
export const SessionContext = createContext<Session | null>(null);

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
  const making = useCreateAccount(hand);
  const unlock = useUnlock(hand);
  const pieces = useGatheredPieces(hand);
  const arriving = useArriving(hand, phase);
  const switching = useSwitching(hand, phase);
  const keptAgain = useKeptAgain(hand, phase);
  const tryAgain = useStoreFollowed(hand, phase, busy);
  const askAgain = useAskAgain(hand, phase);
  const openFor = useOpenFor(hand, phase);
  const anotherPasskey = useAnotherPasskey(hand, phase, askAgain);
  const idle = useIdleClock(isInUse(phase) ? phase.secret : null, () => {
    setError(null);
    setPhase((now) => phaseLocked(now, true));
  });
  useLetGoOnceKept(phase, setPhase);
  useClosedWithItsRoot(phase);

  const session: Session = {
    phase,
    busy,
    error,
    passkeyRefused,
    ...making,
    unlock,
    ...pieces,
    ...arriving,
    ...anotherPasskey,
    ...switching,
    ...keptAgain,
    askAgain,
    openFor,
    idle,
    tryAgain,
    walletId: openWalletId()
  };

  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession outside SessionProvider: a bug in the shell.');
  return session;
}
