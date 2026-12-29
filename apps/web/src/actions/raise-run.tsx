import { type ReactNode, useId, useState } from 'react';
import {
  AlertDescription,
  Button,
  Field,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  RadioGroup,
  RadioGroupItem,
  useText
} from 'vaults-ui';

import {
  PROPOSAL_ACTED,
  RAISE_RUN_WHY,
  raiseRun,
  type RaiseRunActed,
  type RaiseRunWhy,
  RUN_FORM,
  RUN_LIST,
  runCurrencies,
  type RunForm,
  type RunList,
  runMayBeSent,
  WINDOW_OF
} from '../adapters/proposal-acts.js';
import { READ } from '../adapters/reads.js';
import { PaymentWindow, usePaymentWindow } from '../fields/payment-window.js';
import { CHOICE, useChosen } from '../fields/use-chosen.js';
import { ReadAgain, useVaultChoice, type VaultChoice } from '../fields/vault-choice.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { ActDone, ActOutcome, type ActPhase, ActStopped } from '../records/proposal-act.js';
import { useSession } from '../session.js';
import { CompanyNotListed } from '../shell/company-not-listed.js';
import { PanelFooter, useHolds } from '../shell/right-panel.js';

/** The choice of `from` a control names, or undefined for none of them. */
const chosenOf = <T extends string>(from: Readonly<Record<string, T>>, named: string): T | undefined =>
  Object.values(from).find((one) => one === named);

/** A month as the wallet draws a run for one. */
const A_MONTH = /^[0-9]{4}-[0-9]{2}$/u;

const thisMonth = (): string => new Date().toISOString().slice(0, 7);

/** The panel New run opens: a month, whom it pays, the vault, the currency and form, and the window it is paid in. The wallet
 * draws the run, shows its people and total and asks there; its answer is kept while the records are read again. */
