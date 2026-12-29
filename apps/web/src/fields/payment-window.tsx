import { useId, useState } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel, FieldSet, Input, useText } from 'vaults-ui';

import { paymentWindow, WINDOW_OF, WINDOW_PROBLEM, type WindowProblem } from '../adapters/proposal-acts.js';
import { useTicker } from '../stage-progress.js';

/** A run's window as New run fills it in: how many days from now it opens, and how many days after that it closes. */
const FILLED_IN = { opensInDays: 1, closesInDays: 3 } as const;

/** A moment as a `datetime-local` field holds it, in the person's own time: to the minute, with no zone. */
const TYPED_LENGTH = 16;
const asTyped = (d: Date): string =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, TYPED_LENGTH);

const EMPTY = { opens: '', closes: '' } as const;

/** Tomorrow at this hour, and three days after that at the same hour, by the person's own calendar and clock. */
function filledIn(now: Date): { readonly opens: string; readonly closes: string } {
  const at = (days: number): string =>
    asTyped(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, now.getHours()));
  return { opens: at(FILLED_IN.opensInDays), closes: at(FILLED_IN.opensInDays + FILLED_IN.closesInDays) };
}

/**
 * The window a run is paid in, as the person has it in a form: worked out once when the form opens, and theirs from then on.
 * @param fill whether it starts filled in
 */
export function usePaymentWindow(fill: boolean) {
  const [typed, setTyped] = useState(() => (fill ? filledIn(new Date()) : EMPTY));
  const [touched, setTouched] = useState(false);
  const given = paymentWindow(typed.opens, typed.closes, useTicker());
  return {
    ...typed,
    given,
    /** Whether the person has changed either end. */
    touched,
    change: (over: Partial<typeof typed>): void => {
      setTouched(true);
      setTyped((was) => ({ ...was, ...over }));
    }
  };
}

/** The two ends of a run's window, what opening means for taking the run back, and what is wrong with them. */
export function PaymentWindow({
  period,
  missing,
  locked
}: {
  period: ReturnType<typeof usePaymentWindow>;
  /** What to say while an end is not given. */
  missing: string;
  locked: boolean;
}) {
  const t = useText();
  const ids = { opens: useId(), closes: useId(), problem: useId() };
  const { given } = period;
  const wrong = given.of !== WINDOW_OF.given && !locked;
  const says: Record<WindowProblem, string> = {
    [WINDOW_PROBLEM.missing]: missing,
    [WINDOW_PROBLEM.past]: t('raiseRun.window.past'),
    [WINDOW_PROBLEM.order]: t('raiseRun.window.order')
  };
  return (
    <FieldSet disabled={locked}>
      <Field>
        <FieldLabel htmlFor={ids.opens}>{t('raiseRun.opens')}</FieldLabel>
        <Input
          id={ids.opens}
          type="datetime-local"
          value={period.opens}
          onChange={(e) => period.change({ opens: e.target.value })}
          data-field="opens"
          aria-invalid={wrong}
          aria-describedby={ids.problem}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={ids.closes}>{t('raiseRun.closes')}</FieldLabel>
        <Input
          id={ids.closes}
          type="datetime-local"
          value={period.closes}
          onChange={(e) => period.change({ closes: e.target.value })}
          data-field="closes"
          aria-invalid={wrong}
          aria-describedby={ids.problem}
        />
      </Field>
      <FieldDescription data-window-means>{t('raiseRun.window.means')}</FieldDescription>
      {given.of === WINDOW_OF.given || locked ? null : (
        <FieldError id={ids.problem} data-window-problem={given.problem}>
          {says[given.problem]}
        </FieldError>
      )}
    </FieldSet>
  );
}
