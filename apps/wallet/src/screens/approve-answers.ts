// The press that answers a disclosure, a sign-in or a join: nothing is sent without it.
import { useCallback } from 'react';

import { answerDisclosure } from './approve-answer-disclosure.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';
import type { Answering } from './approve-written-first.js';

export function useAnswers(a: ApproveInputs & ApproveState & WhatIsAsked & Answering) {
  const { identity, now, channel, profile, subwallet, picked, refused, giving, thisWallet, request, rows } = a;
  const approve = useCallback((): void => {
    answerDisclosure({
      request,
      profile,
      channel,
      rows,
      picked,
      refused,
      subwallet,
      identity,
      now,
      thisWallet,
      giving
    });
  }, [request, profile, channel, rows, picked, refused, subwallet, identity, now, thisWallet, giving]);
  return { approve };
}
export type Answers = ReturnType<typeof useAnswers>;
