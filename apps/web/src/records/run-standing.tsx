import { useText } from 'vaults-ui';

import { PAID_STATE, type RunRow } from '../adapters/company-rows.js';
import { runsNotRead } from './counts.js';

/** Says that some of the company's payroll runs could not be read here, so a month may already have one; nothing when all were. */
export function RunsNotRead({ runs }: { runs: readonly RunRow[] }) {
  const t = useText();
  const count = runsNotRead(runs);
  if (count === 0) return null;
  return (
    <p className="text-sm" role="status" data-runs-not-read={count}>
      {t('payroll.someNotRead', { count })}
    </p>
  );
}

/** A run's standing in words: paid, partly paid or not paid as the chain shows it, not read where the chain was not read, and a draft while the company's record of it names no proposal for any leg. Nothing the service says of the run is read. */
export function RunStatus({ run }: { run: RunRow }) {
  const t = useText();
  if (run.unread) return <span data-status="unread">{t('proposals.status.unreadable')}</span>;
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
