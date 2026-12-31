/* What an answer gives is written down before the page has it, since the page may close this window as it arrives. */
import type { Answer, Channel } from 'midnight-identity/profile/channel';
import type { Profile } from 'midnight-identity/profile/model';
import { useMemo, useRef, useState } from 'react';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

import type { ApproveState } from './approve-state.js';

/** How long an answer waits for what it gives to be written down. */
const WRITE_PATIENCE_MS = 3_000;

/** Whether `writing` was kept. One that fails, or is not done in a few seconds, is not, and holds no answer up. */
export async function keptInTime(writing: Promise<unknown>): Promise<boolean> {
  try {
    await withinItsTime(writing, WRITE_PATIENCE_MS, () => {
      throw new Error('it was not kept in time');
    });
    return true;
  } catch (cause) {
    console.warn('What was given was not written down before it went.', cause);
    return false;
  }
}

/** Whether `change` was kept in the wallet's details, in the time an answer waits for it. */
export const lineKept = ({ keepProfile }: Giving, change: (now: Profile) => Profile): Promise<boolean> =>
  keptInTime(
    keepProfile(change).then(({ failed }) => {
      if (failed !== null) throw failed;
    })
  );

/** What an answer is written down, sent and told with. */
export interface Giving extends Pick<ApproveState, 'keepProfile' | 'setProblem' | 'setSentAt' | 'setChannelState'> {
  /** Makes one answer at a time: until it has gone every button is held, so no second press or no gets between. */
  readonly answerOnce: (answer: () => Promise<void>) => void;
}

/** Hands `answer` to the page and says when it went, or that the ask is over where the page had its one answer already. */
export function handOver(
  { setSentAt, setChannelState }: Pick<Giving, 'setChannelState'> & { readonly setSentAt: (at: number) => void },
  channel: Channel,
  answer: Answer,
  at: number
): boolean {
  const went = channel.answer(answer);
  if (went) setSentAt(at);
  else setChannelState({ of: 'waiting' });
  return went;
}

/** How this screen's answers are given, and whether one is on its way. */
export function useGiving({ keepProfile, setProblem, setSentAt, setChannelState }: ApproveState) {
  const busy = useRef(false);
  const [answering, setAnswering] = useState(false);
  const giving = useMemo((): Giving => {
    const answerOnce = (answer: () => Promise<void>): void => {
      if (busy.current) return;
      busy.current = true;
      setAnswering(true);
      void answer().finally(() => {
        busy.current = false;
        setAnswering(false);
      });
    };
    return { keepProfile, setProblem, setSentAt, setChannelState, answerOnce };
  }, [keepProfile, setProblem, setSentAt, setChannelState]);
  return { answering, giving };
}
export type Answering = ReturnType<typeof useGiving>;
