/** The approvals the company asks for, what waits to change them, and what one approval being enough means for its money. */
import type { RefObject } from 'react';
import { Button, Section, useText } from 'vaults-ui';

import { oneIsEnough } from '../adapters/one-key.js';
import { READ } from '../adapters/reads.js';
import { thresholdChangesWaiting } from '../adapters/signers.js';
import type { WithRecords } from './parts.js';
import { WarningNote } from './warning-note.js';

type Records = Parameters<Parameters<typeof WithRecords>[0]['children']>[0];

/** The first field or button of a section that can be used. */
const firstControlIn = (section: HTMLElement | null) =>
  [...(section?.querySelectorAll('*') ?? [])].find(
    (part): part is HTMLInputElement | HTMLButtonElement =>
      (part instanceof HTMLInputElement || part instanceof HTMLButtonElement) && !part.disabled
  );

/**
 * The approvals the company asks for now, and beside it each change of that number that waits: an open proposal to set it, with the
 * number it holds, and an open invitation that sets it once its seat is taken. A change shows only while the chain holds it open.
 */
export function ThresholdNow({ records }: { records: Records }) {
  const t = useText();
  const now = records.approvalsNeeded;
  const changes = thresholdChangesWaiting(records.proposals.of === READ.read ? records.proposals.value : []);
  const invites = (records.signersInvited?.of === READ.read ? records.signersInvited.value : []).flatMap((i) =>
    (i.status === 'open' || i.status === 'approved') && typeof i.threshold === 'string'
      ? [{ id: i.proposal, name: i.name, threshold: i.threshold }]
      : []
  );
  return (
    <Section title={t('signers.threshold.title')} list={false} data-threshold>
      <div className="flex flex-col gap-2 text-sm">
        {now.of === READ.read ? (
          <p data-threshold-now>{t('signers.threshold.now', { count: now.value })}</p>
        ) : (
          <p className="text-muted-foreground" data-threshold-unread>
            {t('signers.threshold.unread')}
          </p>
        )}
        {changes.map((c) => (
          <p key={c.id} className="text-muted-foreground" data-threshold-pending="change">
            {t('signers.threshold.pending.change', { count: c.count })}
          </p>
        ))}
        {invites.map((i) => (
          <p key={i.id} className="text-muted-foreground" data-threshold-pending="invite">
            {t('signers.threshold.pending.invite', { name: i.name, threshold: i.threshold })}
          </p>
        ))}
      </div>
    </Section>
  );
}

/** Said where one approval is enough for the company; its one press leads to the form on this page that changes that. */
export function OneApproval({
  records,
  add,
  change
}: {
  records: Records;
  /** Where a signer is added on this page, and where the number is changed. */
  add: RefObject<HTMLElement | null>;
  change: RefObject<HTMLElement | null>;
}) {
  const t = useText();
  const now = records.approvalsNeeded;
  if (now.of !== READ.read || !oneIsEnough(now.value)) return null;
  const seated = records.approvalsForSigners?.of === READ.read ? records.approvalsForSigners.value.seated : null;
  const alone = seated === 1;
  const leadTo = (): void => firstControlIn((alone ? add : change).current)?.focus();
  return (
    <WarningNote title={t('signers.one-key.title')} data-one-key="company">
      <p>{t('signers.one-key.why')}</p>
      <p>{t('signers.one-key.two')}</p>
      <p>{t('signers.one-key.three')}</p>
      <Button size="sm" variant="outline" onClick={leadTo}>
        {alone ? t('signers.one-key.add') : t('signers.one-key.change')}
      </Button>
    </WarningNote>
  );
}
