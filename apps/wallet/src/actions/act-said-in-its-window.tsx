/** What an action does, as its window shows it before the passkey: what it acts on, its steps and what is checked. */
import type { ActRequest } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Section, useText } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import type { ActionDefinition, ActionStep, ShownLine, Words } from './definition.js';

export type ShownState =
  | { readonly of: 'reading' }
  | { readonly of: 'read'; readonly lines: readonly ShownLine[] }
  | { readonly of: 'refused' };

/** Reads the lines the window shows before the passkey; any read behind them is this wallet's own and needs no seed. */
export function useShown(request: ActRequest | null, action: ActionDefinition | null): ShownState {
  const [found, setFound] = useState<{ request: ActRequest; action: ActionDefinition; shown: ShownState } | null>(null);
  useEffect(() => {
    if (request === null || action === null) return undefined;
    let alive = true;
    const say = (shown: ShownState): void => {
      if (alive) setFound({ request, action, shown });
    };
    action.shown(request.intent).then(
      (lines) => say({ of: 'read', lines }),
      () => say({ of: 'refused' })
    );
    return () => {
      alive = false;
    };
  }, [request, action]);
  /* What was read for another ask or action is not this one's. */
  return found !== null && found.request === request && found.action === action ? found.shown : { of: 'reading' };
}

/** An action's steps, or none when its definition cannot list them; the runner then ends it as a failed step. */
export const stepsOf = (action: ActionDefinition, request: ActRequest): readonly ActionStep[] => {
  try {
    return action.steps(request.intent);
  } catch {
    /* The runner asks for the steps again, and says there that they could not be listed. */
    return [];
  }
};

/** An action's own words, in the window's language. */
export const say = (t: (key: string, values?: Record<string, unknown>) => string, words: Words): string =>
  t(words.key, { ...(words.values ?? {}) });

/** What the action does, as its window shows it before the passkey and before it runs. */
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
  const steps = stepsOf(action, request);
  const checks = action.checksFor?.(request.intent) ?? action.checks;
  return (
    <>
      <p className="lede" data-what-it-does>
        {t('ask.act.lede')}
      </p>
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
          <ul className="m-0 ps-6" data-act-shown>
            {shown.lines.map((line, i) => (
              <li key={i} className="text-sm break-words" data-shown-from={line.from}>
                {line.from === 'action'
                  ? say(t, line)
                  : t(line.from === 'page' ? 'ask.act.from-the-page' : 'ask.act.from-this-wallet', {
                      line: say(t, line)
                    })}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        list={false}
        box={false}
        aria-label={t('ask.act.steps-title')}
        title={t('ask.act.steps-title')}
        description={t('ask.act.steps-why', { count: steps.length })}
      >
        <ol className="m-0 ps-6" data-act-steps>
          {steps.map((step, i) => (
            <li key={i} className="text-sm break-words">
              {say(t, step.title)}
            </li>
          ))}
        </ol>
      </Section>
      {checks.length > 0 && (
        <Section
          list={false}
          box={false}
          aria-label={t('ask.act.checks-title')}
          title={t('ask.act.checks-title')}
          description={t('ask.act.checks-why')}
        >
          <ul className="m-0 ps-6" data-checked-after-the-passkey>
            {checks.map((check, i) => (
              <li key={i} className="text-sm break-words">
                {say(t, check)}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
