/** The window's one question: what a step read with the seat's keys, a fee from DUST, or how an earlier deposit ended. */
import type { Framing } from 'midnight-identity/profile/channel';
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { Button, useText } from 'vaults-ui';

import { useConsent } from '../framing.js';
import { say } from './act-said-in-its-window.js';
import type { Asks } from './action-run-shapes.js';
import type { Words } from './definition.js';

/** The one question of an action, held by the guard of every Approve (`useConsent`) from the moment it appears. Stop stands
 * where the running window's stood, and focus goes to the heading, so no press meant for either answers it. */
export function ConfirmWhatWasRead({
  lines,
  asks,
  answer,
  framing,
  step,
  steps
}: {
  readonly lines: readonly Words[];
  readonly asks: Asks;
  readonly answer: (yes: boolean) => void;
  readonly framing: Framing;
  readonly step: number;
  readonly steps: number;
}): ReactNode {
  const t = useText();
  const consent = useConsent(framing, lines);
  /* A fee asked after a hand-over, and an earlier deposit's end, each have words of their own. */
  const of = asks === 'read' ? '' : `${asks}-`;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} data-act-confirm data-headline>
        {t(`act.confirm.${of}title`)}
      </h1>
      <p className="lede" data-act-confirm-lede>
        {t(`act.confirm.${of}lede`, { step, steps })}
      </p>
      <ul className="m-0 ps-6" data-act-read>
        {lines.map((line, i) => (
          <li key={i} className="text-sm break-words" data-shown-from="wallet">
            {say(t, line)}
          </li>
        ))}
      </ul>
      <div
        className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-border bg-background px-1 py-3"
        data-ask-actions
      >
        <Button size="lg" type="button" variant="outline" onClick={() => answer(false)} data-act-stop>
          {t('act.stop')}
        </Button>
        <Button size="lg" type="button" onClick={() => answer(true)} disabled={!consent.ok} data-act-confirm-button>
          {t(`act.confirm.${of}button`)}
        </Button>
        <p className="m-0 text-sm text-muted-foreground">{t(`act.confirm.${of}stop-why`)}</p>
        {!consent.ok && (
          <p className="m-0 w-full text-sm text-muted-foreground" data-consent-refused>
            {consent.says}
          </p>
        )}
      </div>
    </>
  );
}
