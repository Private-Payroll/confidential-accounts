/**
 * What the window says when an action ends: how each step ended, the title, and whether the person must read it before
 * the window goes.
 */
import type { ActEnded } from 'midnight-identity/profile/channel';
import type { ActRequest } from 'midnight-identity/profile/request';

import type { RunEnded, RunState } from './action-run-shapes.js';
import type { ActionDefinition, ActionStep, Words } from './definition.js';
import {
  DONE_TITLE,
  MORE_TITLE,
  stateOnceOver,
  type StepShown,
  stepsShown,
  titleOnceDone,
  upkeepLeft
} from './step-words.js';

/** An action's steps, or none when its definition cannot list them; the runner then ends it as a failed step. */
export const stepsOf = (action: ActionDefinition, request: ActRequest): readonly ActionStep[] => {
  try {
    return action.steps(request.intent);
  } catch {
    /* The runner asks for the steps again, and says there that they could not be listed. */
    return [];
  }
};

/** The action's steps, each as the end leaves it. */
export const listedOnceOver = (
  action: ActionDefinition,
  request: ActRequest,
  at: RunState,
  ended: ActEnded
): readonly StepShown[] => {
  const stopped = ended.ended === 'done' ? null : ended.why === 'stopped' ? 'by-the-person' : 'by-itself';
  return stepsShown(
    stepsOf(action, request),
    stateOnceOver({ ...at, step: ended.step }, stopped),
    at.proposingApproves
  );
};

/** The actions that, when their proposal still lacks approvals, end by saying how many it has and how many it needs. */
const AWAITING: Readonly<Record<string, string>> = Object.freeze({
  'one-off-payment': 'act.one-off-payment.over.awaiting',
  'approve-proposal': 'act.one-off-payment.over.awaiting'
});

/**
 * The words and the counts for an action that finished while its proposal still waits for approvals; null for any other
 * end.
 */
export const awaitingOf = (
  ended: ActEnded
): { readonly key: string; readonly approvals: number; readonly needed: number } | null => {
  const o = ended.outcome;
  if (ended.ended !== 'done' || o === undefined || o['state'] !== 'awaiting-approvals') return null;
  if (!Object.prototype.hasOwnProperty.call(AWAITING, ended.intent)) return null;
  const { approvals, needed } = o;
  return typeof approvals === 'number' && typeof needed === 'number'
    ? { key: AWAITING[ended.intent]!, approvals, needed }
    : null;
};

/** Whether what a finished action proposed or approved has fewer approvals than it needs, by the action's own count. */
const shortOfApprovals = (o: ActEnded['outcome']): boolean =>
  typeof o?.['approvals'] === 'number' && typeof o['needed'] === 'number' && o['approvals'] < o['needed'];

/**
 * The title for a run proposed or approved here that has paid nobody yet and is paid by another press; null for
 * anything else.
 */
const stillToPay = ({
  intent,
  outcome
}: ActEnded): 'act.raise-run.over.proposed' | 'act.raise-run.over.approved' | null => {
  if (intent === 'raise-run') return 'act.raise-run.over.proposed';
  return intent === 'approve-proposal' && outcome?.['state'] === 'ready-to-pay' ? 'act.raise-run.over.approved' : null;
};

/** The title of an action that ran to its end. */
export const doneTitleOf = (ended: ActEnded, listed: readonly StepShown[]): string => {
  const awaiting = awaitingOf(ended);
  if (awaiting !== null) return `${awaiting.key}-title`;
  if (shortOfApprovals(ended.outcome)) return 'act.step.needs-approvals';
  const unpaid = stillToPay(ended);
  const title = titleOnceDone(listed);
  return unpaid !== null && title === DONE_TITLE ? unpaid : title;
};

/** The sentences under a finished action's title: what is still missing, and whether to press again. */
export const doneLinesOf = (ended: ActEnded, listed: readonly StepShown[]): readonly Words[] => {
  const o = ended.outcome ?? {};
  const awaiting = awaitingOf(ended);
  if (awaiting !== null) {
    return [{ key: awaiting.key, values: { approvals: awaiting.approvals, needed: awaiting.needed } }];
  }
  const { approvals, needed, paid, owed } = o;
  const title = doneTitleOf(ended, listed);
  return [
    ...(shortOfApprovals(o) ? [{ key: 'act.over.approvals', values: { approvals: approvals!, needed: needed! } }] : []),
    ...(stillToPay(ended) === null ? [] : [{ key: 'act.raise-run.over.nobody-paid' }]),
    ...(ended.intent === 'pay-run' && title === 'act.step.not-finished' && paid !== undefined && owed !== undefined
      ? [{ key: 'act.pay-run.over.partly', values: { paid, owed } }]
      : []),
    ...(title === MORE_TITLE && upkeepLeft(listed) ? [{ key: 'act.over.upkeep-left' }] : [])
  ];
};

/**
 * Whether the window stays until the person has read it. It does, unless the action simply finished and has nothing to
 * show.
 */
export const mustBeRead = (end: Pick<RunEnded, 'ended' | 'says' | 'listed'>): boolean =>
  end.ended.ended !== 'done' || end.says !== null || doneTitleOf(end.ended, end.listed) !== DONE_TITLE;
