import { SquareLock02Icon } from '@hugeicons/core-free-icons';
import { type ReactNode, useEffect, useState } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Amount,
  AMOUNT_KIND,
  AmountFigureOnly,
  type AmountKind,
  AmountLoading,
  Badge,
  Button,
  EmptyState,
  formatDate,
  PageLoading,
  PrivatePill,
  StatTile,
  StatTiles,
  type TokenAmount,
  useLanguage,
  useText
} from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import { AdmitPerson } from '../actions/admit.js';
import {
  companyPagesOpen,
  type CompanyRecords,
  type InvitationRow,
  INVITED,
  OPENED,
  READ,
  type Read,
  type VendorRow,
  visibilityKnown
} from '../adapters/company-records.js';
import {
  ADMIT_BY,
  type AdmitBy,
  PAID,
  type Paid,
  PAID_STATE,
  type PersonRow,
  type PersonStanding,
  type ProposalRow,
  type RunRow,
  STANDING,
  type VaultRow
} from '../adapters/company-rows.js';
import { PERSON_KIND, type PersonKind } from '../adapters/person-acts.js';
import { ACT_REFUSAL, type ActRefusal } from '../adapters/refusals.js';
import {
  COULD_NOT_READ,
  PRIVATE_MONEY,
  type VaultPrivateMoney as VaultPrivateMoneyHeld
} from '../adapters/vault-private-money.js';
import { PAGE } from '../pages.js';
import { PageLink } from '../router.js';
import { useSession } from '../session.js';
import { usePanel } from '../shell/right-panel.js';
import { useCompanyRecords } from './company-records.js';
import { proposalsNotRead } from './counts.js';
import { RetiredMayHold, retiredVaultShown, useRetiredVaultOnChain } from './retired-vault.js';
import { holdsMoney, MONEY, useVaultMoney, type VaultMoney } from './vault-money.js';
import { VaultName } from './vault-names.js';
import { isPending, PendingPill, useStandingSays } from './vault-pending.js';

/* The pieces the pages that read are made of: the records opened or why not, one read's rows or why not, and what is
 * shown on more than one page. */

/** How a day and a month are written: in the person's language. A run's month is read as written, in no time zone, so it is the same month everywhere. */
const DAY = { dateStyle: 'medium' } as const;
const MONTH = { month: 'long', year: 'numeric', timeZone: 'UTC' } as const;

/** A day the service wrote, in the person's language, for a phrase to carry; empty when the service wrote no day. */
export function useDay(): (at: string) => string {
  const language = useLanguage();
  return (at) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : formatDate(d, language, DAY);
  };
}

/** A day the service wrote, in the person's language, on its own. */
export function Day({ at }: { at: string }) {
  const day = useDay();
  return <time dateTime={at}>{day(at)}</time>;
}

/** A calendar date (`YYYY-MM-DD`) shown as written, built and shown in UTC so it never moves a day with the viewer's
 * zone. Anything else gives ''. */
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;
const CALENDAR_DAY = { ...DAY, timeZone: MONTH.timeZone } as const;
export function useCalendarDay(): (date: string) => string {
  const language = useLanguage();
  return (date) => {
    if (!CALENDAR_DATE.test(date)) return '';
    const d = new Date(Date.parse(date));
    return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date
      ? ''
      : formatDate(d, language, CALENDAR_DAY);
  };
}

/** A calendar date as the day it is, or as written when it is not one; the one way a date of a record is written in a phrase. */
export function useDayAsWritten(): (date: string) => string {
  const calendar = useCalendarDay();
  return (date) => calendar(date) || date;
}

/** A calendar date of a record shown as the day it is, or Not set when the record holds none. */
export function CalendarDate({ date }: { date: string | null }) {
  const t = useText();
  const written = useDayAsWritten();
  return date === null ? <>{t('people.notSet')}</> : <time dateTime={date}>{written(date)}</time>;
}

/** A moment (an ISO UTC time) shown with its date and time in the viewer's own zone. Anything that is not a moment gives ''. */
const MOMENT = { dateStyle: 'medium', timeStyle: 'short' } as const;
export function useMoment(): (at: string) => string {
  const language = useLanguage();
  return (at) => {
    const d = new Date(at);
    return Number.isNaN(d.getTime()) ? '' : formatDate(d, language, MOMENT);
  };
}

