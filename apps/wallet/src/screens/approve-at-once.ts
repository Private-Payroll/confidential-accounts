/* When an ask is answered as it appears: only one that the person approved in the locked wallet's window. */
import { originsFor } from 'midnight-identity/profile/model';
import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { useText } from 'vaults-ui';

import { actionFor } from '../actions/registry.js';
import { takeApprovalBeforeThePasskey, useAnswerAtOnce } from '../framing.js';
import { whyNotThisWallet } from '../lib/signed-in-here.js';
import type { Answers } from './approve-answers.js';
import type { ApproveInputs } from './approve-inputs.js';
import type { KeyAnswers } from './approve-key-answers.js';
import { slotIsQuiet } from './approve-slot.js';
import type { ApproveState, WhatIsAsked } from './approve-state.js';

type Taken = ReturnType<typeof takeApprovalBeforeThePasskey>;

/** A sign-in, an unlock or a keyring ask may be answered by the Approve pressed in the locked window, for exactly
 * that ask. A disclosure, a join and a committee change need a press here. */
export function useAtOnce(a: ApproveInputs & ApproveState & WhatIsAsked & Answers & KeyAnswers) {
  const {
    channel,
    profile,
    opened,
    startedAfresh,
    subwallet,
    thisWallet,
    request,
    companyOnChain,
    openedCompanyRead,
    consent,
    approve,
    release,
    addressesHeld,
    releaseKeyring
  } = a;
  /* Only the identical ask, and only once every check that its button waits for agrees and nothing warns that the
   * locked window could not show. Otherwise it waits here for a press. */
  const say = useText();
  // The first approval taken stands, whatever the page sends after it.
  const [taken, take] = useReducer((was: Taken, now: Taken): Taken => (was === 'none' ? now : was), 'none');
  // With this wallet's record just deleted, no warning can be known to be missing: the ask waits here for a press.
  const [atOnce, swapped] = [taken === 'approved' && !startedAfresh, taken === 'other'];
  const channelNow = useRef(channel);
  useLayoutEffect(() => {
    channelNow.current = channel;
  }, [channel]);
  useEffect(() => {
    if (request === null) return;
    const approval = takeApprovalBeforeThePasskey(request);
    take(approval);
    if (approval === 'other') channelNow.current?.refuse('declined');
  }, [request]);
  /* An action this wallet has no definition for is refused at once, as the window before the passkey refuses it. */
  const actNotRun = request !== null && request.kind === 'act' && actionFor(request.intent.name) === null;
  useEffect(() => {
    if (actNotRun) channelNow.current?.refuse('unreadable');
  }, [actNotRun]);
  const readable = opened !== null && opened.of !== 'unopenable' && profile !== null && channel !== null;
  const slotQuiet =
    readable && profile !== null && request !== null && slotIsQuiet(profile, request.requester.origin, subwallet);
  const keyGivenElsewhere =
    readable &&
    profile !== null &&
    request !== null &&
    (request.kind === 'unlock' || request.kind === 'keyring') &&
    request.company !== null &&
    originsFor(profile, request.company, request.account).some((o) => o !== request.requester.origin);
  const otherWalletSignedIn =
    request !== null &&
    (request.kind === 'unlock' || (request.kind === 'keyring' && request.signedInAs === null)) &&
    whyNotThisWallet(request.requester.origin, thisWallet) !== null;
  useAnswerAtOnce(atOnce && request?.kind === 'sign-in', consent.ok && slotQuiet, approve);
  useAnswerAtOnce(
    atOnce && request?.kind === 'unlock',
    consent.ok && readable && companyOnChain && !otherWalletSignedIn && !keyGivenElsewhere,
    release
  );
  useAnswerAtOnce(
    atOnce && request?.kind === 'keyring',
    consent.ok &&
      readable &&
      !otherWalletSignedIn &&
      !keyGivenElsewhere &&
      (request?.kind !== 'keyring' || request.signedInAs === null || addressesHeld.has(request.signedInAs)) &&
      (request?.kind !== 'keyring' || request.company === null || companyOnChain || openedCompanyRead),
    releaseKeyring
  );

  /* WHAT HOLDS AN ASK APPROVED BEFORE THE PASSKEY IS BROUGHT INTO SIGHT, once: a refusal or a warning found after the
   * passkey sits far down this screen, and the person is waiting for an answer, not reading from the top. */
  const heldInSight = useRef(false);
  useEffect(() => {
    if (!atOnce || heldInSight.current) return;
    const held = document.querySelector<HTMLElement>(
      '[data-not-this-wallet], [data-not-signed-in-here], [data-seen-elsewhere], [data-wallet-shared], [data-you-leave]'
    );
    if (held === null) return;
    heldInSight.current = true;
    held.scrollIntoView?.({ block: 'center' });
  });
  return { say, atOnce, swapped, readable, slotQuiet };
}
export type Standing = ReturnType<typeof useAtOnce>;
