import { type ReactNode, useId } from 'react';
import {
  Button,
  Field,
  FieldError,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useText
} from 'vaults-ui';

import { CHOICE } from './use-chosen.js';

/** The currency chosen on a form that pays, and those it offers. */
interface PaidIn {
  readonly value: string;
  readonly stands: string;
  readonly seen: { readonly symbol: string } | null | undefined;
  readonly choose: (code: string) => void;
  readonly currencies: readonly { readonly code: string; readonly symbol: string }[];
}

export function AmountField({
  currency,
  amount,
  setAmount,
  locked,
  wrong
}: {
  currency: PaidIn;
  amount: string;
  setAmount: (amount: string) => void;
  locked: boolean;
  wrong: string | null;
}) {
  const t = useText();
  const ids = { amount: useId(), token: useId() };
  return (
    <Field data-invalid={wrong !== null || undefined}>
      <FieldLabel htmlFor={ids.amount}>{t('oneOff.amount')}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={ids.amount}
          data-field="amount"
          value={amount}
          disabled={locked}
          aria-invalid={wrong !== null}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Select value={currency.value} onValueChange={currency.choose} disabled={locked}>
          <SelectTrigger id={ids.token} aria-label={t('invite.currency')} data-field="currency">
            <SelectValue placeholder={currency.seen?.symbol} />
          </SelectTrigger>
          <SelectContent>
            {currency.currencies.map((c) => (
              <SelectItem key={c.code} value={c.code}>
                {c.symbol}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {wrong === null ? null : <FieldError data-problem="amount">{wrong}</FieldError>}
      {locked || currency.stands === CHOICE.chosen ? null : (
        <FieldError data-problem="currency">{t('oneOff.problem.no-asset')}</FieldError>
      )}
    </Field>
  );
}

export function ReasonField({
  reason,
  setReason,
  locked,
  wrong
}: {
  reason: string;
  setReason: (reason: string) => void;
  locked: boolean;
  wrong: string | null;
}) {
  const t = useText();
  const id = useId();
  return (
    <Field data-invalid={wrong !== null || undefined}>
      <FieldLabel htmlFor={id}>{t('oneOff.reason')}</FieldLabel>
      <Input
        id={id}
        data-field="reason"
        value={reason}
        disabled={locked}
        aria-invalid={wrong !== null}
        onChange={(e) => setReason(e.target.value)}
      />
      {wrong === null ? null : <FieldError data-problem="reason">{wrong}</FieldError>}
    </Field>
  );
}

/** The press that raises the payment, why it is off where it is, and under them what came of it. */
export function RaiseButton({
  form,
  off,
  whyOff,
  children
}: {
  form: string;
  off: boolean;
  whyOff: string | null;
  children: ReactNode;
}) {
  const t = useText();
  const id = useId();
  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button type="submit" form={form} disabled={off} aria-describedby={id} data-action="raise-one-off">
          {t('oneOff.raise')}
        </Button>
      </div>
      {whyOff === null ? null : (
        <p id={id} className="text-xs text-muted-foreground" data-why-off>
          {whyOff}
        </p>
      )}
      {children}
    </div>
  );
}