/** A run's month, in the person's language. */
export function useMonth(): (period: string) => string {
  const language = useLanguage();
  return (period) => {
    /* A month written as the service writes one (year and month) is read as its first day, in no time zone. */
    const d = new Date(period);
    return Number.isNaN(d.getTime()) ? period : formatDate(d, language, MONTH);
  };
}

/** One read: its rows, or a line saying it could not be read, so one that failed hides nothing another read. `unreadable`,
 * when given, is the words for that in place of the general line. */
export function ReadOf<T>({
  read,
  unreadable,
  children
}: {
  read: Read<T>;
  unreadable?: ReactNode;
  children: (value: T) => ReactNode;
}) {
  const t = useText();
  if (read.of === READ.unreadable)
    return (
      <p className="text-sm text-muted-foreground" data-unreadable>
        {unreadable ?? t('records.unreadable')}
      </p>
    );
  return <>{children(read.value)}</>;
}

/** Where the notice stands: in place of the records, or above those that did open. */
const PART = { records: 'records', notice: 'notice' } as const;

/** A company the person's wallet has not opened on this visit: says so, with the one press that asks the wallet. `part` is
 * where it stands: in place of the records, or above those that did open. */
function OpenWithYourWallet({ part }: { part: (typeof PART)[keyof typeof PART] }) {
  const t = useText();
  const { openKeys } = useCompanyRecords();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ActRefusal | null>(null);
  const press = async (): Promise<void> => {
    setBusy(true);
    setRefused(null);
    setRefused(await openKeys());
    setBusy(false);
  };
  return (
    <Alert
      className="max-w-xl"
      data-records={part === PART.records ? 'not-opened-yet' : undefined}
      data-records-notice={part === PART.notice ? 'not-opened-yet' : undefined}
    >
      <AlertDescription>
        {part === PART.records ? t('records.notOpened.says') : t('records.notOpened.some')}
      </AlertDescription>
      <div className="mt-2">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            void press();
          }}
          data-action="open-with-your-wallet"
        >
          {t('records.notOpened.open')}
        </Button>
      </div>
      {refused === null ? null : <ActRefused why={refused} />}
    </Alert>
  );
}

/** The shown company's records, opened, handed to `children`; or why they are not, and what opens them. */
export function WithRecords({ children }: { children: (records: CompanyRecords) => ReactNode }) {
  const t = useText();
  const { company: shown } = useSession();
  const { company, openKeys, reload } = useCompanyRecords();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<ActRefusal | null>(null);
  /* While these pages are on screen, opening the saved keys opens this company too; leaving them names none. */
  useEffect(() => (shown === null ? undefined : companyPagesOpen(shown)), [shown]);
  if (shown === null)
    return (
      <p className="text-sm text-muted-foreground" data-no-company>
        {t('records.noCompany')}
      </p>
    );
  if (company === null) return <PageLoading data-reading="" />;
  if (company.of === OPENED.open) {
    return company.notOpened === undefined || company.notOpened.length === 0 ? (
      <>{children(company)}</>
    ) : (
      <>
        <OpenWithYourWallet part={PART.notice} />
        {children(company)}
      </>
    );
  }
  if (company.of === OPENED.refused && company.why === ACT_REFUSAL.notOpenedYet)
    return <OpenWithYourWallet part={PART.records} />;
  if (company.of === OPENED.refused) {
    /* A key given since the wallet was asked reaches this page only when it is asked again. */
    const withTheWallet = company.why === ACT_REFUSAL.recordsNotReadYet;
    return (
      <div className="flex max-w-xl flex-col gap-3" data-records={company.of}>
        <ActRefused why={company.why} />
        <div>
          <Button
            variant="outline"
            onClick={() => {
              if (withTheWallet) void openKeys();
              else reload();
            }}
            data-action={withTheWallet ? 'open-with-your-wallet' : 'read-again'}
          >
            {withTheWallet ? t('records.notOpened.open') : t('records.readAgain')}
          </Button>
        </div>
      </div>
    );
  }
  if (company.of === OPENED.noKeysHere) {
    return (
      <Alert className="max-w-xl" data-records={company.of}>
        <AlertTitle>{t('records.noKeysHere.title')}</AlertTitle>
        <AlertDescription>{t('act.refused.noKeysHere')}</AlertDescription>
      </Alert>
    );
  }
  const open = async (): Promise<void> => {
    setBusy(true);
    setRefused(null);
    setRefused(await openKeys());
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-3" data-records={company.of}>
      <EmptyState
        icon={SquareLock02Icon}
        title={t('records.locked.title')}
        action={
          <Button
            disabled={busy}
            onClick={() => {
              void open();
            }}
            data-action="open-with-your-account"
          >
            {t('records.locked.open')}
          </Button>
        }
      >
        {t('records.locked.body')}
      </EmptyState>
      {refused === null ? null : <ActRefused why={refused} />}
    </div>
  );
}

