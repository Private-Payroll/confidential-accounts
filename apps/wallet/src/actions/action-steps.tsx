/** An action's steps in its window, before it is approved, while it runs and once it has ended. */
import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import {
  Spinner,
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
  useText
} from 'vaults-ui';

import { GLYPH, Glyph, type IconSvgElement } from '../glyphs.js';
import type { StepShown, StepState } from './step-words.js';
import { say } from './window-lines.js';

/** Each state's mark, whether its word is written beside the step or only read aloud, and how the line is drawn. */
const LOOK: Readonly<
  Record<
    StepState,
    { readonly mark: IconSvgElement | null; readonly written: boolean; readonly line?: 'running' | 'error' | 'pending' }
  >
> = {
  done: { mark: GLYPH.check, written: false },
  running: { mark: null, written: false, line: 'running' },
  waiting: { mark: GLYPH.empty, written: false, line: 'pending' },
  'not-run': { mark: GLYPH.empty, written: false, line: 'pending' },
  'not-needed': { mark: GLYPH.none, written: true, line: 'pending' },
  'needs-approvals': { mark: GLYPH.clock, written: true, line: 'pending' },
  'waits-for-signer': { mark: GLYPH.clock, written: true, line: 'pending' },
  asking: { mark: GLYPH.question, written: true },
  'not-finished': { mark: GLYPH.close, written: true, line: 'error' },
  stopped: { mark: GLYPH.stop, written: true, line: 'pending' }
};

/** One step: its mark, its short form and what always stands beside it, with its detail folded under it. */
function StepRow({ step, n }: { readonly step: StepShown; readonly n: number }): ReactNode {
  const t = useText();
  const { title, detail, note, doing, state } = step;
  const look = state === null ? null : LOOK[state];
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state === 'running') row.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state]);
  return (
    <div
      ref={row}
      role="listitem"
      data-step={n}
      {...(state === null ? {} : { 'data-step-state': state })}
      {...(note === null ? {} : { 'data-step-note': note })}
    >
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine {...(look?.line === undefined ? {} : { status: look.line })}>
            <TraceIcon>
              {look === null && <span className="text-muted-foreground">{n}</span>}
              {look?.mark === null && <Spinner aria-label={t('act.step.running')} />}
              {look != null && look.mark !== null && (
                <Glyph icon={look.mark} {...(look.mark === GLYPH.empty ? { className: 'size-3' } : {})} />
              )}
            </TraceIcon>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <TraceTitle>{say(t, title)}</TraceTitle>
              {state !== null && look?.written === true && (
                <TraceDescription {...(look.line === 'error' ? { className: 'text-destructive' } : {})}>
                  {t(`act.step.${state}`)}
                </TraceDescription>
              )}
              {doing !== undefined && (
                <TraceDescription role="status" data-step-doing>
                  {typeof doing === 'string'
                    ? t(`act.step.doing.${doing}`)
                    : t('act.step.doing.proving-at-service', { service: doing.provingAt })}
                </TraceDescription>
              )}
              {note !== null && <TraceDescription>{t(`act.step.note.${note}`)}</TraceDescription>}
            </span>
            {state !== null && look?.written === false && <span className="sr-only">{t(`act.step.${state}`)}</span>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{say(t, detail)}</TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}

/** The one list of an action's steps. */
export function ActionSteps({ steps }: { readonly steps: readonly StepShown[] }): ReactNode {
  return (
    <Trace role="list" data-act-steps>
      {steps.map((step, i) => (
        <StepRow key={i} step={step} n={i + 1} />
      ))}
    </Trace>
  );
}

/** Words the window folds away under a line of their own. */
export function FoldedWords({ title, children }: { readonly title: string; readonly children: string }): ReactNode {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine status="pending">
          <TraceTitle>{title}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>{children}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
}
