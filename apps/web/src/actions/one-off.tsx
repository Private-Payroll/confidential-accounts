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
import { AmountField, RaiseButton, ReasonField } from '../fields/one-off-fields.js';
import { CHOICE, type Offered, useChosen } from '../fields/use-chosen.js';
import { ReadAgain, useVaultChoice, type VaultChoice } from '../fields/vault-choice.js';
import { PAGE } from '../pages.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { ActedSays, useProposalAct } from '../records/proposal-act.js';
import { useProving } from '../records/proving.js';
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
      <Approve row={pay.proposal} inPanel />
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
  result?.of === PROPOSAL_ACTED.stopped && (result.partial || result.handedOver || result.held === true);

/** Whether the wallet tells that a proving service holds this payment. */
const heldOf = (result: ProposalActed | null): boolean => result?.of === PROPOSAL_ACTED.stopped && result.held === true;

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
function MaybeSent({ onAnother, held }: { onAnother: () => void; held: boolean }) {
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
        {held ? <AlertDescription data-proving-sent>{t('proving.sent')}</AlertDescription> : null}
        <AlertDescription>{held ? t('oneOff.maybeSent.look') : t('oneOff.maybeSent')}</AlertDescription>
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

/** The currency paid in: the one the form was opened for, or the first. One it cannot pay in is said, never swapped. */
function useCurrency(symbol: string | undefined) {
  const currencies = runCurrencies();
  const chosen = useChosen({ of: READ.read, value: currencies }, (c) => c.code, {
    first: (symbol === undefined ? currencies[0] : currencies.find((c) => c.symbol === symbol))?.code ?? ''
  });
  return { ...chosen, currencies };
}

function draftOf(
  vault: string,
  currency: ReturnType<typeof useCurrency>,
  amount: string,
  payee: Payee,
  reason: string
): OneOffDraft {
  return {
    vault,
    token: currency.stands === CHOICE.chosen ? currency.value : '',
    amount,
    payee: (payee.typing ? payee.typed.address : payee.vendor?.address) ?? '',
    payeeName: (payee.typing ? payee.typed.name : payee.vendor?.name) ?? '',
    reason,
    vendor: payee.vendor?.id ?? null
  };
}

/** What the press waits for. A list not read is told at its own field, and a field not filled in at the press. */
const whyNot = (t: ReturnType<typeof useText>, vault: VaultChoice, payee: Payee): string | null => {
  if (vault.stands === CHOICE.gone) return t('oneOff.problem.no-vault');
  return payee.stands === CHOICE.none ? t('oneOff.problem.no-payee') : null;
};

/** The one vault the form was opened for, named, with why it cannot pay where it cannot. */
function OpenedFrom({ choice, name, locked }: { choice: VaultChoice; name: string; locked: boolean }) {
  const t = useText();
  return (
    <>
      <p data-one-off-from>{t('oneOff.from', { vault: name })}</p>
      {locked || choice.problem === null ? null : <FieldError data-problem="vault">{choice.problem}</FieldError>}
      {!locked && choice.stands === CHOICE.unread ? <ReadAgain /> : null}
    </>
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
  const form = useId();
  const act = useProposalAct();
  const view = useCompanyView();
  const problems = useProblemSays();
  const currency = useCurrency(symbol);
  const vaultNow = useVaultChoice(fixed);
  const payeeNow = usePayee(preset);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  /* The payment as it was pressed: what the form shows and says from then on, whatever is read again under it. */
  const [sent, setSent] = useState<{ draft: OneOffDraft; vault: VaultChoice; payee: Payee } | null>(null);
  const maySent = maybeSent(act.result);
  const locked = act.phase !== null || act.done || maySent;
  const live = draftOf(vaultNow.vault, currency, amount, payeeNow, reason);
  const { draft, vault, payee } = locked && sent !== null ? sent : { draft: live, vault: vaultNow, payee: payeeNow };
  const vaultName = vault.called ?? t('oneOff.vault.unnamed');
  /* Opened from a vault's page, the form only names that vault, until it can no longer pay out and another has to be chosen. */
  const opened =
    fixed !== undefined &&
    (vault.value === fixed.toLowerCase() || vault.stands === CHOICE.reading || vault.stands === CHOICE.unread);
  const leg = oneOffLeg(draft);
  const proving = useProving(leg?.form ?? null);
  const wrong = tried && !locked ? oneOffProblem(draft) : null;
  const says: Says = (field) => (wrong !== null && wrong.field === field ? problems[wrong.problem] : null);
  const reading = view === null || vault.stands === CHOICE.reading || payee.stands === CHOICE.reading;
  const choosable =
    vault.problem === null && payee.stands === CHOICE.chosen && currency.stands === CHOICE.chosen && !reading;
  const whyOff = reading ? t('records.stillReading') : whyNot(t, vault, payee);
  const wrongAmount = currency.stands === CHOICE.chosen ? says(ONE_OFF_FIELD.amount) : null;
  useHolds(
    maySent || (!act.done && [amount, reason, payeeNow.typed.address, payeeNow.typed.name].some((one) => one !== '')),
    act.phase !== null
  );

  const raise = (): void => {
    if (locked || !choosable) return;
    setTried(true);
    if (oneOffProblem(live) !== null) return;
    setSent({ draft: live, vault: vaultNow, payee: payeeNow });
    const asked = proving.provedOn === undefined ? live : { ...live, provedOn: proving.provedOn };
    act.start((personId, companyId, onStep) => raiseOneOff(personId, companyId, asked, onStep));
  };
  const state = act.result?.of === PROPOSAL_ACTED.done ? act.result.state : null;
  const done = state === 'paid' || state === 'already-paid' ? t('oneOff.done.paid') : t('oneOff.done.raised');

  return (
    <form
      id={form}
      className="flex max-w-xl flex-col gap-4 text-sm"
      data-action="one-off-panel"
      onSubmit={(e) => {
        e.preventDefault();
        raise();
      }}
    >
      <CompanyNotListed after={vault.stands} />
      {opened ? (
        <OpenedFrom choice={vault} name={vaultName} locked={locked} />
      ) : (
        <VaultField choice={vault} locked={locked} says={says} />
      )}
      <PayeeFields payee={payee} readAgain={vault.stands !== CHOICE.unread} locked={locked} says={says} />
      <AmountField currency={currency} amount={amount} setAmount={setAmount} locked={locked} wrong={wrongAmount} />
      <ReasonField reason={reason} setReason={setReason} locked={locked} wrong={says(ONE_OFF_FIELD.reason)} />
      {leg === null ? null : <PublicFacts leg={leg} vaultName={vaultName} payment />}
      {maySent ? null : (
        <p className="text-muted-foreground" data-one-off-note>
          {t('oneOff.walletNote')}
        </p>
      )}
      {maySent ? null : proving.says}
      <PanelFooter>
        {maySent ? (
          <MaybeSent onAnother={onAnother} held={heldOf(act.result)} />
        ) : (
          <RaiseButton form={form} off={locked || !choosable} whyOff={locked ? null : whyOff}>
            <Answered act={act} done={done} />
          </RaiseButton>
        )}
      </PanelFooter>
    </form>
  );
}
