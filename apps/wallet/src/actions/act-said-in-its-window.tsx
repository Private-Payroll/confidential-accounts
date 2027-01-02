/** What the window shows of an action before the passkey: what it acts on, its steps, and what is checked. */
import type { ActRequest, Ask } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Section, useText, WithMessages } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { ActionSteps, FoldedWords } from './action-steps.js';
import type { ActionDefinition, OwnWords, Said, ShownLine } from './definition.js';
import { stepsOf } from './how-it-ended.js';
import { stepsShown } from './step-words.js';
import { HeadlineWithItsSite, say, WindowLines } from './window-lines.js';

export type ShownState =
  | { readonly of: 'reading' }
  /** With the action's own words for this ask, where it has them. */
  | { readonly of: 'read'; readonly lines: readonly ShownLine[]; readonly own: OwnWords | null }
  | { readonly of: 'refused' };

/**
 * Reads the lines shown before the passkey. Anything they need is read by this wallet itself, without opening the seed.
 */
export function useShown(request: ActRequest | null, action: ActionDefinition | null): ShownState {
  const [found, setFound] = useState<{ request: ActRequest; action: ActionDefinition; shown: ShownState } | null>(null);
  useEffect(() => {
    if (request === null || action === null) return undefined;
    let alive = true;
    const tellIt = (shown: ShownState): void => {
      if (alive) setFound({ request, action, shown });
    };
    Promise.all([action.shown(request.intent), action.own?.(request.intent) ?? null]).then(
      ([lines, own]) => tellIt({ of: 'read', lines, own }),
      () => tellIt({ of: 'refused' })
    );
    return () => {
      alive = false;
    };
  }, [request, action]);
  /* What was read for an earlier ask or another action is not shown for this one. */
  return found !== null && found.request === request && found.action === action ? found.shown : { of: 'reading' };
}

/**
 * Draws an action's window in the action's own sentences, where it has them. With `said`, those words stand above the
 * rest, and `onClose` closes them.
 */
export function InItsOwnWords({
  own,
  said,
  onClose,
  children
}: {
  readonly own: Pick<OwnWords, 'more' | 'parts'> | null;
  readonly said?: Said;
  readonly onClose?: () => void;
  readonly children?: ReactNode;
}): ReactNode {
  if (own === null) return children;
  const { OwnWordsShown } = own.parts;
  return (
    <WithMessages more={own.more}>
      {said === undefined ? (
        children
      ) : (
        <OwnWordsShown said={said} onClose={onClose}>
          {children}
        </OwnWordsShown>
      )}
    </WithMessages>
  );
}

/** The headline of a window that asks: the action's own, where it has one for this ask, or else the common one. */
export function AskHeadline({
  kind,
  common,
  site,
  own
}: {
  readonly kind: Ask['kind'];
  readonly common: string;
  readonly site: string;
  readonly own: OwnWords | null;
}): ReactNode {
  if (own !== null) return <own.parts.OwnHeadline title={own.title} site={site} />;
  return (
    <h1 data-ask-window={kind} data-headline>
      <HeadlineWithItsSite site={site}>{common}</HeadlineWithItsSite>
    </h1>
  );
}

/** The steps an action runs and what it checks, each under its own title. */
function StepsAndChecks({
  request,
  action,
  own
}: {
  readonly request: ActRequest;
  readonly action: ActionDefinition;
  readonly own: OwnWords | null;
}): ReactNode {
  const t = useText();
  const steps = stepsOf(action, request);
  const checks = own?.checks ?? action.checksFor?.(request.intent) ?? action.checks;
  return (
    <>
      <Section
        list={false}
        box={false}
        aria-label={t('ask.act.steps-title')}
        title={t('ask.act.steps-title')}
        description={own === null && t('ask.act.steps-why', { count: steps.length })}
      >
        <ActionSteps steps={stepsShown(steps, () => null)} />
      </Section>
      {checks.length > 0 && (
        <Section
          list={false}
          box={false}
          aria-label={t('ask.act.checks-title')}
          title={t('ask.act.checks-title')}
          description={t('ask.act.checks-why')}
        >
          <WindowLines data-checked-after-the-passkey>
            {checks.map((check, i) => (
              <li key={i}>{say(t, check)}</li>
            ))}
          </WindowLines>
        </Section>
      )}
    </>
  );
}

/**
 * What the action does, shown before the passkey and before it runs. For an action with its own words, the steps and
 * checks are folded away.
 */
export function ActWhatItDoes({
  request,
  action,
  shown
}: {
  readonly request: ActRequest;
  readonly action: ActionDefinition;
  readonly shown: ShownState;
}): ReactNode {
  const t = useText();
  const hasItsOwn = action.own !== undefined;
  const own = shown.of === 'read' ? shown.own : null;
  const more = <StepsAndChecks request={request} action={action} own={own} />;
  return (
    <>
      {!hasItsOwn && (
        <p className="lede" data-what-it-does>
          {t('ask.act.lede')}
        </p>
      )}
      <Section list={false} box={false} aria-label={t('ask.act.shown-title')} title={t('ask.act.shown-title')}>
        {shown.of === 'reading' && (
          <p className="m-0 text-sm" data-act-reading>
            {t('ask.act.reading')}
          </p>
        )}
        {shown.of === 'refused' && (
          <StatusAlert tone="danger" title={t('ask.act.unread-title')}>
            <p className="m-0" data-act-unread>
              {t('ask.act.unread')}
            </p>
          </StatusAlert>
        )}
        {shown.of === 'read' && (
          <WindowLines data-act-shown>
            {shown.lines.map((line, i) => (
              <li key={i} data-shown-from={line.from}>
                {line.from === 'action'
                  ? say(t, line)
                  : t(line.from === 'page' ? 'ask.act.from-the-page' : 'ask.act.from-this-wallet', {
                      line: say(t, line)
                    })}
              </li>
            ))}
          </WindowLines>
        )}
      </Section>
      {!hasItsOwn && more}
      {own !== null && <FoldedWords title={t('act.confirm.how')}>{more}</FoldedWords>}
    </>
  );
}