/** One person or vendor who accepted and is waiting for the fingerprint check: what the one admit control is asked for. */
interface WaitingOne {
  readonly id: string;
  readonly name: string;
  readonly kind: PersonKind;
  readonly admitBy: AdmitBy;
}

/** Everyone waiting for the check, employees first and then vendors: unreadable if either read failed or left someone out,
 * so a list or a count is never taken for everyone when it is not. */
export function waitingRead(records: CompanyRecords): Read<readonly WaitingOne[]> {
  const { people, vendors } = records;
  if (people.of === READ.unreadable || vendors === undefined || vendors.of === READ.unreadable)
    return { of: READ.unreadable };
  const waiting = <T extends { standing: PersonStanding }>(rows: readonly T[]): T[] =>
    rows.filter((r) => r.standing === STANDING.waitingForCheck);
  return {
    of: READ.read,
    value: [
      ...waiting(people.value).map((p) => ({ id: p.id, name: p.name, kind: PERSON_KIND.employee, admitBy: p.admitBy })),
      ...waiting(vendors.value.vendors).map((v) => ({
        id: v.id,
        name: v.name,
        kind: PERSON_KIND.vendor,
        admitBy: v.admitBy
      }))
    ]
  };
}

/** The words for who an invitation is for, used by the sent links and by the people waiting for the check: one set, so the two lists say the same. */
export function useInvitedKindSays(): Record<InvitationRow['kind'], string> {
  const t = useText();
  return {
    [INVITED.signer]: t('invitations.kind.signer'),
    [INVITED.employee]: t('invitations.kind.employee'),
    [INVITED.vendor]: t('invitations.kind.vendor')
  };
}

/** A person or vendor waiting for the check: their name, and under it whether they are to be paid as an employee or as a vendor. */
export function WaitingName({ one }: { one: WaitingOne }) {
  const says = useInvitedKindSays();
  return (
    <span className="flex flex-col">
      <span className="font-medium">{one.name}</span>
      <span className="text-xs text-muted-foreground" data-kind={one.kind}>
        {says[one.kind]}
      </span>
    </span>
  );
}

/** THE FINGERPRINT CHECK, FROM A LIST: opens the one admit control (`AdmitPerson`) in the right-hand panel, where its answer survives the records being read again. Named for what the person is asked to do: check a fingerprint, or admit on a wallet's signed claim. */
export function CheckFingerprint({ one, size = 'default' }: { one: WaitingOne; size?: 'default' | 'sm' }) {
  const t = useText();
  const panel = usePanel();
  const open = (): void =>
    panel.open({ title: t('people.admit.title'), description: one.name, body: <AdmitPerson person={one} /> });
  return (
    <Button size={size} onClick={open} data-action="check-fingerprint">
      {one.admitBy === ADMIT_BY.fingerprint ? t('people.checkFingerprint') : t('people.admit.button')}
    </Button>
  );
}

/** An action not built yet: the kit's button, where the action will be, disabled, with nothing beside it and nothing on
 * hover. */
export function UnbuiltAction({
  children,
  variant = 'default',
  size = 'default',
  ...marks
}: {
  children: ReactNode;
  variant?: 'default' | 'outline';
  size?: 'default' | 'sm';
  'data-action': string;
}) {
  return (
    <Button variant={variant} size={size} disabled data-soon {...marks}>
      {children}
    </Button>
  );
}