export function RaiseRun() {
  const view = useCompanyView();
  const t = useText();
  const formId = useId();
  const { person, company: companyId } = useSession();
  const { reload } = useCompanyRecords();
  const [startedAt] = useState(thisMonth);
  const [month, setMonth] = useState(startedAt);
  const [list, setList] = useState<RunList>(RUN_LIST.employees);
  const vault = useVaultChoice();
  const currencies = runCurrencies();
  const currency = useChosen({ of: READ.read, value: currencies }, (c) => c.code);
  const token = currency.stands === CHOICE.chosen ? currency.value : '';
  const [form, setForm] = useState<RunForm>(RUN_FORM.shielded);
  const period = usePaymentWindow(true);
  /* Whether the person has changed what the form started with, which a press beside the panel then keeps. */
  const [changed, setChanged] = useState(false);
  const change =
    (to: (named: string) => void) =>
    (named: string): void => {
      setChanged(true);
      to(named);
    };
  const [phase, setPhase] = useState<ActPhase>(null);
  const [result, setResult] = useState<RaiseRunActed | null>(null);
  const locked = phase !== null || result?.of === PROPOSAL_ACTED.done || runMayBeSent(result);
  const { given } = period;
  const off = companyId === null || vault.vault === '' || token === '' || !A_MONTH.test(month);
  /* What the press waits for that the form does not say beside a field already. */
  const whyOff = !A_MONTH.test(month)
    ? t('raiseRun.problem.no-month')
    : vault.stands === CHOICE.none && vault.rows.length > 0
      ? t('oneOff.problem.no-vault')
      : currency.stands !== CHOICE.chosen
        ? t('oneOff.problem.no-asset')
        : null;
  useHolds(changed || period.touched || month !== startedAt);

  const raise = async (): Promise<void> => {
    if (view === null || locked || off || given.of !== WINDOW_OF.given) return;
    setResult(null);
    setPhase({ step: 0, steps: 0 });
    const ended = await raiseRun(
      person.id,
      view,
      { period: month, list, vault: vault.vault, token, form, opensAt: given.opensAt, closesAt: given.closesAt },
      (step, steps) => setPhase({ step, steps })
    );
    setPhase(null);
    setResult(ended);
    if (ended.of === PROPOSAL_ACTED.done || (ended.of === PROPOSAL_ACTED.stopped && ended.handedOver)) reload();
  };

  return (
    <form
      id={formId}
      className="flex max-w-xl flex-col gap-4 text-sm"
      data-action="raise-run-panel"
      onSubmit={(e) => {
        e.preventDefault();
        void raise();
      }}
    >
      <CompanyNotListed after={vault.stands} />
      <FieldSet disabled={locked}>
        <FieldLegend variant="label">{t('raiseRun.month')}</FieldLegend>
        <Input
          type="month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          aria-label={t('raiseRun.month')}
          data-field="month"
        />
      </FieldSet>
      <Choice
        data-field="list"
        legend={t('raiseRun.list')}
        value={list}
        locked={locked}
        onChoose={change((v) => setList(chosenOf(RUN_LIST, v) ?? list))}
      >
        <Option value={RUN_LIST.employees} data-list={RUN_LIST.employees}>
          {t('raiseRun.list.employees')}
        </Option>
        <Option value={RUN_LIST.vendors} data-list={RUN_LIST.vendors}>
          {t('raiseRun.list.vendors')}
        </Option>
      </Choice>
      <VaultToPayFrom vault={vault} locked={locked} onChoose={change(vault.choose)} />
      <Choice
        data-field="currency"
        legend={t('raiseRun.currency')}
        value={currency.value}
        locked={locked}
        onChoose={change(currency.choose)}
      >
        {currencies.map((c) => (
          <Option key={c.code} value={c.code} data-token={c.code}>
            {c.name}
          </Option>
        ))}
      </Choice>
      <Choice
        data-field="form"
        legend={t('raiseRun.form')}
        value={form}
        locked={locked}
        onChoose={change((v) => setForm(chosenOf(RUN_FORM, v) ?? form))}
      >
        <Option value={RUN_FORM.shielded} data-form={RUN_FORM.shielded}>
          {t('raiseRun.form.private')}
        </Option>
        <Option value={RUN_FORM.unshielded} data-form={RUN_FORM.unshielded}>
          {t('raiseRun.form.public')}
        </Option>
      </Choice>
      <PaymentWindow period={period} missing={t('raiseRun.window.missing')} locked={locked} />
      <p className="text-muted-foreground" data-raise-run-note>
        {t('raiseRun.walletNote')}
      </p>
      <Press form={formId} off={off || given.of !== WINDOW_OF.given} whyOff={whyOff} phase={phase} result={result} />
    </form>
  );
}

/** The press that draws the run, gone once the run may be on its way, with what it waits for and what came of it. */
function Press({
  form,
  off,
  whyOff,
  phase,
  result
}: {
  form: string;
  off: boolean;
  whyOff: string | null;
  phase: ActPhase;
  result: RaiseRunActed | null;
}) {
  const t = useText();
  const whyId = useId();
  const locked = phase !== null || result?.of === PROPOSAL_ACTED.done;
  return (
    <PanelFooter>
      <div className="flex flex-col gap-4">
        {runMayBeSent(result) ? null : (
          <div>
            <Button type="submit" form={form} disabled={locked || off} aria-describedby={whyId} data-action="raise-run">
              {t('raiseRun.raise')}
            </Button>
          </div>
        )}
        {whyOff === null || locked || runMayBeSent(result) ? null : (
          <p id={whyId} className="text-xs text-muted-foreground" data-why-off>
            {whyOff}
          </p>
        )}
        <Said phase={phase} result={result} />
      </div>
    </PanelFooter>
  );
}

type Marks = Readonly<Partial<Record<`data-${string}`, string>>>;

/** One choice of the form among a few, all shown. */
function Choice({
  legend,
  value,
  locked,
  onChoose,
  children,
  ...marks
}: {
  legend: string;
  value: string;
  locked: boolean;
  onChoose: (value: string) => void;
  children: ReactNode;
} & Marks) {
  return (
    <FieldSet disabled={locked}>
      <FieldLegend variant="label">{legend}</FieldLegend>
      <RadioGroup value={value} onValueChange={onChoose} {...marks}>
        {children}
      </RadioGroup>
    </FieldSet>
  );
}

