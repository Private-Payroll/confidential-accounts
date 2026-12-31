/* The presses that hand a page a key: an unlock key or a keyring, the latter once for each ask. */
import { useCallback, useMemo, useRef } from 'react';
import { useText } from 'vaults-ui';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { unshieldedAddressFor } from '../chain/public-address.js';
import { giveKeyring, giveUnlockKey } from './approve-answer-keys.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';

export function useUnlockAnswer(a: ApproveInputs & ApproveState & WhatIsAsked) {
  const { identity, now, channel, profile, keepProfile, setProblem, setSentAt, request, companyOnChain } = a;
  const release = useCallback((): void => {
    giveUnlockKey({
      request,
      profile,
      channel,
      identity,
      now,
      companyOnChain,
      setProblem,
      keepProfile,
      setSentAt
    });
  }, [request, profile, channel, identity, now, companyOnChain, setProblem, keepProfile, setSentAt]);
  return { release };
}
export type UnlockAnswer = ReturnType<typeof useUnlockAnswer>;

export function useHeldAddresses(a: ApproveInputs & ApproveState & WhatIsAsked) {
  const { identity, request } = a;
  /** Which account of this wallet has the address the page says it signed in as, compared whole, or null. */
  const addressesHeld = useMemo((): ReadonlyMap<string, number> => {
    const held = new Map<string, number>();
    if (request === null || request.kind !== 'keyring' || request.signedInAs === null) return held;
    for (const account of WALLET_ACCOUNTS) {
      try {
        held.set(unshieldedAddressFor(identity, account), account);
      } catch {
        /* not an address this wallet can show */
      }
    }
    return held;
  }, [request, identity]);
  return { addressesHeld };
}
export type HeldAddresses = ReturnType<typeof useHeldAddresses>;

export function useKeyringAnswer(a: ApproveInputs & ApproveState & WhatIsAsked & HeldAddresses) {
  const {
    identity,
    secret,
    now,
    channel,
    profile,
    keepProfile,
    setProblem,
    setSentAt,
    setGivenCompany,
    thisWallet,
    request,
    companyOnChain,
    openedCompanyRead,
    addressesHeld
  } = a;
  const say = useText();
  /* One release per ask: founding a company takes a moment, and a second press in it must not found a second one. */
  const releasing = useRef<unknown>(null);
  const releaseKeyring = useCallback((): void => {
    giveKeyring({
      request,
      profile,
      channel,
      identity,
      secret,
      now,
      addressesHeld,
      thisWallet,
      companyOnChain,
      openedCompanyRead,
      releasing,
      setProblem,
      keepProfile,
      setSentAt,
      setGivenCompany,
      say
    });
  }, [
    request,
    profile,
    channel,
    identity,
    secret,
    now,
    addressesHeld,
    thisWallet,
    companyOnChain,
    openedCompanyRead,
    setProblem,
    keepProfile,
    setSentAt,
    setGivenCompany,
    say
  ]);
  return { releaseKeyring };
}
export type KeyringAnswerPress = ReturnType<typeof useKeyringAnswer>;
export type KeyAnswers = UnlockAnswer & HeldAddresses & KeyringAnswerPress;