/** How a payment is made, in words: privately, publicly, not set up yet, or not known. A public payment's amount, and one not known, carries the Public pill where it is shown. */
export function PaidWords({ paid }: { paid: Paid }) {
  const t = useText();
  const says: Record<Paid, string> = {
    [PAID.privately]: t('records.paid.privately'),
    [PAID.publicly]: t('records.paid.publicly'),
    [PAID.notSetUp]: t('records.paid.notSetUp'),
    [PAID.notKnown]: t('records.paid.notKnown')
  };
  return <span data-paid={paid}>{says[paid]}</span>;
}

/** Where a person stands, in the page's words: the badge the People page's list and a person's panel both show. */
export function StandingBadge({ standing }: { standing: PersonStanding }) {
  const t = useText();
  const says: Record<PersonStanding, string> = {
    [STANDING.invited]: t('people.standing.invited'),
    [STANDING.waitingForCheck]: t('people.standing.waitingForCheck'),
    [STANDING.active]: t('people.standing.active'),
    [STANDING.leaver]: t('people.standing.left')
  };
  return (
    <Badge variant="outline" data-standing={standing}>
      {says[standing]}
    </Badge>
  );
}

/** An amount somebody is paid: with the Public pill when their address says the payment is public, and with none when no
 * address decides that yet. */
export function PayAmount({ amount, paid }: { amount: TokenAmount; paid: Paid }) {
  if (visibilityKnown(paid)) return <Amount value={amount} kind={AMOUNT_KIND.toBePaid} />;
  return (
    <span className="inline-flex items-center gap-1" data-pay-unset>
      <AmountFigureOnly value={amount} />
      <span dir="ltr">{amount.symbol}</span>
    </span>
  );
}

/** A person's pay, or that their token is not one this app knows. */
export function PayOf({ person }: { person: PersonRow }) {
  const t = useText();
  return person.pay === null ? (
    <>{t('records.unrecognisedOne')}</>
  ) : (
    <PayAmount amount={person.pay} paid={person.paid} />
  );
}

/** How a vendor is paid: one-off payments, or a monthly amount in a token, or a monthly amount in a token this app does not know, which is not shown. A vendor paid one-off has no token (`asset` is set for monthly terms only). */
export function TermsOf({ vendor }: { vendor: VendorRow }) {
  const t = useText();
  if (vendor.asset === null) return <span data-terms-of>{t('invite.terms.oneOff')}</span>;
  return (
    <span data-terms-of>
      {t('vendors.terms.monthly')}{' '}
      {vendor.monthly === null ? (
        t('records.unrecognisedOne')
      ) : (
        <PayAmount amount={vendor.monthly} paid={vendor.paid} />
      )}
    </span>
  );
}

/** The marks the notice of what the belief check left out is found by on each page, which tests read and a person never sees. */
export const BELIEF = { people: 'data-people-belief', vendors: 'data-vendors-belief' } as const;

/** What this device's belief check left out of a page's people or vendors, said once above the list, in the words the page
 * gives. Nothing when nothing was left out. */
export function BeliefLeftOut({
  mark,
  title,
  notBelieved,
  refused = [],
  notPayable
}: {
  mark: (typeof BELIEF)[keyof typeof BELIEF];
  title: string;
  notBelieved: { readonly count: number; readonly words: string } | null;
  refused?: readonly { readonly id: string; readonly words: string }[];
  notPayable: readonly { readonly id: string; readonly words: string }[];
}) {
  if (notBelieved === null && refused.length === 0 && notPayable.length === 0) return null;
  const marks: Record<string, true> = { [mark]: true };
  return (
    <Alert {...marks}>
      <AlertTitle>{title}</AlertTitle>
      {notBelieved === null ? null : (
        <AlertDescription data-not-believed={notBelieved.count}>{notBelieved.words}</AlertDescription>
      )}
      {refused.map((r) => (
        <AlertDescription key={r.id} data-refused={r.id}>
          {r.words}
        </AlertDescription>
      ))}
      {notPayable.map((n) => (
        <AlertDescription key={n.id} data-not-payable={n.id}>
          {n.words}
        </AlertDescription>
      ))}
    </Alert>
  );
}

