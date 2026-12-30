import {
  Activity01Icon,
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  CheckListIcon,
  Invoice01Icon,
  SafeIcon,
  UserAdd01Icon
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { type ReactNode, useId, useState } from 'react';
import { Badge, Button, ComingSoon, EmptyState, PageHeader, Progress, Section, SectionRow, useText } from 'vaults-ui';
import { DataTable, type DataTableColumn, type DataTableFilter } from 'vaults-ui/data-table';

import { Approve } from '../actions/approve.js';
import { InvitePeople } from '../actions/invite.js';
import { RaiseRun } from '../actions/raise-run.js';
import { serviceInUse, serviceNamed } from '../adapters/company-prover.js';
import { type CompanyRecords, READ, type Read } from '../adapters/company-records.js';
import { type ProposalRow } from '../adapters/company-rows.js';
import { browserKeep, keepFold, readFolds } from '../adapters/kept-folds.js';
import { HOME, PAGE } from '../pages.js';
import { runsNotRead } from '../records/counts.js';
import {
  Approvals,
  CheckFingerprint,
  Day,
  ProposalStatus,
  ProposalWhat,
  ReadOf,
  RunMoney,
  useMonth,
  VaultTiles,
  WaitingName,
  waitingRead,
  WithRecords
} from '../records/parts.js';
import { useChosenBySaid, useProverSaid } from '../records/proving.js';
import { RunsNotRead, RunStatus } from '../records/run-standing.js';
import { go, PageLink } from '../router.js';
import { useSession } from '../session.js';
import { startSetupAt } from '../setup/asked.js';
import {
  blockedBy,
  skippedFor,
  someoneInvited,
  STANDING,
  standingOf,
  stepsLeft,
  useCreationFact
} from '../setup/standing.js';
import type { StepId } from '../setup/step-ids.js';
import { EVERY_STEP, type SetupFacts } from '../setup/steps.js';
import { useCompanyName } from '../shell/company-facts.js';
import { CreateMenu } from '../shell/create-menu.js';
import { usePanel } from '../shell/right-panel.js';

/** How many rows of a list Home shows before "View all". */
const SHOWN = 3;

/** The ids of the recently passed table's columns and filters, and the two statuses it keeps, compared by the code and never shown; the words shown come from the language file. */
const PASSED = {
  what: 'what',
  approvals: 'approvals',
  status: 'status',
  raised: 'raised',
  all: 'all',
  approved: 'approved',
  executed: 'executed'
} as const;

/** Home: what waits on this person on top, money in the middle, the rest below. Each part is read on its own, so one that could
 * not be read says so and hides nothing else. */
export function Home() {
  const t = useText();
  const nameOf = useCompanyName();
  const { companies } = useSession();
  return (
    <div className="flex flex-col gap-6" data-screen="home">
      <WithRecords>
        {(records) => (
          <>
            <PageHeader
              title={
                <span data-company-name>{nameOf(companies.find((c) => c.id === records.id) ?? {}, records.name)}</span>
              }
            />
            <ProvedBy />
            <SetupCard
              key={records.id}
              company={records.id}
              vaults={records.vaults}
              invited={someoneInvited(records)}
            />
            <div className="flex flex-col gap-3" data-part="pending-approval">
              <h2 className="text-sm font-medium text-muted-foreground">{t('home.pendingApproval')}</h2>
              <div className="grid gap-4 lg:grid-cols-2">
                <ProposalsWaiting records={records} />
                <PeopleWaiting records={records} />
              </div>
            </div>
            <Vaults records={records} />
            <div className="grid items-start gap-4 xl:grid-cols-3">
              <LatestRun records={records} />
              <div className="min-w-0 xl:col-span-2">
                <RecentlyPassed records={records} />
              </div>
            </div>
            <Section
              title={
                <span className="flex items-center gap-2">
                  {t('home.recentActivity')}
                  <ComingSoon explanation={t('home.recentActivity.soon')} />
                </span>
              }
              empty={<EmptyState icon={Activity01Icon}>{t('home.recentActivity.none')}</EmptyState>}
              data-part="recent-activity"
            />
          </>
        )}
      </WithRecords>
    </div>
  );
}

/** Said to every signer while a proving service is in force: what it is and who chose it. It cannot be dismissed. */
function ProvedBy() {
  const t = useText();
  const said = useProverSaid();
  const chosenBy = useChosenBySaid();
  const service = serviceInUse(said);
  const seat = said?.inForce?.seat;
  if (said === undefined || service === null || seat === undefined) return null;
  const { name, at } = serviceNamed(service);
  return (
    <p className="text-sm" data-part="proved-by">
      {service.prover === 'own'
        ? t('home.prover.own', { at: at ?? name })
        : t('home.prover.hosted', { name, at: at ?? name })}{' '}
      {chosenBy(seat, said.you)}{' '}
      <PageLink to={PAGE.settingsService} className="underline underline-offset-4" data-action="see-prover">
        {t('home.prover.settings')}
      </PageLink>
    </p>
  );
}

/** One part of Home, drawn from what was read; one not read keeps its title and actions and says so, never as a part with
 * nothing in it. */
function Part<T>({
  read,
  title,
  actions,
  children,
  ...marks
}: {
  read: Read<T>;
  title: ReactNode;
  actions?: ReactNode;
  children: (value: T) => ReactNode;
  'data-part': string;
}) {
  if (read.of === READ.unreadable)
    return (
      <Section title={title} actions={actions} list={false} {...marks}>
        <ReadOf read={read}>{() => null}</ReadOf>
      </Section>
    );
  return <>{children(read.value)}</>;
}

/** How far setup has come, and each step not done yet, a skipped one marked. It folds, kept for the company in this browser, and
 * is not drawn until the company's creation was read, so a finished company is never shown as unfinished for a moment. */
function SetupCard({
  company,
  vaults,
  invited
}: {
  company: string;
  vaults: CompanyRecords['vaults'];
  invited: boolean;
}) {
  const t = useText();
  const [folded, fold] = useState(() => readFolds(browserKeep()).has(company));
  const { creation } = useCreationFact(company);
  /* Vaults that could not be read are read as none created, so the step is never shown done on a guess. */
  if (creation === null) return null;
  const facts = { company, vaults: vaults.of === READ.read ? vaults.value : [], creation, invited };
  const left = stepsLeft(facts);
  if (left.length === 0) return null;
  const skipped = skippedFor(company);
  const standings = EVERY_STEP.map((s) => standingOf(s, facts, skipped));
  const done = standings.filter((s) => s === STANDING.done).length;
  const progress = t('setup.progress', { done, count: EVERY_STEP.length });
  const toggle = (): void => {
    keepFold(browserKeep(), company, !folded);
    fold(!folded);
  };
  const header = {
    title: t('home.setup.title'),
    description: (
      <div className="flex max-w-md flex-col gap-2 pt-1">
        <Progress
          steps={EVERY_STEP.map((s, i) => ({ id: s.id, done: standings[i] === STANDING.done }))}
          getValueLabel={() => progress}
          data-setup-progress
        />
        <span data-steps-left={left.length} data-steps-done={done}>
          {progress}
        </span>
      </div>
    ),
    actions: (
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={toggle}
        aria-expanded={!folded}
        aria-label={folded ? t('home.setup.unfold') : t('home.setup.fold')}
        data-action="fold-setup"
      >
        <HugeiconsIcon icon={folded ? ArrowDown01Icon : ArrowUp01Icon} strokeWidth={2} />
      </Button>
    )
  };
  if (folded)
    return (
      <Section {...header} list={false} data-part="setup-card" data-folded>
        {null}
      </Section>
    );
  return (
    <Section {...header} empty={null} data-part="setup-card">
      {left.map((s) => (
        <SetupRow key={s.id} step={s} facts={facts} skipped={skipped} />
      ))}
    </Section>
  );
}

/**
 * One step still to do. A step that an unfinished step blocks has its Open shut, with the reason beside it tied to
 * it and a button that leads to the step that blocks it, as the wizard does.
 */
function SetupRow({
  step,
  facts,
  skipped
}: {
  step: (typeof EVERY_STEP)[number];
  facts: SetupFacts;
  skipped: ReadonlySet<StepId>;
}) {
  const t = useText();
  const whyId = useId();
  const blocker = blockedBy(EVERY_STEP.indexOf(step), facts);
  const blockedStep = blocker === null ? null : EVERY_STEP.find((s) => s.id === blocker)!;
  const open = (id: StepId): void => {
    startSetupAt(id);
    go(HOME.setup);
  };
  return (
    <SectionRow
      data-step={step.id}
      data-standing={standingOf(step, facts, skipped)}
      actions={
        blockedStep === null ? (
          <Button variant="outline" size="sm" onClick={() => open(step.id)} data-action="open-step">
            {t('home.setup.open')}
          </Button>
        ) : (
          <>
            <Button variant="outline" size="sm" disabled aria-describedby={whyId} data-action="open-step">
              {t('home.setup.open')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => open(blockedStep.id)} data-lead-to={blockedStep.id}>
              {t('setup.blocked.go', { step: blockedStep.name(t) })}
            </Button>
          </>
        )
      }
    >
      <HugeiconsIcon icon={step.icon} strokeWidth={2} className="size-4 text-muted-foreground" />
      <span>{step.name(t)}</span>
      {standingOf(step, facts, skipped) === STANDING.skipped ? (
        <Badge variant="outline" data-skipped>
          {t('setup.skipped')}
        </Badge>
      ) : null}
      {blockedStep === null ? null : (
        <span id={whyId} className="basis-full text-xs text-muted-foreground" data-why-disabled>
          {t('setup.blocked', { step: blockedStep.name(t) })}
        </span>
      )}
    </SectionRow>
  );
}

/** Proposals waiting for approval, each with the one Approve, and the Create menu. Nothing here declines a proposal. */
function ProposalsWaiting({ records }: { records: CompanyRecords }) {
  const t = useText();
  return (
    <Part read={records.proposals} title={t('page.proposals.name')} data-part="proposals-waiting">
      {(rows) => {
        const waiting = rows.filter((r) => r.status === 'open');
        return (
          <Section
            title={t('page.proposals.name')}
            count={waiting.length}
            actions={
              <>
                <CreateMenu />
                <Button variant="outline" asChild>
                  <PageLink to={PAGE.proposals} data-action="view-all-proposals">
                    {t('home.viewAll')}
                  </PageLink>
                </Button>
              </>
            }
            empty={<EmptyState icon={CheckListIcon}>{t('home.proposalsWaiting.none')}</EmptyState>}
            data-part="proposals-waiting"
          >
            {waiting.slice(0, SHOWN).map((r) => (
              <SectionRow key={r.id} data-proposal={r.id} actions={<Approve row={r} size="sm" />}>
                <span className="font-medium">
                  <ProposalWhat row={r} />
                </span>
                <span className="text-muted-foreground">
                  <Approvals row={r} />
                </span>
              </SectionRow>
            ))}
          </Section>
        );
      }}
    </Part>
  );
}

/** People and vendors waiting for the check, each with the one admit control and the kind they are; the one invite panel, and a way to every one waiting, since only the first few are drawn. */
function PeopleWaiting({ records }: { records: CompanyRecords }) {
  const t = useText();
  const actions = (
    <>
      <InvitePeople />
      <Button variant="outline" asChild>
        <PageLink to={PAGE.invitations} data-action="view-all-waiting">
          {t('home.viewAll')}
        </PageLink>
      </Button>
    </>
  );
  return (
    <Part read={waitingRead(records)} title={t('page.people.name')} actions={actions} data-part="people-waiting">
      {(waiting) => (
        <Section
          title={t('page.people.name')}
          count={waiting.length}
          actions={actions}
          empty={<EmptyState icon={UserAdd01Icon}>{t('home.peopleWaiting.none')}</EmptyState>}
          data-part="people-waiting"
        >
          {waiting.slice(0, SHOWN).map((w) => (
            <SectionRow key={w.id} data-person={w.id} actions={<CheckFingerprint one={w} size="sm" />}>
              <WaitingName one={w} />
            </SectionRow>
          ))}
        </Section>
      )}
    </Part>
  );
}

function Vaults({ records }: { records: CompanyRecords }) {
  const t = useText();
  /* Creating a vault is done on the Vaults page, from the one component the setup wizard's step shows too. */
  const create = (
    <Button variant="outline" asChild>
      <PageLink to={PAGE.vaults} data-action="create-vault">
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} data-icon="inline-start" />
        {t('vaults.create')}
      </PageLink>
    </Button>
  );
  return (
    <Part read={records.vaults} title={t('page.vaults.name')} data-part="vaults">
      {(rows) => (
        <Section
          title={t('page.vaults.name')}
          count={rows.length}
          actions={rows.length === 0 ? undefined : create}
          list={false}
          box={false}
          data-part="vaults"
        >
          {rows.length === 0 ? (
            <EmptyState icon={SafeIcon} action={create}>
              {t('vaults.none')}
            </EmptyState>
          ) : (
            <VaultTiles company={records.id} rows={rows} />
          )}
        </Section>
      )}
    </Part>
  );
}

