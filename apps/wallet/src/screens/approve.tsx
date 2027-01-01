/* The approval screen: what a page asks and who asks. It answers on a press alone, from the wallet's own window,
 * and the page that asked draws none of it. */
import type { Identity, Secret } from 'midnight-identity/keys/derivation';
import type { Registry } from 'midnight-identity/profile/attributes';
import { REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import type { ReactNode } from 'react';

import { bringsMoney } from '../components/before-money.js';
import { EMBEDDER } from '../page-origin.js';
import { useAnswers } from './approve-answers.js';
import { useAtOnce } from './approve-at-once.js';
import type { ChainReader } from './approve-committee.js';
import type { ApproveInputs } from './approve-inputs.js';
import { useHeldAddresses, useKeyringAnswer, useUnlockAnswer } from './approve-key-answers.js';
import { useApproveState, useRowEntry, useWalletRecord, useWhatIsAsked } from './approve-state.js';
import { approveView } from './approve-view.js';
import { useGiving } from './approve-written-first.js';
import type { LabelReader } from './company-on-chain.js';
import { liveLabelReader } from './company-on-chain.js';

export function Approve({
  identity,
  secret,
  registry = REGISTRY,
  view,
  now = Date.now,
  embedder = EMBEDDER,
  readLabel = liveLabelReader,
  readChain,
  above
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly registry?: Registry;
  /** The window this listens on. Injected so a test can drive a real origin. */
  readonly view?: ChannelWindow;
  readonly now?: () => number;
  /** The one page allowed to frame this wallet. Injected so a test can frame it. */
  readonly embedder?: string | null;
  /** How a company's account is read off the chain. Injected so a test can answer. */
  readonly readLabel?: LabelReader;
  /** How a committee change's contracts are read off the chain. Replaceable so a test can answer. */
  readonly readChain?: ChainReader;
  /** What stands above any ask but one that money comes by, which has its own notice there. */
  readonly above?: ReactNode;
}): ReactNode {
  const inputs: ApproveInputs = { identity, secret, registry, view, now, embedder, readLabel, readChain };
  const state = useApproveState(inputs);
  const asked = useWhatIsAsked({ ...inputs, ...state });
  const entry = useRowEntry({ ...inputs, ...state, ...asked });
  const answering = useGiving(state);
  const answers = useAnswers({ ...inputs, ...state, ...asked, ...answering });
  const unlockAnswer = useUnlockAnswer({ ...inputs, ...state, ...asked, ...answering });
  const held = useHeldAddresses({ ...inputs, ...state, ...asked });
  const kept = useWalletRecord({ ...inputs, ...state });
  const keyringAnswer = useKeyringAnswer({ ...inputs, ...state, ...asked, ...held, ...answering });
  const standing = useAtOnce({ ...inputs, ...state, ...asked, ...answers, ...unlockAnswer, ...held, ...keyringAnswer });
  const drawn = approveView({
    ...inputs,
    ...state,
    ...asked,
    ...entry,
    ...answers,
    ...unlockAnswer,
    ...held,
    ...kept,
    ...keyringAnswer,
    ...standing,
    giving: answering.giving
  });
  return (
    <fieldset disabled={answering.answering} className="contents">
      {(asked.request === null || !bringsMoney(asked.request)) && above}
      {drawn}
    </fieldset>
  );
}
