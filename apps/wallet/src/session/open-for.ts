// Opening a locked wallet for one thing it is wanted for, with one passkey for both.
import type { Secret } from 'midnight-identity';
import { useCallback, useLayoutEffect, useRef } from 'react';

import type { Hand } from './hand.js';
import type { Phase } from './phase.js';
import type { AskWhy, Proved } from './proved.js';
import { provedAgain } from './proved.js';
import { openProved } from './unlocking.js';

export interface OpenedFor<Why extends AskWhy> {
  readonly proved: Proved<Why>;
  readonly secret: Secret;
}
export type OpenFor = <Why extends AskWhy>(why: Why, walletId: string) => Promise<OpenedFor<Why> | null>;

/** Asks for a passkey of the wallet named, whichever this tab looks at. Null when it was not used, or the tab was not locked. */
export function useOpenFor({ challenges, sayNow, setPhase }: Hand, phase: Phase): OpenFor {
  const now = useRef(phase);
  useLayoutEffect(() => {
    now.current = phase;
  }, [phase]);
  return useCallback<OpenFor>(
    async (why, walletId) => {
      const locked = now.current;
      if (locked.name !== 'locked') return null;
      let opened: Phase = locked;
      const stillOpen = (): boolean => now.current === opened;
      const asked = await provedAgain(challenges, { walletId, stillOpen }, why, sayNow.current);
      if (asked === null) return null;
      const open = await openProved(setPhase, walletId, asked.passkey);
      opened = open;
      now.current = open;
      return { proved: asked.proved, secret: open.secret };
    },
    [challenges, sayNow, setPhase]
  );
}