/** What each kind of proposal does, by the kind its opened record names, in plain words; one not read says so. */
const KIND_SAYS: Readonly<Record<ProposalRow['kind'], (t: ReturnType<typeof useText>) => string>> = {
  transfer: (t) => t('proposals.kind.transfer'),
  payroll: (t) => t('proposals.kind.payroll'),
  'add-signer': (t) => t('proposals.kind.addSigner'),
  'remove-signer': (t) => t('proposals.kind.removeSigner'),
  'set-threshold': (t) => t('proposals.kind.setThreshold'),
  'set-vault-threshold': (t) => t('proposals.kind.setVaultThreshold'),
  'set-spending-policy': (t) => t('proposals.kind.spendingPolicy'),
  'set-policy-bar': (t) => t('proposals.kind.policyBar'),
  'adopt-vault': (t) => t('proposals.kind.adoptVault'),
  'vault-secret': (t) => t('proposals.kind.vaultSecret'),
  'pay-key': (t) => t('proposals.kind.payKey'),
  'retire-vault': (t) => t('proposals.kind.retireVault'),
  unreadable: (t) => t('proposals.kind.unreadable')
};

/** What a proposal does, in plain words; a kind this does not know is said as a change to the company, never as nothing. */
export function ProposalWhat({ row }: { row: ProposalRow }) {
  const t = useText();
  const month = useMonth();
  if (row.pays !== null) {
    const { period, symbol, paid } = row.pays;
    if (symbol === null) {
      const at = { month: month(period) };
      return (
        <>
          {paid === PAID.privately
            ? t('proposals.kind.payRunPrivatelyUnknownToken', at)
            : paid === PAID.publicly
              ? t('proposals.kind.payRunPubliclyUnknownToken', at)
              : t('proposals.kind.payRunUnknownToken', at)}
        </>
      );
    }
    const said = { month: month(period), token: symbol };
    return (
      <>
        {paid === PAID.privately
          ? t('proposals.kind.payRunPrivately', said)
          : paid === PAID.publicly
            ? t('proposals.kind.payRunPublicly', said)
            : t('proposals.kind.payRun', said)}
      </>
    );
  }
  const says = KIND_SAYS[row.kind] as ((x: typeof t) => string) | undefined;
  return <>{says === undefined ? t('proposals.kind.other') : says(t)}</>;
}

/** How many have approved a proposal, and of how many, as the chain counts them; nothing for a proposal not read. */
export function Approvals({ row }: { row: ProposalRow }) {
  const t = useText();
  if (row.status === 'unreadable') return <span data-approvals>{t('proposals.approvals.notRead')}</span>;
  return (
    <span data-approvals>
      {row.needed === null
        ? t('proposals.approvals', { count: row.approvals })
        : t('proposals.approvalsOf', { have: row.approvals, count: row.needed })}
    </span>
  );
}

/** Where a proposal stands, in words. */
export function ProposalStatus({ row }: { row: ProposalRow }) {
  const t = useText();
  /* The words for the statuses the chain gives; anything else is said as not read. */
  const says: Partial<Record<ProposalRow['status'], string>> = {
    open: t('proposals.status.open'),
    approved: t('proposals.status.approved'),
    executed: t('proposals.status.executed'),
    cancelled: t('proposals.status.cancelled'),
    expired: t('proposals.status.expired'),
    closed: t('proposals.status.closed'),
    unreadable: t('proposals.status.unreadable')
  };
  return (
    <Badge variant={row.status === 'open' ? 'default' : 'outline'} data-status={row.status}>
      {says[row.status] ?? t('proposals.status.unreadable')}
    </Badge>
  );
}

/** Says that some proposals were left out of the list's details for want of a key this device believes; nothing when none were. */
export function ProposalsNotRead({ rows }: { rows: readonly ProposalRow[] }) {
  const t = useText();
  const count = proposalsNotRead(rows);
  if (count === 0) return null;
  return (
    <p className="text-sm text-muted-foreground" data-proposals-not-read={count}>
      {t('proposals.someNotRead', { count })}
    </p>
  );
}

