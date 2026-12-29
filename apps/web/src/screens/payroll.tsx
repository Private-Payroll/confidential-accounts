import { Invoice01Icon } from '@hugeicons/core-free-icons';
import type { ReactNode } from 'react';
import { Button, EmptyState, PageHeader, useText } from 'vaults-ui';
import { DataTable, type DataTableColumn } from 'vaults-ui/data-table';

import { RaiseRun } from '../actions/raise-run.js';
import type { RunRow } from '../adapters/company-rows.js';
import { PAGE } from '../pages.js';
import { ReadOf, RunMoney, useMonth, WithRecords } from '../records/parts.js';
import { RunsNotRead, RunStatus } from '../records/run-standing.js';
import { PageLink } from '../router.js';
import { usePanel } from '../shell/right-panel.js';

/** The ids of the runs table's columns, compared by the code and never shown. */
const COLUMN = { month: 'month', people: 'people', total: 'total', status: 'status' } as const;

/** Every payroll run, newest month first after those not read here, and New run in the panel. A run's own page is shown in place of
 * the list. */
export function Payroll({ children }: { children?: ReactNode }) {
  const t = useText();
  const month = useMonth();
  const panel = usePanel();
  if (children !== undefined) return <>{children}</>;
  const columns: DataTableColumn<RunRow>[] = [
    {
      id: COLUMN.month,
      header: t('payroll.column.month'),
      cell: (r) =>
        r.id === '' ? (
          t('payroll.monthNotRead')
        ) : (
          <PageLink to={PAGE.run} params={{ run: r.id }} className="font-medium underline-offset-4 hover:underline">
            {r.period === '' ? t('payroll.monthNotRead') : month(r.period)}
          </PageLink>
        )
    },
    {
      id: COLUMN.people,
      header: t('payroll.column.people'),
      cell: (r) => (r.unread ? null : t('payroll.people', { count: r.payees.length }))
    },
    { id: COLUMN.total, header: t('payroll.column.total'), cell: (r) => <RunMoney run={r} /> },
    { id: COLUMN.status, header: t('payroll.column.status'), cell: (r) => <RunStatus run={r} /> }
  ];
  return (
    <div className="flex flex-col gap-6" data-screen="payroll">
      <PageHeader
        title={t('page.payroll.name')}
        actions={
          <Button data-action="new-run" onClick={() => panel.open({ title: t('raiseRun.title'), body: <RaiseRun /> })}>
            {t('payroll.newRun')}
          </Button>
        }
      />
      <WithRecords>
        {(records) => (
          <ReadOf read={records.runs}>
            {(runs) => (
              <div className="flex flex-col gap-4">
                <RunsNotRead runs={runs} />
                <DataTable
                  label={t('page.payroll.name')}
                  rows={runs}
                  rowId={(r) => r.id}
                  columns={columns}
                  empty={<EmptyState icon={Invoice01Icon}>{t('payroll.none')}</EmptyState>}
                />
              </div>
            )}
          </ReadOf>
        )}
      </WithRecords>
    </div>
  );
}
