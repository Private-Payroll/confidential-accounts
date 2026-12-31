// Asking for the open wallet's passkey again, before what somebody passing by must not be able to do.
import { walletIdOf } from 'midnight-identity/store';
import { useCallback, useLayoutEffect, useRef } from 'react';

import type { Hand } from './hand.js';
import type { Phase } from './phase.js';
import type { AskWhy, Proved } from './proved.js';
import { provedAgain } from './proved.js';
import { saveSignIn } from './unlocking.js';

/** Whether a phase shows a wallet's own screens: open, or covered and proved to be the person's. */
export const isInUse = (phase: Phase): phase is Extract<Phase, { readonly name: 'unlocked' | 'gone' }> =>
  phase.name === 'unlocked' || (phase.name === 'gone' && phase.proved);

export type AskAgain = <Why extends AskWhy>(why: Why) => Promise<Proved<Why> | null>;

/** Asks again; the phase stays as it is, whatever comes of it. */
export function useAskAgain({ challenges, sayNow }: Hand, phase: Phase): AskAgain {
  const now = useRef(phase);
  useLayoutEffect(() => {
    now.current = phase;
  }, [phase]);
  return useCallback<AskAgain>(
    async (why) => {
      const open = now.current;
      if (!isInUse(open)) return null;
      const stillOpen = (): boolean => now.current === open;
      const walletId = walletIdOf(open.secret);
      const asked = await provedAgain(challenges, { walletId, stillOpen }, why, sayNow.current);
      if (asked === null) return null;
      saveSignIn(walletId, asked.passkey);
      return asked.proved;
    },
    [challenges, sayNow]
  );
}