/** The latest payroll run: the newest month. Whether it has been paid is not said here: the record does not say it. */
function LatestRun({ records }: { records: CompanyRecords }) {
  const t = useText();
  const month = useMonth();
  const panel = usePanel();
  const newRun = (
    <Button data-action="new-run" onClick={() => panel.open({ title: t('raiseRun.title'), body: <RaiseRun /> })}>
      {t('payroll.newRun')}
    </Button>
  );
  return (
    <Part read={records.runs} title={t('home.nextRun')} data-part="next-run">
      {(runs) => {
        const latest = runs.find((r) => !r.unread);
        return (
          <Section
            title={t('home.nextRun')}
            description={runsNotRead(runs) > 0 ? <RunsNotRead runs={runs} /> : undefined}
            actions={
              runs.length === 0 ? undefined : (
                <Button variant="outline" asChild>
                  <PageLink to={PAGE.payroll} data-action="view-all-runs">
                    {t('home.viewAll')}
                  </PageLink>
                </Button>
              )
            }
            empty={
              runs.length > 0 ? null : (
                <EmptyState icon={Invoice01Icon} action={newRun}>
                  {t('home.nextRun.none')}
                </EmptyState>
              )
            }
            data-part="next-run"
          >
            {latest === undefined ? null : (
              <SectionRow key={latest.id} data-run={latest.id}>
                <div className="flex flex-col gap-1">
                  <PageLink
                    to={PAGE.run}
                    params={{ run: latest.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {month(latest.period)}
                  </PageLink>
                  <span className="text-muted-foreground">{t('payroll.people', { count: latest.payees.length })}</span>
                  <RunStatus run={latest} />
                  <RunMoney run={latest} />
                </div>
              </SectionRow>
            )}
          </Section>
        );
      }}
    </Part>
  );
}

/** The proposals passed, newest raised first, in the kit's table: all of them, or those approved, or those carried out. */
function RecentlyPassed({ records }: { records: CompanyRecords }) {
  const t = useText();
  const columns: DataTableColumn<ProposalRow>[] = [
    { id: PASSED.what, header: t('home.recentlyPassed.what'), cell: (r) => <ProposalWhat row={r} /> },
    { id: PASSED.approvals, header: t('home.recentlyPassed.approvals'), cell: (r) => <Approvals row={r} /> },
    { id: PASSED.status, header: t('home.recentlyPassed.status'), cell: (r) => <ProposalStatus row={r} /> },
    { id: PASSED.raised, header: t('home.recentlyPassed.raised'), cell: (r) => <Day at={r.raisedAt} /> }
  ];
  const filters: DataTableFilter<ProposalRow>[] = [
    { id: PASSED.all, label: t('home.recentlyPassed.all'), keeps: () => true },
    { id: PASSED.approved, label: t('proposals.status.approved'), keeps: (r) => r.status === PASSED.approved },
    { id: PASSED.executed, label: t('proposals.status.executed'), keeps: (r) => r.status === PASSED.executed }
  ];
  return (
    <Part read={records.proposals} title={t('home.recentlyPassed')} data-part="recently-passed">
      {(rows) => {
        const passed = rows
          .filter((r) => r.status === 'approved' || r.status === 'executed')
          .sort((a, b) => b.raisedAt.localeCompare(a.raisedAt));
        return (
          <Section title={t('home.recentlyPassed')} list={false} data-part="recently-passed">
            <DataTable
              label={t('home.recentlyPassed')}
              rows={passed}
              rowId={(r) => r.id}
              columns={columns}
              filters={filters}
              rowActions={() => (
                <Button variant="ghost" size="sm" asChild>
                  <PageLink to={PAGE.proposals} data-action="view-proposal">
                    {t('home.recentlyPassed.view')}
                  </PageLink>
                </Button>
              )}
              pageSize={5}
              empty={<EmptyState icon={CheckListIcon}>{t('home.recentlyPassed.none')}</EmptyState>}
            />
          </Section>
        );
      }}
    </Part>
  );
}
