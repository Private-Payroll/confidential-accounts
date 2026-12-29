import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle, Button, CopyText, useText } from 'vaults-ui';

import {
  addressIsPrivate,
  APPROVALS,
  approvalsSentence,
  INVITE_KIND,
  INVITE_WAY,
  type InviteDraft,
  payAssets,
  TERMS
} from '../adapters/invite.js';
import { OPENED } from '../adapters/reads.js';
import { useHolds } from '../shell/right-panel.js';
import { useCompanyRecords } from './company-records.js';
import { useCalendarDay } from './parts.js';

/** Whether an invitation is for the holder of an address, and not for whoever has the link. */
export const atAddressOf = (d: InviteDraft): boolean =>
  d.kind === INVITE_KIND.signer ||
  ((d.kind === INVITE_KIND.employee || d.kind === INVITE_KIND.vendor) && d.way === INVITE_WAY.address);

/** An invitation's link, to copy. It is shown only here, so copying it by the button or by hand is told to whoever drew it. */
export function InviteLink({ link, onCopied }: { link: string; onCopied?: () => void }) {
  const t = useText();
  return (
    <div onCopy={onCopied}>
      <CopyText
        text={link}
        label={t('invite.link.copy')}
        copied={t('invite.link.copied')}
        refused={t('invite.link.refused')}
        {...(onCopied === undefined ? {} : { onCopied })}
      />
    </div>
  );
}

/** What the invite form shows once an invitation is sent: its link, what was asked, and what is left to do. */
export function InviteSent({
  draft: d,
  link,
  already,
  onAnother
}: {
  draft: InviteDraft;
  link: string | null;
  already: boolean;
  onAnother: () => void;
}) {
  const t = useText();
  const day = useCalendarDay();
  const assets = payAssets();
  const [copied, setCopied] = useState(false);
  useHolds(link !== null && !copied);
  const name = d.name.trim();
  const symbolOf = (code: string): string => assets.find((a) => a.code === code)?.symbol ?? code;
  const pay =
    d.kind === INVITE_KIND.employee
      ? { what: t('invite.pay'), amount: d.amount.trim(), asset: symbolOf(d.asset) }
      : d.kind === INVITE_KIND.vendor && d.terms === TERMS.monthly
        ? { what: t('invite.monthlyAmount'), amount: d.termsAmount.trim(), asset: symbolOf(d.termsAsset) }
        : null;
  return (
    <div className="flex flex-col gap-4 text-sm" data-invite="sent">
      <SentLink draft={d} link={link} already={already} onCopied={() => setCopied(true)} />
      {d.kind === INVITE_KIND.signer ? (
        <>
          <SignerSent name={name} />
          {d.threshold === null ? null : (
            <p className="text-muted-foreground" data-invite-threshold>
              {t('invite.done.threshold', { name, count: d.threshold })}
            </p>
          )}
          <SignerApprovals />
        </>
      ) : null}
      {d.kind !== INVITE_KIND.signer && day(d.startDate) !== '' ? (
        <p className="text-muted-foreground" data-invite-starts>
          {t('invite.done.starts', { date: day(d.startDate) })}
        </p>
      ) : null}
      {d.kind !== INVITE_KIND.signer && day(d.endDate) !== '' ? (
        <p className="text-muted-foreground" data-invite-ends>
          {t('invite.done.ends', { date: day(d.endDate) })}
        </p>
      ) : null}
      {pay !== null ? (
        <p className="text-muted-foreground" data-invite-pay>
          {t('invite.done.pay', pay)}
        </p>
      ) : null}
      {atAddressOf(d) ? (
        <p className="text-muted-foreground break-all" dir="ltr" data-invite-address>
          {t('invite.done.address', { address: d.address.trim() })}
        </p>
      ) : null}
      <div>
        <Button variant="outline" data-action="invite-another" onClick={onAnother}>
          {t('invite.again')}
        </Button>
      </div>
    </div>
  );
}

/** Who may use the link, and the link to copy; for a signer, that the inviter's wallet showed it, which this page never holds. */
function SentLink({
  draft: d,
  link,
  already,
  onCopied
}: {
  draft: InviteDraft;
  link: string | null;
  already: boolean;
  onCopied: () => void;
}) {
  const t = useText();
  const name = d.name.trim();
  const person = d.kind === INVITE_KIND.employee || d.kind === INVITE_KIND.vendor;
  const toHolder = atAddressOf(d);
  const atPrivate = person && d.way === INVITE_WAY.address && addressIsPrivate(d.address);
  return (
    <>
      <Alert data-invite-sent>
        <AlertTitle>{already ? t('invite.done.already') : t('invite.done.title')}</AlertTitle>
        <AlertDescription>
          {link === null
            ? t('invite.done.link.inWallet', { name })
            : atPrivate
              ? t('invite.done.link.privateAddress', { name })
              : toHolder
                ? t('invite.done.link.holder', { name })
                : t('invite.done.link.anyone', { name })}
        </AlertDescription>
      </Alert>
      {link === null ? null : (
        <>
          <InviteLink link={link} onCopied={onCopied} />
          <p className="text-muted-foreground" data-invite-link-once>
            {t('invite.done.linkOnce')}
          </p>
        </>
      )}
    </>
  );
}

/** What is left after a signer is invited: one approval is given by raising, so they take the seat next; more wait for the others. */
function SignerSent({ name }: { name: string }) {
  const t = useText();
  const { company } = useCompanyRecords();
  const open = company?.of === OPENED.open ? company : null;
  const complete = approvalsSentence(open?.approvalsForSigners)?.values.count === 1;
  const page = t('page.settingsSigners.name');
  return (
    <p data-invite-signer-pending={complete ? 'complete' : 'waiting'}>
      {complete ? t('invite.done.signerComplete', { name, page }) : t('invite.done.signer', { name, page })}
    </p>
  );
}

/** What the signers' approvals need, said before the wallet is asked; nothing when it could not be read. */
export function SignerApprovals() {
  const t = useText();
  const { company } = useCompanyRecords();
  const open = company?.of === OPENED.open ? company : null;
  const says = approvalsSentence(open?.approvalsForSigners);
  if (says === null) return null;
  const words =
    says.code === APPROVALS.account
      ? t('invite.approvals.account', says.values)
      : says.code === APPROVALS.raised
        ? t('invite.approvals.raised', says.values)
        : t('invite.approvals.raisedUnnamed', says.values);
  return (
    <p className="text-muted-foreground" data-approvals-needed={says.code}>
      {words}
    </p>
  );
}
