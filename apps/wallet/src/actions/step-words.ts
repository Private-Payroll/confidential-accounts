/** The one place a step's words are put together: its short form, the detail folded under it and the note always beside it. */
import type { RunState } from './action-run-shapes.js';
import type { ActionStep, StepEnd, StepStage, Words } from './definition.js';

/** What stands beside a step whatever becomes of it, never folded away. */
export type StepNote =
  | 'sends-money'
  | 'cannot-be-undone'
  | 'counts-as-approval'
  /** It can approve for the person something they did not press for. */
  | 'may-approve'
  | 'shares-secrets';

/** What a step's row says of it: how it ended, or where it is while the action runs. */
export type StepState = StepEnd | 'running' | 'asking' | 'waiting' | 'stopped';

/**
 * A step's short form is two to four words and names what it sends, spends or cannot undo; when it cannot, the step has
 * a note here. The same step has the same short form in every action, and never less than is true.
 */
export const STEP_NOTES: Readonly<Record<string, StepNote | 'counts-where-the-role-approves'>> = Object.freeze({
  'act.change-threshold.step.raise': 'counts-as-approval',
  'act.change-role.step.finish': 'may-approve',
  'act.convert.step.pay-wrap': 'sends-money',
  'act.convert.step.pay-unwrap': 'sends-money',
  'act.create-vault.step.start': 'may-approve',
  'act.invite.step.invite-signer': 'counts-as-approval',
  'act.one-off-payment.step.pay': 'sends-money',
  'act.one-off-payment.step.raise': 'counts-where-the-role-approves',
  'act.pay-run.step.pay': 'sends-money',
  'act.private-deposit.step.deposit': 'sends-money',
  'act.public-deposit.step.deposit': 'sends-money',
  'act.raise-run.step.raise': 'counts-where-the-role-approves',
  'act.raise-waiting-signer.step.raise': 'counts-as-approval',
  'act.recovery.step.carry': 'cannot-be-undone',
  'act.recovery.step.raise': 'counts-as-approval',
  'act.remove-signer.step.carry': 'cannot-be-undone',
  'act.remove-signer.step.raise': 'counts-as-approval',
  'act.retire-vault.step.carry': 'cannot-be-undone',
  'act.retire-vault.step.raise': 'counts-as-approval',
  'act.rotate-vault-secrets.step.change': 'may-approve',
  'act.set-policy-bar.step.raise': 'counts-as-approval',
  'act.set-spending-policy.step.raise': 'counts-as-approval',
  'act.upkeep.step.first': 'may-approve',
  'act.upkeep.step.last': 'shares-secrets',
  'act.withdraw-proposal.step.withdraw': 'cannot-be-undone'
});

/**
 * Steps that show what they are doing while they run. Their note is shown before the action is approved, and not once
 * it has started.
 */
const SAYS_WHAT_IT_DOES: ReadonlySet<string> = new Set(['act.create-vault.step.start', 'act.upkeep.step.last']);

/** One step as the window lists it; without a state before the action is approved. */
export interface StepShown {
  readonly title: Words;
  readonly detail: Words;
  readonly note: StepNote | null;
  /** What it is doing now, only while it runs. */
  readonly doing?: StepStage;
  readonly state: StepState | null;
}

/** The note a step has now; that proposing approves is said only once this wallet has read that it does. */
const noteOf = (key: string, proposingApproves: boolean | undefined): StepNote | null => {
  const note = Object.hasOwn(STEP_NOTES, key) ? STEP_NOTES[key]! : null;
  if (note !== 'counts-where-the-role-approves') return note;
  return proposingApproves === true ? 'counts-as-approval' : null;
};

/** The steps as listed, each in the state `of` gives its place, counted from one. */
export const stepsShown = (
  steps: readonly ActionStep[],
  of: (n: number) => StepState | null,
  proposingApproves?: boolean,
  doing?: StepStage
): readonly StepShown[] =>
  steps.map(({ title }, i) => {
    const state = of(i + 1);
    const note = noteOf(title.key, proposingApproves);
    /* A proposal somebody else had raised, or one never reached, took no approval from here. */
    const none = note === 'counts-as-approval' && (state === 'not-needed' || state === 'not-run');
    const saidBefore = state !== null && SAYS_WHAT_IT_DOES.has(title.key);
    return {
      title,
      detail: { ...title, key: `${title.key}.detail` },
      note: none || saidBefore ? null : note,
      ...(state === 'running' && doing !== undefined ? { doing } : {}),
      state
    };
  });

/** Where step `n` is while the action runs, or while its one question waits for the person. */
export const stateWhileItRuns =
  (at: RunState, asking = false) =>
  (n: number): StepState => {
    if (n === at.step) return asking ? 'asking' : 'running';
    return n > at.step ? 'waiting' : (at.passed[n - 1] ?? 'not-run');
  };

/** Where step `n` was left once the action ended: as it said itself when it ran to its end, else stopped or not finished. */
export const stateOnceOver =
  (at: RunState, stopped: 'by-the-person' | 'by-itself' | null) =>
  (n: number): StepState => {
    const passed = at.passed[n - 1];
    if (passed !== undefined || stopped === null || n < at.step) return passed ?? 'not-run';
    if (n > at.step) return 'not-run';
    return stopped === 'by-the-person' ? 'stopped' : 'not-finished';
  };

/** The title of an action with nothing left over, and nothing left to say. */
export const DONE_TITLE = 'act.over.done-title';
export const MORE_TITLE = 'act.over.more-title';

const LEFT_OVER: ReadonlySet<StepState | null> = new Set(['needs-approvals', 'waits-for-signer', 'not-finished']);
const isUpkeep = (s: StepShown): boolean => s.title.key.startsWith('act.upkeep.step.');

/** Whether what is left over is the company's upkeep, which the next action goes on with. */
export const upkeepLeft = (steps: readonly StepShown[]): boolean =>
  steps.some((s) => LEFT_OVER.has(s.state) && isUpkeep(s));

/**
 * The title of an action that ran to its end: what its first own step that is not over waits for, more to do, or done.
 * Upkeep left over is only ever more to do, so an action that was done, a payment above all, never reads as failed.
 */
export const titleOnceDone = (steps: readonly StepShown[]): string => {
  const left = steps.filter((s) => LEFT_OVER.has(s.state));
  const own = left.find((s) => !isUpkeep(s));
  if (own !== undefined) return `act.step.${own.state}`;
  return left.length > 0 || steps.some((s) => s.state === 'not-run') ? MORE_TITLE : DONE_TITLE;
};
