/** The send screen. */
import type { Identity, Secret } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';

import type { RehearsalScenario } from '../chain/rehearsal.js';
import type { SendController, SendState } from '../chain/send.js';
import { SendContext } from '../chain/send-context.js';
import { ConfirmCard } from './send-confirm.js';
import { SendForm } from './send-form.js';
import { usePayingWallet, useSendDoors, useSendForm, useWakeLock } from './send-hooks.js';
import { LiveNotice, PayingWalletCard, RehearsalNotice } from './send-notices.js';
import { SendEnding, WorkingCard } from './send-stages.js';
import { TermsCard } from './send-terms.js';

/**
 * The send screen: who pays, which chain, the form, the work, the confirmation, the ending. Warning: that order is part of
 * the safety, since what cannot be undone is said before the button and never after.
 */
export function Send({ identity, secret }: { readonly identity: Identity; readonly secret: Secret }): ReactNode {
  const wiring = useContext(SendContext);
  const { account, owned } = usePayingWallet(identity, secret);

  /* The real chain is the default; the rehearsal is a press away, since a long wait is worth seeing before it is true. */
  const [mode, setMode] = useState<'live' | 'rehearsal'>(wiring.live ? 'live' : 'rehearsal');
  const [scenario, setScenario] = useState<RehearsalScenario>('ordinary');
  const [engineState, setEngineState] = useState<SendState | null>(null);
  const engine = useRef<SendController | null>(null);
  const doors = useSendDoors(wiring, mode, identity, secret, account, scenario);
  /* Leaving the screen stops the listening, never a payment on its way, and ends a rehearsal chain. */
  useEffect(
    () => () => {
      engine.current?.detach();
      void doors.stop?.();
    },
    [doors]
  );

  const { recipientText, setRecipientText, amountText, setAmountText, recipientInfo, amountInfo, ready } =
    useSendForm();

  const begin = (): void => {
    if (!recipientInfo?.ok || !amountInfo?.ok) return;
    engine.current = wiring.start(doors, { recipient: recipientInfo.value, stars: amountInfo.value }, setEngineState);
  };

  const reset = (): void => {
    engine.current?.detach();
    engine.current = null;
    setEngineState(null);
  };

  const switchMode = (next: 'live' | 'rehearsal'): void => {
    reset();
    setMode(next);
  };

  /* In flight while it can still change something: working, awaiting the person, or its outcome not known. */
  const inFlight =
    engineState !== null &&
    engineState.name !== 'cancelled' &&
    engineState.name !== 'refused' &&
    engineState.name !== 'failed' &&
    engineState.name !== 'unconfirmed' &&
    engineState.name !== 'sent';

  /* Awake for the proof alone: it dies with the page and leaves no record, while a submitted payment has one. */
  const proving = engineState?.name === 'working' && engineState.stage === 'proving';
  const wake = useWakeLock(proving);

  return (
    <div className="flex flex-col gap-6">
      {/* ----------------------------------------------------- who is paying */}
      <PayingWalletCard owned={owned} />

      {/* -------------------------------------- which chain this screen is on */}
      {mode === 'live' && <LiveNotice inFlight={inFlight} switchMode={switchMode} />}

      {mode === 'live' && <TermsCard fetchTerms={wiring.live?.fetchTerms ?? null} />}

      {mode === 'rehearsal' && (
        <RehearsalNotice
          inFlight={inFlight}
          scenario={scenario}
          setScenario={setScenario}
          wiring={wiring}
          switchMode={switchMode}
        />
      )}

      {/* ------------------------------------------------- who, and how much */}
      {!inFlight && (
        <SendForm
          recipientText={recipientText}
          setRecipientText={setRecipientText}
          recipientInfo={recipientInfo}
          amountText={amountText}
          setAmountText={setAmountText}
          amountInfo={amountInfo}
          ready={ready}
          begin={begin}
        />
      )}

      {/* -------------------------------------------------------- the working */}
      {engineState?.name === 'working' && <WorkingCard engineState={engineState} wake={wake} />}

      {/* --------------------------------------------------- the confirmation */}
      {engineState?.name === 'confirm' && (
        <ConfirmCard
          facts={engineState.facts}
          owner={owned.owner}
          onSend={() => engine.current?.confirm()}
          onCancel={() => engine.current?.cancel()}
        />
      )}

      {/* --------------------------------------------------------- the endings */}
      <SendEnding engineState={engineState} reset={reset} />
    </div>
  );
}