/** A run's standing in words: paid, partly paid or not paid as the chain shows it, not read where the chain was not read, and a draft while the company's record of it names no proposal for any leg. Nothing the service says of the run is read. */
export function RunStatus({ run }: { run: RunRow }) {
  const t = useText();
  const paid = run.paidOnChain;
  const draft = run.legs.every((l) => l.proposal === null);
  return (
    <span
      data-status={
        paid === PAID_STATE.all
          ? 'paid'
          : paid === PAID_STATE.some
            ? 'partly-paid'
            : draft
              ? 'draft'
              : paid === PAID_STATE.none
                ? 'not-paid'
                : 'not-read'
      }
      data-paid-on-chain={paid ?? ''}
    >
      {paid === PAID_STATE.all
        ? t('payroll.status.paid')
        : paid === PAID_STATE.some
          ? t('payroll.status.partlyPaid')
          : draft
            ? t('payroll.status.draft')
            : paid === PAID_STATE.none
              ? t('payroll.status.notPaid')
              : t('payroll.status.paidUnread')}
    </span>
  );
}

/** Whether a run's amounts read as paid: only once the chain shows every payment of it paid, whatever the service says of the run. */
export const paymentKindOf = (run: RunRow): AmountKind =>
  run.paidOnChain === PAID_STATE.all ? AMOUNT_KIND.paid : AMOUNT_KIND.toBePaid;

/** A run's money, one token to a line and each split by how it is paid, never added into one figure. */
export function RunMoney({ run }: { run: RunRow }) {
  const t = useText();
  return (
    <div className="flex flex-col gap-1" data-run-money>
      {run.currencies.map((c) => (
        <div key={c.code} className="flex flex-col gap-0.5" data-currency={c.code}>
          {c.privately === null ? null : (
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">{t('payroll.runTotal.privately')}</span>
              <Amount value={c.privately} kind={paymentKindOf(run)} />
            </span>
          )}
          {c.publicly === null ? null : (
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">{t('payroll.runTotal.publicly')}</span>
              <Amount value={c.publicly} kind={paymentKindOf(run)} />
            </span>
          )}
        </div>
      ))}
      {run.unrecognised === 0 ? null : (
        <span className="text-xs text-muted-foreground" data-unrecognised={run.unrecognised}>
          {t('records.unrecognised', { count: run.unrecognised })}
        </span>
      )}
    </div>
  );
}

/** The sentence for a private side with no amount to show: nothing held yet, a record not believed, or why it could not be
 * read and the step that clears it, which differs on a tile (`tile`) and on the vault's page. */
export function PrivateMoneyUnshown({
  money,
  tile = false
}: {
  money: Exclude<VaultPrivateMoneyHeld, { of: typeof PRIVATE_MONEY.held }>;
  tile?: boolean;
}) {
  const t = useText();
  if (money.of === PRIVATE_MONEY.nothingYet)
    return <span data-private-money={money.of}>{t('vault.privateMoney.nothingYet')}</span>;
  if (money.of === PRIVATE_MONEY.notBelieved) {
    return (
      <span data-private-money={money.of}>
        {tile ? t('vaults.privateMoney.notBelieved') : t('vault.privateMoney.notBelieved')}
      </span>
    );
  }
  const why = {
    [COULD_NOT_READ.noKeys]: t('vault.privateMoney.why.noKeys'),
    [COULD_NOT_READ.walletRefused]: t('vault.privateMoney.why.walletRefused'),
    [COULD_NOT_READ.chain]: t('vault.privateMoney.why.chain'),
    [COULD_NOT_READ.layout]: t('vault.privateMoney.why.layout'),
    [COULD_NOT_READ.record]: t('vault.privateMoney.why.record'),
    [COULD_NOT_READ.other]: t('vault.privateMoney.why.other')
  }[money.why];
  const next =
    money.why === COULD_NOT_READ.noKeys
      ? t('vault.privateMoney.next.noKeys')
      : money.why === COULD_NOT_READ.record
        ? t('vault.privateMoney.next.record')
        : t('vault.privateMoney.next.again');
  return (
    <span data-unreadable="private" data-why={money.why}>
      {tile ? t('vaults.privateMoney.cannotRead', { why }) : t('vault.privateMoney.cannotRead', { why, next })}
    </span>
  );
}

/** A vault's money on its tile: each token on a line of its own with its pill, never added together, and what each side
 * that has no amount says instead. */
