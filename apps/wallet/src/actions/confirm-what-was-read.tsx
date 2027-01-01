/** The window's one question: what a step read with the seat's keys, a fee from DUST, how an earlier deposit ended, or
 * whether a payment is proved on this device. */
import type { Framing } from 'midnight-identity/profile/channel';
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { Button, useText } from 'vaults-ui';

import { StopBar } from '../components/ask-bar.js';
import { useConsent } from '../framing.js';
import { ConsentRefused } from '../screens/approve-consent-refused.js';
import type { Asks } from './action-run-shapes.js';
import { ActionSteps, FoldedWords } from './action-steps.js';
import type { Words } from './definition.js';
import type { StepShown } from './step-words.js';
import { say, WindowLines } from './window-lines.js';

/** The one question of an action, held by the guard of every Approve (`useConsent`) from the moment it appears. Stop stands
 * where the running window's stood, and focus goes to the heading, so no press meant for either answers it. */
export function ConfirmWhatWasRead({
  lines,
  asks,
  answer,
  framing,
  step,
  listed
}: {
  readonly lines: readonly Words[];
  readonly asks: Asks;
  readonly answer: (yes: boolean) => void;
  readonly framing: Framing;
  readonly step: number;
  /** The action's steps, the one that asks waiting for this answer. */
  readonly listed: readonly StepShown[];
}): ReactNode {
  const t = useText();
  const consent = useConsent(framing, lines);
  /* Every question but the first has words of its own. */
  const of = asks === 'read' ? '' : `${asks}-`;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="mb-0" data-act-confirm data-headline>
          {t(`act.confirm.${of}title`)}
        </h1>
        <p className="m-0 text-sm text-muted-foreground" data-act-confirm-lede>
          {t(`act.confirm.${of}lede`)}
        </p>
      </div>
      <WindowLines data-act-read>
        {lines.map((line, i) => (
          <li key={i} data-shown-from="wallet">
            {say(t, line)}
          </li>
        ))}
      </WindowLines>
      <FoldedWords title={t('act.confirm.how')}>
        {t(`act.confirm.${of}more`, { step, steps: listed.length })}
      </FoldedWords>
      <ActionSteps steps={listed} />
      <StopBar
        buttons={
          <>
            <Button size="lg" type="button" variant="outline" onClick={() => answer(false)} data-act-stop>
              {t(asks === 'send' ? 'act.confirm.send-no' : 'act.stop')}
            </Button>
            <Button size="lg" type="button" onClick={() => answer(true)} disabled={!consent.ok} data-act-confirm-button>
              {t(`act.confirm.${of}button`)}
            </Button>
          </>
        }
      >
        {consent.ok ? <p>{t(`act.confirm.${of}stop-why`)}</p> : <ConsentRefused consent={consent} />}
      </StopBar>
    </>
  );
}
