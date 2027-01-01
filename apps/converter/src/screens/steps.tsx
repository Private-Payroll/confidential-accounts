/** The steps of a payment the page can follow: Lace's proof, approval and wait. */
import { CircleIcon, HelpCircleIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { Spinner } from 'vaults-ui/components/spinner';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
} from 'vaults-ui/components/trace';
import { useText } from 'vaults-ui/i18n/provider';

import { Icon } from '../components/parts.js';
import type { RunStep } from '../wallets/wallet.js';

export type StepState = 'done' | 'running' | 'waiting' | 'asking';

export interface Step {
  readonly title: string;
  readonly state: StepState;
  readonly note?: string;
  readonly detail: string;
}

const LINE = { done: undefined, running: 'running', waiting: 'pending', asking: undefined } as const;
const ICONS = { done: Tick02Icon, asking: HelpCircleIcon, waiting: CircleIcon } as const;

function OneStep({ title, state, note, detail }: Step) {
  const t = useText();
  const said = state === 'asking' ? t('step.asking') : null;
  /* What the icon alone shows is said too. */
  const unseen = state === 'done' || state === 'waiting' ? t(`step.${state}`) : null;
  const status = LINE[state];
  return (
    <div role="listitem">
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine {...(status === undefined ? {} : { status })}>
            <TraceIcon>
              {state === 'running' ? <Spinner aria-label={t('step.running')} /> : <Icon icon={ICONS[state]} />}
            </TraceIcon>
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <TraceTitle>{title}</TraceTitle>
              {said === null ? null : <TraceDescription>{said}</TraceDescription>}
              {note === undefined ? null : <TraceDescription>{note}</TraceDescription>}
              {unseen === null ? null : <span className="sr-only">{unseen}</span>}
            </span>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>{detail}</TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  );
}

export const Steps = ({ steps }: { steps: readonly Step[] }) => (
  <Trace role="list">
    {steps.map((step) => (
      <OneStep key={step.title} {...step} />
    ))}
  </Trace>
);

/** Which of Lace's three steps is under way at each step of a run. */
const AT: Record<RunStep, number> = { reading: 0, proving: 0, asking: 1, paying: 1, waiting: 2, looking: 2 };

export function useLaceSteps(step: RunStep): readonly Step[] {
  const t = useText();
  const at = AT[step];
  const stateOf = (i: number): StepState => (i < at ? 'done' : i > at ? 'waiting' : i === 1 ? 'asking' : 'running');
  return [
    { title: t('step.proof'), state: stateOf(0), detail: t('step.proof.detail') },
    { title: t('step.approve'), state: stateOf(1), note: t('step.approve.note'), detail: t('step.approve.detail') },
    { title: t('step.wait'), state: stateOf(2), detail: t('step.wait.detail') }
  ];
}
