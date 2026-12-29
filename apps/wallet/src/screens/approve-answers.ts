// The press that answers a disclosure, a sign-in or a join: nothing is sent without it.
import { useCallback } from 'react';

import { answerDisclosure } from './approve-answer-disclosure.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';

export function useAnswers(a: ApproveInputs & ApproveState & WhatIsAsked) {
  const {
    identity,
    now,
    channel,
    profile,
    keepProfile,
    subwallet,
    picked,
    refused,
    setProblem,
    setSentAt,
    thisWallet,
    request,
    rows
  } = a;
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
      setProblem,
      keepProfile,
      setSentAt
    });
  }, [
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
    setProblem,
    keepProfile,
    setSentAt
  ]);
  return { approve };
}
export type Answers = ReturnType<typeof useAnswers>;
