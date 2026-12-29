import { type ReactElement, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import {
  Alert,
  AlertDescription,
  Amount,
  AMOUNT_KIND,
  Button,
  Field,
  FieldError,
  FieldLabel,
  Input,
  Section,
  SectionRow,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  useText
} from 'vaults-ui';

import { type OneOffRow, type PayableVendor, payableVendors } from '../adapters/company-records.js';
import {
  ONE_OFF_FIELD,
  ONE_OFF_NAME_MOST,
  ONE_OFF_PROBLEM,
  ONE_OFF_REASON_MOST,
  type OneOffDraft,
  type OneOffField,
  oneOffLeg,
  type OneOffProblem,
  oneOffProblem,
  PROPOSAL_ACTED,
  type ProposalActed,
  raiseOneOff,
  runCurrencies,
  WHY
} from '../adapters/proposal-acts.js';
import { OPENED, READ } from '../adapters/reads.js';
import { CHOICE, type Offered, useChosen } from '../fields/use-chosen.js';
import { ReadAgain, useVaultChoice, type VaultChoice } from '../fields/vault-choice.js';
import { PAGE } from '../pages.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { ActedSays, useProposalAct } from '../records/proposal-act.js';
import { PublicFacts } from '../records/public-facts.js';
import { useVaultCalled } from '../records/vault-names.js';
import { PageLink } from '../router.js';
import { CompanyNotListed } from '../shell/company-not-listed.js';
import { PanelFooter, useHolds, usePanel } from '../shell/right-panel.js';
import { Approve } from './approve.js';

/** The payee select's choice for an address typed in, which no vendor entry can be called. */
const TYPED = '*';

/** Pays someone from a vault, in the panel, which keeps the answer while the records are read again. With `pay` it approves
 * or carries on that payment; without, it raises one from `vault`, or from the vault chosen, to `vendor` or an address. */
export function OneOffPayment({
  vault,
  symbol,
  vendor,
  pay
}: {
  vault?: string;
  symbol?: string;
  vendor?: string;
  pay?: OneOffRow;
}) {
  /* Counted up when the person starts another payment, so that it starts from an empty form. */
  const [payment, setPayment] = useState(0);
  if (pay !== undefined) return <Approving pay={pay} vault={vault ?? ''} />;
  return (
    <Raise
      key={payment}
      onAnother={() => setPayment((n) => n + 1)}
      {...(vault === undefined ? {} : { vault })}
      {...(symbol === undefined ? {} : { symbol })}
      {...(vendor === undefined ? {} : { vendor })}
    />
  );
}

function Approving({ pay, vault }: { pay: OneOffRow; vault: string }) {
  const t = useText();
  const vaultName = useVaultCalled()(vault) ?? t('oneOff.vault.unnamed');
  const approved = pay.proposal.status === 'approved';
  return (
    <div className="flex flex-col gap-4 text-sm" data-action="one-off-approve-panel" data-one-off={pay.id}>
      <Section
        title={approved ? t('oneOff.paying.title') : t('oneOff.pay.title')}
        empty={null}
        data-part="one-off-summary"
      >
        <SectionRow data-fact="payee">{t('oneOff.pay.payee', { payee: pay.payee })}</SectionRow>
        <SectionRow data-fact="amount">
          {pay.amount === null ? (
            t('records.unrecognisedOne')
          ) : (
            <Amount value={pay.amount} kind={AMOUNT_KIND.toBePaid} />
          )}
        </SectionRow>
        <SectionRow data-fact="reason">{t('oneOff.pay.reason', { reason: pay.reason })}</SectionRow>
        <SectionRow data-fact="approvals">
          {pay.needed === null
            ? t('oneOff.pay.approvalsUnknown', { approvals: pay.approvals })
            : t('oneOff.pay.approvals', { approvals: pay.approvals, needed: pay.needed })}
        </SectionRow>
      </Section>
      {pay.leg === null ? null : <PublicFacts leg={pay.leg} vaultName={vaultName} payment />}
      <p className="text-muted-foreground" data-one-off-note>
        {approved ? t('oneOff.paying.walletNote') : t('oneOff.pay.walletNote')}
      </p>
      <Approve row={pay.proposal} />
    </div>
  );
}

function Answered({ act, done }: { act: ReturnType<typeof useProposalAct>; done: string }) {
  const t = useText();
  const own = { [WHY.notRaised]: t('oneOff.why.not-raised') };
  return <ActedSays phase={act.phase} result={act.result} done={done} own={own} />;
}

/** Whether a payment may be on its way after its act stopped, by the wallet's own word or its silence. */
const maybeSent = (result: ProposalActed | null): boolean =>
  result?.of === PROPOSAL_ACTED.stopped && (result.partial || result.handedOver);

function useProblemSays(): Record<OneOffProblem, string> {
  const t = useText();
  return {
    [ONE_OFF_PROBLEM.noAsset]: t('oneOff.problem.no-asset'),
    [ONE_OFF_PROBLEM.noAmount]: t('oneOff.problem.no-amount'),
    [ONE_OFF_PROBLEM.badAmount]: t('oneOff.problem.bad-amount'),
    [ONE_OFF_PROBLEM.zeroAmount]: t('oneOff.problem.zero-amount'),
    [ONE_OFF_PROBLEM.tooManyDecimals]: t('oneOff.problem.too-many-decimals'),
    [ONE_OFF_PROBLEM.noAddress]: t('oneOff.problem.no-address'),
    [ONE_OFF_PROBLEM.badAddress]: t('oneOff.problem.bad-address'),
    [ONE_OFF_PROBLEM.noReason]: t('oneOff.problem.no-reason'),
    [ONE_OFF_PROBLEM.reasonTooLong]: t('oneOff.problem.reason-too-long', { count: ONE_OFF_REASON_MOST }),
    [ONE_OFF_PROBLEM.nameTooLong]: t('oneOff.problem.name-too-long', { count: ONE_OFF_NAME_MOST }),
    [ONE_OFF_PROBLEM.noVault]: t('oneOff.problem.no-vault')
  };
}

const vendorId = (v: PayableVendor): string => v.id;
const sameVendor = (a: PayableVendor, b: PayableVendor): boolean => a.address === b.address && a.name === b.name;

/** Who is paid: an address typed, or a vendor chosen from the vendor list and kept as the person saw it. */
function usePayee(preset: string | undefined) {
  const t = useText();
  const { company } = useCompanyRecords();
  const belief = company?.of === OPENED.open ? company.vendorsBelief : undefined;
  const offered: Offered<PayableVendor> =
    company === null
      ? null
      : belief?.of === READ.read
        ? { of: READ.read, value: payableVendors(belief.value.rows) }
        : { of: READ.unreadable };
  const vendor = useChosen(offered, vendorId, {
    sameTo: sameVendor,
    ...(preset === undefined ? {} : { first: preset })
  });
  const [typing, setTyping] = useState(preset === undefined);
  const [address, setAddress] = useState('');
  const [name, setName] = useState('');
  const says = { vendor: vendor.seen?.name ?? '' };
  const problem = typing
    ? null
    : vendor.stands === CHOICE.gone
      ? t('oneOff.payee.gone', says)
      : vendor.stands === CHOICE.changed
        ? t('oneOff.payee.changed', says)
        : vendor.stands === CHOICE.unread
          ? t('oneOff.payee.unread')
          : null;
  return {
    typing,
    stands: typing ? CHOICE.chosen : vendor.stands,
    vendor: typing ? null : vendor.seen,
    value: typing ? TYPED : vendor.value,
    offered: offered?.of === READ.read ? offered.value : vendor.seen === null ? [] : [vendor.seen],
    problem,
    choose: (id: string): void => {
      setTyping(id === TYPED);
      if (id !== TYPED) vendor.choose(id);
    },
    typed: { address, name, setAddress, setName }
  };
}

type Payee = ReturnType<typeof usePayee>;
type Says = (field: OneOffField) => string | null;

/** One choice of the form, with what is wrong with it; what was chosen stays named when it can no longer be paid or paid from. */
function ChoiceField({
  label,
  value,
  named,
  problem,
  readAgain,
  locked,
  onChoose,
  children,
  ...marks
}: {
  'data-field': string;
  label: string;
  value: string;
  named: string;
  problem: ReactElement | null;
  readAgain: boolean;
  locked: boolean;
  onChoose: (value: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Field data-invalid={problem !== null || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select value={value} onValueChange={onChoose} disabled={locked}>
        <SelectTrigger id={id} {...marks} aria-invalid={problem !== null}>
          <SelectValue placeholder={named} />
        </SelectTrigger>
        <SelectContent>{children}</SelectContent>
      </Select>
      {problem}
      {readAgain ? <ReadAgain /> : null}
    </Field>
  );
}

function VaultField({ choice, locked, says }: { choice: VaultChoice; locked: boolean; says: Says }) {
  const t = useText();
  const problem = choice.problem ?? says(ONE_OFF_FIELD.vault);
  return (
    <ChoiceField
      data-field="vault"
      label={t('oneOff.vault')}
      value={choice.value}
      named={choice.called ?? t('oneOff.vault.choose')}
      problem={locked || problem === null ? null : <FieldError data-problem="vault">{problem}</FieldError>}
      readAgain={!locked && choice.stands === CHOICE.unread}
      locked={locked}
      onChoose={choice.choose}
    >
      {choice.rows.map((v) => (
        <SelectItem key={v.value} value={v.value}>
          {v.called}
        </SelectItem>
      ))}
    </ChoiceField>
  );
}

function PayeeFields({
  payee,
  readAgain,
  locked,
  says
}: {
  payee: Payee;
  readAgain: boolean;
  locked: boolean;
  says: Says;
}) {
  const t = useText();
  const ids = { address: useId(), name: useId() };
  const { typed } = payee;
  return (
    <>
      <ChoiceField
        data-field="payee-choice"
        label={t('oneOff.payee')}
        value={payee.value}
        named={payee.vendor?.name ?? t('oneOff.payee.choose')}
        problem={
          locked || payee.problem === null ? null : <FieldError data-problem="payee-choice">{payee.problem}</FieldError>
        }
        readAgain={readAgain && !locked && payee.stands === CHOICE.unread}
        locked={locked}
        onChoose={payee.choose}
      >
        <SelectItem value={TYPED}>{t('oneOff.payee.typed')}</SelectItem>
        {payee.offered.map((v) => (
          <SelectItem key={v.id} value={v.id}>
            {v.name}
          </SelectItem>
        ))}
      </ChoiceField>
      {payee.typing ? (
        <>
          <Field data-invalid={says(ONE_OFF_FIELD.payee) !== null || undefined}>
            <FieldLabel htmlFor={ids.address}>{t('oneOff.address')}</FieldLabel>
            <Input
              id={ids.address}
              data-field="payee"
              value={typed.address}
              disabled={locked}
              aria-invalid={says(ONE_OFF_FIELD.payee) !== null}
              onChange={(e) => typed.setAddress(e.target.value)}
            />
            {says(ONE_OFF_FIELD.payee) === null ? null : (
              <FieldError data-problem="payee">{says(ONE_OFF_FIELD.payee)}</FieldError>
            )}
          </Field>
          <Field data-invalid={says(ONE_OFF_FIELD.name) !== null || undefined}>
            <FieldLabel htmlFor={ids.name}>{t('oneOff.name')}</FieldLabel>
            <Input
              id={ids.name}
              data-field="payee-name"
              value={typed.name}
              disabled={locked}
              onChange={(e) => typed.setName(e.target.value)}
            />
            {says(ONE_OFF_FIELD.name) === null ? null : (
              <FieldError data-problem="name">{says(ONE_OFF_FIELD.name)}</FieldError>
            )}
          </Field>
        </>
      ) : payee.vendor === null || payee.stands === CHOICE.gone || payee.stands === CHOICE.changed ? null : (
        <p className="break-all text-muted-foreground" data-one-off-vendor-address>
          {t('oneOff.vendor.address', { address: payee.vendor.address })}
        </p>
      )}
    </>
  );
}

/** What the form ends with when the payment may be on its way: where to look for it, and a new form for another. */
function MaybeSent({ onAnother }: { onAnother: () => void }) {
  const t = useText();
  const panel = usePanel();
  const said = useRef<HTMLDivElement>(null);
  /* The press that was held is gone, so the person is brought to what is said in its place. */
  useEffect(() => {
    said.current?.focus();
  }, []);
  return (
    <div className="flex flex-col gap-3" data-may-be-sent>
      <Alert ref={said} tabIndex={-1} role="alert">
        <AlertDescription>{t('oneOff.maybeSent')}</AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <PageLink to={PAGE.proposals} onClick={panel.close} data-action="go-proposals">
            {t('oneOff.goProposals')}
          </PageLink>
        </Button>
        <Button type="button" variant="outline" data-action="another-payment" onClick={onAnother}>
          {t('oneOff.another')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('oneOff.another.note')}</p>
    </div>
  );
}

function Raise({
  vault: fixed,
  symbol,
  vendor: preset,
  onAnother
}: {
  vault?: string;
  symbol?: string;
  vendor?: string;
  onAnother: () => void;
}) {
  const t = useText();
  const ids = { form: useId(), token: useId(), whyOff: useId(), amount: useId(), reason: useId() };
  const act = useProposalAct();
  const view = useCompanyView();
  const problems = useProblemSays();
  const currencies = runCurrencies();
  const currency = useChosen({ of: READ.read, value: currencies }, (c) => c.code, {
    /* One the form was opened for and cannot pay in is said, and no other put in its place. */
    first: (symbol === undefined ? currencies[0] : currencies.find((c) => c.symbol === symbol))?.code ?? ''
  });
  const vaultNow = useVaultChoice(fixed);
  const payeeNow = usePayee(preset);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  /* The payment as it was pressed: what the form shows and says from then on, whatever is read again under it. */
  const [sent, setSent] = useState<{ draft: OneOffDraft; vault: VaultChoice; payee: Payee } | null>(null);
  const maySent = maybeSent(act.result);
  const locked = act.phase !== null || act.done || maySent;
  const live: OneOffDraft = {
    vault: vaultNow.vault,
    token: currency.stands === CHOICE.chosen ? currency.value : '',
    amount,
    payee: (payeeNow.typing ? payeeNow.typed.address : payeeNow.vendor?.address) ?? '',
    payeeName: (payeeNow.typing ? payeeNow.typed.name : payeeNow.vendor?.name) ?? '',
    reason,
    vendor: payeeNow.vendor?.id ?? null
  };
  const { draft, vault, payee } = locked && sent !== null ? sent : { draft: live, vault: vaultNow, payee: payeeNow };
  const vaultName = vault.called ?? t('oneOff.vault.unnamed');
  /* Opened from a vault's page, the form only names that vault, until it can no longer pay out and another has to be chosen. */
  const opened =
    fixed !== undefined &&
    (vault.value === fixed.toLowerCase() || vault.stands === CHOICE.reading || vault.stands === CHOICE.unread);
  const leg = oneOffLeg(draft);
  const wrong = tried && !locked ? oneOffProblem(draft) : null;
  const says: Says = (field) => (wrong !== null && wrong.field === field ? problems[wrong.problem] : null);
  const reading = view === null || vault.stands === CHOICE.reading || payee.stands === CHOICE.reading;
  const choosable =
    vault.problem === null && payee.stands === CHOICE.chosen && currency.stands === CHOICE.chosen && !reading;
  /* What the press waits for; a list not read is told at its own field, and a field not filled in at the press. */
  const whyOff = reading
    ? t('records.stillReading')
    : vault.stands === CHOICE.gone
      ? t('oneOff.problem.no-vault')
      : payee.stands === CHOICE.none
        ? t('oneOff.problem.no-payee')
        : null;
  const noCurrency = currency.stands !== CHOICE.chosen;
  const wrongAmount = noCurrency ? null : says(ONE_OFF_FIELD.amount);
  useHolds(
    maySent || (!act.done && [amount, reason, payeeNow.typed.address, payeeNow.typed.name].some((one) => one !== '')),
    act.phase !== null
  );

  const raise = (): void => {
    if (locked || !choosable) return;
    setTried(true);
    if (oneOffProblem(live) !== null) return;
    setSent({ draft: live, vault: vaultNow, payee: payeeNow });
    act.start((personId, companyId, onStep) => raiseOneOff(personId, companyId, live, onStep));
  };
  const state = act.result?.of === PROPOSAL_ACTED.done ? act.result.state : null;
  const done = state === 'paid' || state === 'already-paid' ? t('oneOff.done.paid') : t('oneOff.done.raised');

  return (
    <form
      id={ids.form}
      className="flex max-w-xl flex-col gap-4 text-sm"
      data-action="one-off-panel"
      onSubmit={(e) => {
        e.preventDefault();
        raise();
      }}
    >
      <CompanyNotListed after={vault.stands} />
      {opened ? (
        <>
          <p data-one-off-from>{t('oneOff.from', { vault: vaultName })}</p>
          {locked || vault.problem === null ? null : <FieldError data-problem="vault">{vault.problem}</FieldError>}
          {!locked && vault.stands === CHOICE.unread ? <ReadAgain /> : null}
        </>
      ) : (
        <VaultField choice={vault} locked={locked} says={says} />
      )}
      <PayeeFields payee={payee} readAgain={vault.stands !== CHOICE.unread} locked={locked} says={says} />
      <Field data-invalid={wrongAmount !== null || undefined}>
        <FieldLabel htmlFor={ids.amount}>{t('oneOff.amount')}</FieldLabel>
        <div className="flex gap-2">
          <Input
            id={ids.amount}
            data-field="amount"
            value={amount}
            disabled={locked}
            aria-invalid={wrongAmount !== null}
            onChange={(e) => setAmount(e.target.value)}
          />
          <Select value={currency.value} onValueChange={currency.choose} disabled={locked}>
            <SelectTrigger id={ids.token} aria-label={t('invite.currency')} data-field="currency">
              <SelectValue placeholder={currency.seen?.symbol} />
            </SelectTrigger>
            <SelectContent>
              {currencies.map((c) => (
                <SelectItem key={c.code} value={c.code}>
                  {c.symbol}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {wrongAmount === null ? null : <FieldError data-problem="amount">{wrongAmount}</FieldError>}
        {locked || !noCurrency ? null : <FieldError data-problem="currency">{t('oneOff.problem.no-asset')}</FieldError>}
      </Field>
      <Field data-invalid={says(ONE_OFF_FIELD.reason) !== null || undefined}>
        <FieldLabel htmlFor={ids.reason}>{t('oneOff.reason')}</FieldLabel>
        <Input
          id={ids.reason}
          data-field="reason"
          value={reason}
          disabled={locked}
          aria-invalid={says(ONE_OFF_FIELD.reason) !== null}
          onChange={(e) => setReason(e.target.value)}
        />
        {says(ONE_OFF_FIELD.reason) === null ? null : (
          <FieldError data-problem="reason">{says(ONE_OFF_FIELD.reason)}</FieldError>
        )}
      </Field>
      {leg === null ? null : <PublicFacts leg={leg} vaultName={vaultName} payment />}
      {maySent ? null : (
        <p className="text-muted-foreground" data-one-off-note>
          {t('oneOff.walletNote')}
        </p>
      )}
      <PanelFooter>
        {maySent ? (
          <MaybeSent onAnother={onAnother} />
        ) : (
          <div className="flex flex-col gap-4">
            <div>
              <Button
                type="submit"
                form={ids.form}
                disabled={locked || !choosable}
                aria-describedby={ids.whyOff}
                data-action="raise-one-off"
              >
                {t('oneOff.raise')}
              </Button>
            </div>
            {locked || whyOff === null ? null : (
              <p id={ids.whyOff} className="text-xs text-muted-foreground" data-why-off>
                {whyOff}
              </p>
            )}
            <Answered act={act} done={done} />
          </div>
        )}
      </PanelFooter>
    </form>
  );
}
