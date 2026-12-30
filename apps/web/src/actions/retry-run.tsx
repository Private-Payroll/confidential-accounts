import { useId, useState } from 'react';
import { AlertDescription, Amount, AMOUNT_KIND, Button, Section, SectionRow, useText } from 'vaults-ui';

import type { RunLeg, RunRow } from '../adapters/company-rows.js';
import {
  PROPOSAL_ACTED,
  RAISE_RUN_WHY,
  type RaiseRunActed,
  type RaiseRunWhy,
  retryRun,
  runMayBeSent,
  WINDOW_OF
} from '../adapters/proposal-acts.js';
import { PaymentWindow, usePaymentWindow } from '../fields/payment-window.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { useMonth } from '../records/parts.js';
import { ActDone, ActOutcome, type ActPhase, ActStopped } from '../records/proposal-act.js';
import { useSession } from '../session.js';
import { PanelFooter, useHolds } from '../shell/right-panel.js';

/** Retries a run's part for the people the chain shows unpaid, named by their place in it, over a window the person gives. The
 * wallet checks and shows them, and raises the retry only on the person's yes there. */
export function RetryRun({ run, leg }: { run: RunRow; leg: RunLeg }) {
  const view = useCompanyView();
  const t = useText();
  const formId = useId();
  const month = useMonth();
  const { person, company: companyId } = useSession();
  const { reload } = useCompanyRecords();
  const period = usePaymentWindow(false);
  const [phase, setPhase] = useState<ActPhase>(null);
  const [result, setResult] = useState<RaiseRunActed | null>(null);
  const busy = phase !== null;
  const raised = result?.of === PROPOSAL_ACTED.done;
  const maySent = runMayBeSent(result);
  const places = leg.unpaid ?? [];
  const total = places.reduce((sum, i) => sum + (leg.amounts?.[i] ?? 0n), 0n);
  const { given } = period;
  useHolds(period.touched);

  const raise = async (): Promise<void> => {
    if (view === null || busy || raised || maySent || leg.form === null || given.of !== WINDOW_OF.given) return;
    setResult(null);
    setPhase({ step: 0, steps: 0 });
    const ended = await retryRun(
      person.id,
      view,
      {
        run: run.id,
        period: run.period,
        list: leg.list,
        vault: leg.vault,
        token: leg.asset,
        form: leg.form,
        indices: places,
        total,
        opensAt: given.opensAt,
        closesAt: given.closesAt
      },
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
      data-action="retry-run-panel"
      onSubmit={(e) => {
        e.preventDefault();
        void raise();
      }}
    >
      <p data-retry-run-run>
        {t('retryRun.run', { month: month(run.period), people: t('retryRun.people', { count: places.length }) })}
      </p>
      <Section title={t('retryRun.who')} empty={null} data-retry-run-people>
        {places.map((i) => (
          <SectionRow key={i} data-retry-person={i}>
            <span>{leg.pays[i]?.name ?? t('records.unrecognisedOne')}</span>
            {leg.pays[i]?.amount == null ? null : <Amount value={leg.pays[i]!.amount!} kind={AMOUNT_KIND.toBePaid} />}
          </SectionRow>
        ))}
      </Section>
      <PaymentWindow period={period} missing={t('retryRun.window.missing')} locked={busy || raised || maySent} />
      <p className="text-muted-foreground" data-retry-run-note>
        {t('retryRun.walletNote')}
      </p>
      <PanelFooter>
        <div className="flex flex-col gap-4">
          {maySent ? null : (
            <div>
              <Button
                type="submit"
                form={formId}
                disabled={
                  busy ||
                  raised ||
                  companyId === null ||
                  leg.form === null ||
                  places.length === 0 ||
                  given.of !== WINDOW_OF.given
                }
                data-action="retry-run"
              >
                {t('retryRun.raise')}
              </Button>
            </div>
          )}
          <Said phase={phase} result={result} />
        </div>
      </PanelFooter>
    </form>
  );
}

function Said({ phase, result }: { phase: ActPhase; result: RaiseRunActed | null }) {
  const t = useText();
  const says: Record<RaiseRunWhy, string> = {
    [RAISE_RUN_WHY.seat]: t('retryRun.why.seat'),
    [RAISE_RUN_WHY.notARun]: t('retryRun.why.not-a-run'),
    [RAISE_RUN_WHY.paymentTime]: t('retryRun.why.window'),
    [RAISE_RUN_WHY.notAsShown]: t('retryRun.why.not-as-shown'),
    [RAISE_RUN_WHY.notRaised]: t('retryRun.why.not-raised'),
    [RAISE_RUN_WHY.mayBeSent]: t('retryRun.why.may-be-sent'),
    [RAISE_RUN_WHY.stopped]: t('signers.why.stopped'),
    [RAISE_RUN_WHY.other]: t('retryRun.why.other')
  };
  const ended = result?.of === PROPOSAL_ACTED.done ? result : null;
  const stopped = result?.of === PROPOSAL_ACTED.stopped ? result : null;
  return (
    <ActOutcome phase={phase} refused={result?.of === PROPOSAL_ACTED.refused ? result.why : null}>
      {ended === null ? null : (
        <ActDone data-acted data-retry-state={ended.state ?? ''}>
          {ended.approvals !== null && ended.needed !== null
            ? t('retryRun.done.counted', { approvals: ended.approvals, needed: ended.needed })
            : t('retryRun.done')}
        </ActDone>
      )}
      {stopped === null ? null : (
        <ActStopped
          calm={stopped.why === RAISE_RUN_WHY.mayBeSent || stopped.handedOver}
          data-retry-stopped={stopped.why}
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