function VaultMoneyLines({ money }: { money: VaultMoney }) {
  const t = useText();
  const priv = money.private;
  const pub = money.public;
  const holdsNone =
    priv !== MONEY.reading &&
    priv.of === PRIVATE_MONEY.held &&
    typeof pub !== 'string' &&
    priv.amounts.length === 0 &&
    priv.unrecognised === 0 &&
    pub.amounts.length === 0 &&
    pub.unrecognised === 0;
  return (
    <span className="flex flex-col gap-1" data-money-lines>
      {priv === MONEY.reading ? <AmountLoading /> : null}
      {priv === MONEY.reading || priv.of === PRIVATE_MONEY.held ? null : (
        <span className="text-muted-foreground">
          <PrivateMoneyUnshown money={priv} tile />
        </span>
      )}
      {priv === MONEY.reading || priv.of !== PRIVATE_MONEY.held
        ? null
        : priv.amounts.map((a) => (
            <span
              key={a.symbol}
              className="flex flex-wrap items-center gap-1.5"
              data-held={a.symbol}
              data-visibility="private"
            >
              <Amount value={a} kind={AMOUNT_KIND.held} />
              <PrivatePill />
            </span>
          ))}
      {priv === MONEY.reading || priv.of !== PRIVATE_MONEY.held || priv.unrecognised === 0 ? null : (
        <span data-unrecognised={priv.unrecognised} data-side="private">
          {t('vault.privateMoney.unrecognised', { count: priv.unrecognised })}
        </span>
      )}
      {pub === MONEY.reading ? <AmountLoading /> : null}
      {pub === MONEY.unreadable ? (
        <span className="text-muted-foreground" data-unreadable="public">
          {t('vaults.publicMoney.unreadable')}
        </span>
      ) : null}
      {typeof pub === 'string' ? null : (
        <>
          {pub.amounts.map((a) => (
            <span key={a.symbol} data-held={a.symbol} data-visibility="public">
              <Amount value={a} kind={AMOUNT_KIND.held} />
            </span>
          ))}
          {pub.unrecognised === 0 ? null : (
            <span data-unrecognised={pub.unrecognised} data-side="public">
              {t('vault.publicMoney.unrecognised', { count: pub.unrecognised })}
            </span>
          )}
        </>
      )}
      {holdsNone ? (
        <span className="text-muted-foreground" data-holds-none>
          {t('vaults.money.none')}
        </span>
      ) : null}
    </span>
  );
}

/** The company's vaults as tiles: every adopted vault's name record is named to the view before the tiles read them, so
 * one held read proves every name drawn. */
export function VaultTiles({ company, rows }: { company: string; rows: readonly VaultRow[] }) {
  return (
    <StatTiles>
      {rows.map((v, i) => (
        <VaultTile key={v.vault} company={company} vault={v} index={i} />
      ))}
    </StatTiles>
  );
}

/** A vault's tile, linking to its page: its name, where it stands or what it waits on, when it was created, and each token
 * it holds. */
function VaultTile({ company, vault, index }: { company: string; vault: VaultRow; index: number }) {
  const t = useText();
  const day = useDay();
  const says = useStandingSays();
  const money = useVaultMoney(company, vault.vault);
  const onChain = useRetiredVaultOnChain(vault.vault, vault.retired === true);
  /* A retired vault is listed only while it holds money, which only adopting it again can pay out. */
  if (vault.retired === true && !holdsMoney(money) && !retiredVaultShown(onChain)) return null;
  return (
    <StatTile
      link={<PageLink to={PAGE.vault} params={{ vault: vault.vault }} data-vault={vault.vault} />}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span>
            <VaultName company={company} vault={vault} number={index + 1} />
          </span>
          <PendingPill vault={vault} />
        </span>
      }
      tagline={isPending(vault) ? undefined : <span data-standing={vault.standing}>{says(vault)}</span>}
      subtext={vault.recordedAt === null ? undefined : t('vaults.tile.recorded', { date: day(vault.recordedAt) })}
    >
      <span className="pt-2">
        <VaultMoneyLines money={money} />
        {vault.retired === true ? <RetiredMayHold read={onChain} /> : null}
      </span>
    </StatTile>
  );
}
