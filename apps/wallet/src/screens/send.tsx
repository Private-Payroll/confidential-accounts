/** The send screen. */
import type { Identity, Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';

import type { RehearsalScenario } from '../chain/rehearsal.js';
import type { SendState } from '../chain/send.js';
import { SendContext } from '../chain/send-context.js';
import type { SendOnScreen } from '../chain/send-from-the-screen.js';
import { describeFailure } from '../lib/failure-text.js';
import { useSession } from '../session.js';
import type { PressToSend } from './send-confirm.js';
import { ConfirmCard } from './send-confirm.js';
import { SendForm } from './send-form.js';
import { usePayingWallet, useSendDoors, useSendForm, useWakeLock } from './send-hooks.js';
import { LiveNotice, PayingWalletCard, RehearsalNotice } from './send-notices.js';
import { SendEnding, WorkingCard } from './send-stages.js';
import { TermsCard } from './send-terms.js';

const NOT_PRESSED: PressToSend = { asking: false, notUsed: false, problem: null };

/** The press that sends: the passkey first, then the yes, and the wallet kept open until the payment has ended. */
function usePressToSend(): {
  readonly press: PressToSend;
  readonly send: (paying: SendOnScreen) => void;
  readonly notPressed: () => void;
} {
  const {
    askAgain,
    idle: { whileWorking }
  } = useSession();
  const [press, setPress] = useState(NOT_PRESSED);
  const askedAndSent = async (paying: SendOnScreen): Promise<void> => {
    setPress({ ...NOT_PRESSED, asking: true });
    try {
      const proved = await askAgain('send');
      setPress({ ...NOT_PRESSED, notUsed: proved === null });
      if (proved === null) return;
      paying.confirm(proved);
      await paying.ended;
    } catch (e) {
      setPress({ ...NOT_PRESSED, problem: describeFailure(e) });
    }
  };
  return {
    press,
    send: (paying) => void whileWorking(askedAndSent(paying)),
    notPressed: () => setPress(NOT_PRESSED)
  };
}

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
  const engine = useRef<SendOnScreen | null>(null);
  const { press, send, notPressed } = usePressToSend();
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
    notPressed();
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
    engineState?.name === 'working' || engineState?.name === 'confirm' || engineState?.name === 'unknown';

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
          walletId={walletIdOf(secret)}
          facts={engineState.facts}
          owner={owned.owner}
          press={press}
          onSend={() => {
            if (engine.current !== null) send(engine.current);
          }}
          onCancel={() => engine.current?.cancel()}
        />
      )}

      {/* --------------------------------------------------------- the endings */}
      <SendEnding engineState={engineState} reset={reset} />
    </div>
  );
}