function Option({ value, children, ...marks }: { value: string; children: ReactNode } & Marks) {
  const id = useId();
  return (
    <Field orientation="horizontal">
      <RadioGroupItem value={value} id={id} {...marks} />
      <FieldLabel htmlFor={id}>{children}</FieldLabel>
    </Field>
  );
}

/** The vaults the run can be paid from, none filled in when there are several. */
function VaultToPayFrom({
  vault,
  locked,
  onChoose
}: {
  vault: VaultChoice;
  locked: boolean;
  onChoose: (vault: string) => void;
}) {
  const t = useText();
  return (
    <FieldSet disabled={locked}>
      <FieldLegend variant="label">{t('raiseRun.vault')}</FieldLegend>
      {vault.rows.length === 0 && vault.stands === CHOICE.unread ? null : vault.rows.length === 0 ? (
        <NoVault read={vault.stands === CHOICE.none} />
      ) : (
        <RadioGroup value={vault.value} onValueChange={onChoose} data-field="vault">
          {vault.rows.map((v) => (
            <Option key={v.value} value={v.value} data-vault={v.vault}>
              {v.called}
            </Option>
          ))}
        </RadioGroup>
      )}
      {vault.problem === null || locked ? null : <FieldError data-problem="vault">{vault.problem}</FieldError>}
      {vault.stands === CHOICE.unread && !locked ? <ReadAgain /> : null}
    </FieldSet>
  );
}

/** Why there is no vault to choose: the company has none that can pay, or its vaults were not read. */
function NoVault({ read }: { read: boolean }) {
  const t = useText();
  return read ? (
    <p className="text-muted-foreground" data-raise-run-no-vault>
      {t('raiseRun.noVault')}
    </p>
  ) : (
    <p className="text-muted-foreground" data-raise-run-vaults-not-read>
      {t('raiseRun.vaultsNotRead')}
    </p>
  );
}

function Said({ phase, result }: { phase: ActPhase; result: RaiseRunActed | null }) {
  const t = useText();
  const says: Record<RaiseRunWhy, string> = {
    [RAISE_RUN_WHY.seat]: t('raiseRun.why.seat'),
    [RAISE_RUN_WHY.notARun]: t('raiseRun.why.not-a-run'),
    [RAISE_RUN_WHY.paymentTime]: t('raiseRun.why.window'),
    [RAISE_RUN_WHY.notAsShown]: t('raiseRun.why.not-as-shown'),
    [RAISE_RUN_WHY.notRaised]: t('raiseRun.why.not-raised'),
    [RAISE_RUN_WHY.mayBeSent]: t('raiseRun.why.may-be-sent'),
    [RAISE_RUN_WHY.stopped]: t('signers.why.stopped'),
    [RAISE_RUN_WHY.other]: t('raiseRun.why.other')
  };
  const ended = result?.of === PROPOSAL_ACTED.done ? result : null;
  const stopped = result?.of === PROPOSAL_ACTED.stopped ? result : null;
  return (
    <ActOutcome phase={phase} refused={result?.of === PROPOSAL_ACTED.refused ? result.why : null}>
      {ended === null ? null : (
        <ActDone data-acted data-raise-state={ended.state ?? ''}>
          {ended.approvals !== null && ended.needed !== null
            ? t('raiseRun.done.counted', { approvals: ended.approvals, needed: ended.needed })
            : t('raiseRun.done')}
        </ActDone>
      )}
      {stopped === null ? null : (
        <ActStopped
          calm={stopped.why === RAISE_RUN_WHY.mayBeSent || stopped.handedOver}
          data-raise-stopped={stopped.why}
        >
          <AlertDescription>{says[stopped.why]}</AlertDescription>
          {stopped.handedOver && stopped.why !== RAISE_RUN_WHY.mayBeSent ? (
            <AlertDescription>{t('signers.sent')}</AlertDescription>
          ) : null}
        </ActStopped>
      )}
    </ActOutcome>
  );
}
