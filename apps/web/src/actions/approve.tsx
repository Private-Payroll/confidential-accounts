import { Amount, AMOUNT_KIND, Button, useText } from 'vaults-ui';

import { openOneOffsOf } from '../adapters/company-records.js';
import type { ProposalRow } from '../adapters/company-rows.js';
import { approveProposal, canApprove, PROPOSAL_ACTED, RUN_FORM, type RunForm } from '../adapters/proposal-acts.js';
import { ProposalWhat } from '../records/parts.js';
import { ActedSays, useProposalAct } from '../records/proposal-act.js';
import { useProverSaid, useProving } from '../records/proving.js';
import { useVaultCalled } from '../records/vault-names.js';
import { PanelFooter, usePanel } from '../shell/right-panel.js';

/** The form a one-off payment's row pays in, private where the page cannot tell; null for a row that pays nothing itself. */
const formPaidBy = (row: ProposalRow): RunForm | null => {
  if (row.kind !== 'transfer') return null;
  const { vault }: { readonly vault?: unknown } = row.asks ?? {};
  const paid = typeof vault === 'string' ? openOneOffsOf([row], vault)[0]?.leg?.form : null;
  return paid ?? RUN_FORM.shielded;
};

/** THE ONE APPROVE on every list: asks the wallet, and says paid only when the wallet says so; an approved unpaid one-off reads Pay. Where a press can pay
 * and a proving service is in force, or the choice was not read, a panel says so before the press; `inPanel` is set there. */
export function Approve({
  row,
  size = 'default',
  inPanel = false,
  alsoPays = false
}: {
  row: ProposalRow;
  size?: 'default' | 'sm';
  inPanel?: boolean;
  alsoPays?: boolean;
}) {
  const t = useText();
  const act = useProposalAct();
  const panel = usePanel();
  const form = formPaidBy(row);
  const proving = useProving(form);
  const said = useProverSaid();
  if (!canApprove(row)) return null;
  const paying = row.status === 'approved';
  const state = act.result?.of === PROPOSAL_ACTED.done ? act.result.state : null;
  const done = !paying
    ? t('proposal.act.approved')
    : state === 'paid' || state === 'already-paid'
      ? t('oneOff.done.paid')
      : t('proposal.act.notPaid');
  const label = paying ? t('proposals.pay') : t('proposals.approve');
  const opens = !inPanel && form !== null && said !== undefined && (proving.inUse || said.unread !== null);
  const press = (): void => {
    if (opens) return panel.open({ title: label, body: <PayingPanel row={row} /> });
    /* The device is named only when asked for, so a press without it asks what it always has. */
    const here = form === null || proving.provedOn === undefined ? [] : ([proving.provedOn] as const);
    act.start((person, company, onStep) => approveProposal(person, company, row, onStep, ...here));
  };
  return (
    <PanelFooter>
      <div className="flex flex-col items-start gap-2" data-approve={row.id}>
        {inPanel ? proving.says : null}
        {alsoPays && !paying ? <p data-also-pays>{t('proposal.act.alsoPays')}</p> : null}
        <Button size={size} disabled={act.phase !== null || act.done} onClick={press} data-action="approve">
          {label}
        </Button>
        <ActedSays phase={act.phase} result={act.result} done={done} />
      </div>
    </PanelFooter>
  );
}

/** What the press is about: who is paid, how much and from which vault. */
function PayingPanel({ row }: { row: ProposalRow }) {
  const t = useText();
  const called = useVaultCalled();
  const { vault }: { readonly vault?: unknown } = row.asks ?? {};
  const from = typeof vault === 'string' ? vault : '';
  const one = openOneOffsOf([row], from)[0];
  return (
    <div className="flex flex-col gap-4 text-sm" data-action="approve-pay-panel">
      <p>
        <ProposalWhat row={row} />
      </p>
      {one === undefined ? null : (
        <div className="flex flex-col gap-1 break-all">
          <p data-fact="payee">{t('oneOff.pay.payee', { payee: one.payee })}</p>
          <p data-fact="amount">
            {one.amount === null ? (
              t('records.unrecognisedOne')
            ) : (
              <Amount value={one.amount} kind={AMOUNT_KIND.toBePaid} />
            )}
          </p>
          <p data-fact="vault">{t('oneOff.from', { vault: called(from) ?? t('oneOff.vault.unnamed') })}</p>
        </div>
      )}
      <Approve row={row} inPanel alsoPays />
    </div>
  );
}
