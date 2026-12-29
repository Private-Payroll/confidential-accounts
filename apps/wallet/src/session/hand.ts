// What the provider hands to each hook that changes what this browser holds.
import type { ChallengeStore } from 'midnight-identity';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { useText } from 'vaults-ui';

import { whyIn } from '../lib/storage-words.js';
import type { PasskeyRefused, Phase } from './phase.js';

export interface Hand {
  readonly challenges: ChallengeStore;
  readonly sayNow: RefObject<ReturnType<typeof useText>>;
  readonly setPhase: Dispatch<SetStateAction<Phase>>;
  readonly setBusy: Dispatch<SetStateAction<string | null>>;
  readonly setError: Dispatch<SetStateAction<string | null>>;
  readonly setPasskeyRefused: Dispatch<SetStateAction<PasskeyRefused | null>>;
}

/** Runs one ceremony: busy while it lasts, and its failure said where the person is. */
export async function ceremony(
  { sayNow, setBusy, setError }: Pick<Hand, 'sayNow' | 'setBusy' | 'setError'>,
  run: () => Promise<void>,
  failed?: (cause: unknown) => void
): Promise<void> {
  setBusy('Waiting for your passkey…');
  setError(null);
  try {
    await run();
  } catch (cause) {
    failed?.(cause);
    setError(whyIn(sayNow.current, cause));
  } finally {
    setBusy(null);
  }
}
