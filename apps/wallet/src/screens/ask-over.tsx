import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { CopyText, useText } from 'vaults-ui';

import { InItsOwnWords } from '../actions/act-said-in-its-window.js';
import { ActionSteps } from '../actions/action-steps.js';
import type { Words } from '../actions/definition.js';
import type { EndedHere } from '../actions/ended-here.js';
import { awaitingOf, doneLinesOf, doneTitleOf, mustBeRead } from '../actions/how-it-ended.js';
import { say } from '../actions/window-lines.js';
import { StatusAlert } from '../components/status.js';
import { hrefOf } from '../routes.js';

/** What the wallet says once a request has been answered and nothing more is coming in this window. */
export function AskOver({ framed }: { readonly framed: boolean }): ReactNode {
  const t = useText();
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <>
      <h1 ref={heading} tabIndex={-1} data-ask-over>
        {t('ask.over.title')}
      </h1>
      <p className="lede">{t('ask.over.lede')}</p>
      <p className="m-0 text-sm text-muted-foreground">{t(framed ? 'ask.over.framed' : 'ask.over.close')}</p>
      {!framed && (
        <p style={{ marginTop: '1.5rem' }}>
          <a href={hrefOf('home')}>
            <span className="inline-block rtl:rotate-180">&larr;</span> {t('ask.over.home')}
          </a>
        </p>
      )}
    </>
  );
}

/** What pressing again on the page does, for an action where it differs from carrying on. */
const CONTINUE: Readonly<Record<string, string>> = Object.freeze({
  'create-vault': 'act.create-vault.over.continue',
  'private-deposit': 'act.private-deposit.over.continue',
  'public-deposit': 'act.public-deposit.over.continue',
  'one-off-payment': 'act.one-off-payment.over.continue',
  'change-threshold': 'act.change-threshold.over.continue',
  'remove-signer': 'act.remove-signer.over.continue'
});

/**
 * How many transactions sent by this wallet may still land. Those that had gone through are left out, and a payment that
 * only a proving service could send is counted separately.
 */
const sentHere = ({ ended, heldByAService, went }: Pick<EndedHere, 'ended' | 'heldByAService' | 'went'>): number =>
  ended.unconfirmed - (heldByAService ?? 0) - (went ?? 0);

/** The stopped window's title, from the runner's own count of the transactions that had left the wallet by then. */
const titleOf = (end: EndedHere): string => {
  const { ended, went, notTaken } = end;
  if (ended.why !== 'check-failed') return `act.why.${ended.why ?? 'step-failed'}`;
  if (sentHere(end) > 0) return 'act.over.refused-maybe-sent';
  if (went !== undefined) return 'act.over.stopped-after-sending';
  return notTaken === true ? 'act.over.not-taken' : 'act.why.check-failed';
};

/** What the wallet says once an action has ended, done or stopped: its steps as they were left, and why it stopped. */
export function ActOver({ end, framed }: { readonly end: EndedHere; readonly framed: boolean }): ReactNode {
  const t = useText();
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const { ended, says, listed, own } = end;
  const stopped = ended.ended === 'stopped';
  const awaiting = awaitingOf(ended);
  if (own !== undefined) {
    return (
      <InItsOwnWords own={own} said={own}>
        <ActionSteps steps={listed} />
        <LockedAgain end={end} framed={framed} />
      </InItsOwnWords>
    );
  }
  return (
    <>
      <h1 ref={heading} tabIndex={-1} className="mb-0" data-ask-over data-act-ended={ended.ended}>
        {stopped
          ? t('act.over.stopped-title', { step: ended.step, steps: ended.steps })
          : t(doneTitleOf(ended, listed))}
      </h1>
      {!stopped &&
        doneLinesOf(ended, listed).map((w) => (
          <p key={w.key} className="m-0 text-sm" data-act-left-to-do={w.key}>
            {say(t, w)}
          </p>
        ))}
      <ActionSteps steps={listed} />
      {stopped && <WhyItStopped end={end} />}
      {!stopped &&
        awaiting === null &&
        says !== null &&
        [says, ...(end.more ?? [])].map((w, i) => <ShownAtTheEnd key={i} words={w} />)}
      <LockedAgain end={end} framed={framed} />
    </>
  );
}

/** That the wallet has locked, and where the person goes on from here. */
function LockedAgain({ end, framed }: { readonly end: EndedHere; readonly framed: boolean }): ReactNode {
  const t = useText();
  return (
    <p className="m-0 text-xs text-muted-foreground" data-act-locked>
      {t(end.abandoned ? 'act.over.locked-cut-off' : 'act.over.locked')}{' '}
      {t(!framed ? 'ask.over.close' : mustBeRead(end) ? 'act.over.read-then-close' : 'ask.over.framed')}
    </p>
  );
}

/** What a done action gave its window to show; a link to hand on stands in a field of its own, with Copy beside it. */
function ShownAtTheEnd({ words }: { readonly words: Words }): ReactNode {
  const t = useText();
  const link = words.values?.['link'];
  if (typeof link !== 'string') {
    return (
      <p className="m-0 font-mono wrap-anywhere" data-act-shown-at-the-end>
        {say(t, words)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-act-shown-at-the-end>
      <p className="m-0 text-sm wrap-anywhere">{say(t, words)}</p>
      <CopyText
        text={link}
        label={t('act.over.copy-link')}
        copied={t('act.over.link-copied')}
        refused={t('act.over.link-not-copied')}
      />
    </div>
  );
}

/** Why an action stopped, what of it may still reach the network, and what pressing again does. */
function WhyItStopped({ end }: { readonly end: EndedHere }): ReactNode {
  const t = useText();
  const { ended, says } = end;
  const sent = sentHere(end);
  return (
    <StatusAlert tone="warning" title={t(titleOf(end))}>
      {says !== null && (
        <p className="m-0" data-act-says>
          {say(t, says)}
        </p>
      )}
      {end.heldByAService !== undefined && (
        <p className="m-0" data-act-held-by-a-service>
          {t('act.prove-here.may-still-send')}
        </p>
      )}
      {sent > 0 && (
        <p className="m-0" data-act-unconfirmed>
          {t('act.over.unconfirmed', { count: sent })}
        </p>
      )}
      {end.more?.map((w, i) => (
        <ShownAtTheEnd key={i} words={w} />
      ))}
      <p className="m-0" data-act-continue>
        {t(Object.hasOwn(CONTINUE, ended.intent) ? CONTINUE[ended.intent]! : 'act.over.continue')}
      </p>
    </StatusAlert>
  );
}
