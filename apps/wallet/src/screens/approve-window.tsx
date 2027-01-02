/** The window for an ask that reaches a locked wallet. */
import type { Channel, Framing, Refusal } from 'midnight-identity/profile/channel';
import {
  type AccountAddress,
  type CompanyLabel,
  readAccountAddress,
  readCompanyLabel
} from 'midnight-identity/profile/company-label';
import { type Ask, intentShapeOf } from 'midnight-identity/profile/request';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Button, Section, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { openWallet } from '../accounts/wallets-held.js';
import { AskHeadline, InItsOwnWords, useShown } from '../actions/act-said-in-its-window.js';
import type { Words } from '../actions/definition.js';
import { actionFor } from '../actions/registry.js';
import { say } from '../actions/window-lines.js';
import { AskBar } from '../components/ask-bar.js';
import { useBeforeMoney } from '../components/before-money.js';
import { ErrorNote, StatusNote } from '../components/ui.js';
import { approveBeforeThePasskey, type Consent, forgetApprovalBeforeThePasskey, useConsent } from '../framing.js';
import { rememberPick } from '../lib/signed-in-here.js';
import { type Session, useSession } from '../session.js';
import { ConsentRefused } from './approve-consent-refused.js';
import { NoPasskeySaid, NoPasskeyToAnswer } from './approve-no-passkey.js';
import { picksItsAccount } from './approve-slot.js';
import { headlineFor, Warnings, WhatItDoes } from './approve-window-says.js';
import { useWalletThatOpens, WhichWalletOpens } from './approve-window-wallets.js';
import { AskOver } from './ask-over.js';
import type { CompanyCheck, LabelReader } from './company-on-chain.js';
import { accountCarriesTheLabel, CompanyOnChain, liveLabelReader, useCompanyCheck } from './company-on-chain.js';
import { forgetPayingPick, keepPayingPick } from './paying-pick.js';

/* The window for an ask that reaches a locked wallet. Everything it shows was sent by the page or read by this wallet
 * itself, so every warning about the ask is seen before Approve; the passkey then opens the wallet that answers. */

const companyOf = (request: Ask): { readonly label: CompanyLabel; readonly account: AccountAddress | null } | null => {
  if (request.kind === 'act') {
    const { company, account } = request.intent.fields;
    /* An intent with no account field acts on a company not yet on the chain, so there is no label to read here;
     * the action checks that company itself before its first step. */
    if (!Object.prototype.hasOwnProperty.call(intentShapeOf(request.intent.name)?.fields ?? {}, 'account')) return null;
    const label = readCompanyLabel(company);
    return label === null ? null : { label, account: readAccountAddress(account) };
  }
  return request.kind === 'unlock' ||
    request.kind === 'committee' ||
    request.kind === 'records-key' ||
    request.kind === 'join-code' ||
    (request.kind === 'keyring' && request.company !== null)
    ? { label: request.company!, account: request.account }
    : null;
};

function useCompanyOnChain(
  request: Ask,
  readLabel: LabelReader
): { readonly company: ReturnType<typeof companyOf>; readonly check: CompanyCheck; readonly onChain: boolean } {
  const company = companyOf(request);
  const check = useCompanyCheck(company?.label ?? null, company?.account ?? null, readLabel);
  /* A company named beside opening the saved keys holds nothing up: once the check has read, its key is given or not. */
  const openedCompany = request.kind === 'keyring' && request.companyIfOnChain === true;
  const onChain =
    company === null || accountCarriesTheLabel(check, company.label) || (openedCompany && check.of !== 'checking');
  return { company, check, onChain };
}

/** The ask's company as this wallet read it on the chain. */
function CompanySection({
  request,
  company,
  check
}: {
  readonly request: Ask;
  readonly company: { readonly label: CompanyLabel; readonly account: AccountAddress | null };
  readonly check: CompanyCheck;
}): ReactNode {
  const t = useText();
  return (
    <Section list={false} box={false} aria-label={t('ask.company-title')} title={t('ask.company-title')}>
      <CompanyOnChain
        label={company.label}
        account={company.account}
        check={check}
        doing={request.kind === 'unlock' || request.kind === 'keyring' ? 'given' : 'signed'}
        compareWith={t(`ask.${request.kind}.compare`)}
      />
    </Section>
  );
}

/** Who asked, as the page names itself and as the browser saw it, and why. */
function AskDetails({ request }: { readonly request: Ask }): ReactNode {
  const t = useText();
  return (
    <details data-ask-details>
      <summary>{t('ask.details')}</summary>
      <p className="m-0 text-sm" data-requester-name>
        {t('ask.who.claims', { name: request.requester.name })}
      </p>
      <p className="m-0 text-sm" data-requester-origin>
        {t('ask.who.origin', { origin: request.requester.origin })}
      </p>
      <p className="m-0 text-sm text-muted-foreground" data-purpose>
        {t('ask.who.purpose', { purpose: request.purpose })}
      </p>
    </details>
  );
}

/** Approve and Decline, with what stands in the way of Approve and what the passkey said. */
function ApproveActions({
  request,
  approving,
  choosesAfter,
  goOn,
  canApprove,
  approve,
  decline,
  consent,
  busy,
  error,
  tried,
  refused
}: {
  readonly request: Ask;
  /** What stands beside Approve. */
  readonly approving: Words;
  readonly choosesAfter: boolean;
  /** The words of the press where it goes on without a way back. */
  readonly goOn: string | null;
  readonly canApprove: boolean;
  readonly approve: () => void;
  readonly decline: () => void;
  readonly consent: Consent;
  readonly busy: Session['busy'];
  readonly error: Session['error'];
  readonly tried: boolean;
  readonly refused: boolean;
}): ReactNode {
  const t = useText();
  return (
    <>
      {!choosesAfter && (
        <p className="m-0 text-sm text-muted-foreground" data-passkey-is-the-approval>
          {say(t, approving)}
        </p>
      )}
      <AskBar
        buttons={
          <>
            <Button
              size="lg"
              type="button"
              variant={goOn === null ? 'default' : 'outline'}
              onClick={approve}
              disabled={!canApprove}
              data-approve
              data-approve-window
            >
              {goOn ??
                t(
                  request.kind === 'committee'
                    ? 'ask.committee.approve'
                    : choosesAfter
                      ? 'ask.disclosure.approve'
                      : 'ask.approve'
                )}
            </Button>
            <Button size="lg" type="button" variant="ghost" onClick={decline} disabled={busy !== null} data-decline>
              {t('ask.decline')}
            </Button>
            <ConsentRefused consent={consent} />
          </>
        }
      >
        <StatusNote message={busy === null ? null : t('ask.waiting-for-passkey')} />
        <ErrorNote message={error} />
        {tried && error !== null && busy === null && !refused && (
          <p className="m-0 text-sm text-muted-foreground" data-passkey-again>
            {t('ask.passkey-again')}
          </p>
        )}
      </AskBar>
    </>
  );
}

export function ApproveWindow({
  request,
  channel,
  framing,
  looking,
  readLabel = liveLabelReader
}: {
  readonly request: Ask;
  readonly channel: Channel | null;
  readonly framing: Framing;
  /**
   * Whether the wallet is still checking that this page is its current version. Nothing can be approved until that is
   * known.
   */
  readonly looking: boolean;
  readonly readLabel?: LabelReader;
}): ReactNode {
  const t = useText();
  const { walletId, wallets, switchTo, unlock, busy, error } = useSession();
  const consent = useConsent(framing, request);
  const origin = request.requester.origin;
  const { company, check, onChain } = useCompanyOnChain(request, readLabel);
  const [declined, setDeclined] = useState(false);
  const [tried, setTried] = useState(false);
  const [choosesAnother, setChoosesAnother] = useState(false);

  /* An action's definition and what it shows before the passkey; an action this wallet does not run is refused at once. */
  const acting = request.kind === 'act' ? request : null;
  const action = useMemo(() => (acting === null ? null : actionFor(acting.intent.name)), [acting]);
  const shown = useShown(acting, action);
  const notRun = acting !== null && action === null;
  /*
   * A page that still sends a deploy it built for this wallet to sign is refused at once. A company is finished by an
   * action instead.
   */
  const retired = request.kind === 'creation';
  useEffect(() => {
    if (notRun || retired) channel?.refuse('unreadable');
  }, [notRun, retired, channel]);
  const which = useWalletThatOpens(request, choosesAnother);
  const { refused, offerList, opens, nameOf } = which;

  const before = useBeforeMoney(request, opens, check);

  const hasPasskey = walletStore().passkeysOf(opens).length > 0;

  if (declined) {
    return <AskOver framed={framing.of === 'framed'} />;
  }

  const actionRead = request.kind !== 'act' || (action !== null && shown.of === 'read');
  /* Kinds pressed once more after the passkey: their choices need the wallet open, and a committee change is signed
   * only after every key it adds and removes has been read from the chain and seen. */
  const choosesAfter = request.kind === 'disclosure' || request.kind === 'join' || request.kind === 'committee';
  const canApprove = !looking && consent.ok && busy === null && channel !== null && onChain && actionRead && !retired;

  const approve = (): void => {
    if (!canApprove) return;
    approveBeforeThePasskey(request);
    /* Kept for this ask and checked once open: the account picked here, or that the opened wallet offers this site one. */
    if (picksItsAccount(request)) keepPayingPick(request, which.payingPick());
    setTried(true);
    /* A wallet picked from the list for an ask that is not a sign-in is kept for this page, so the list is not
     * offered again; a sign-in keeps the wallet that answers it when it is answered. */
    if (offerList && request.kind !== 'sign-in') {
      rememberPick(origin, opens).catch((cause: unknown) => {
        console.warn('Which wallet was picked for this page was not noted, so the list is offered again.', cause);
      });
    }
    if (opens !== walletId && switchTo(opens).name !== 'locked') return;
    void unlock({ onlyTheOpenWallet: true, onlyThatWallet: true });
  };
  const decline = (why: Refusal = 'declined'): void => {
    forgetApprovalBeforeThePasskey();
    forgetPayingPick();
    channel?.refuse(why);
    setDeclined(true);
  };

  const own = shown.of === 'read' ? shown.own : null;
  if (own?.refused) return <InItsOwnWords own={own} said={own.refused} onClose={() => decline('not-allowed')} />;

  return (
    <InItsOwnWords own={own}>
      <AskHeadline kind={request.kind} common={headlineFor(request, action, t)} site={origin} own={own} />
      {hasPasskey ? onChain && before.notice : <NoPasskeySaid wallet={nameOf(opens)} />}
      <WhatItDoes request={request} action={action} shown={shown} />
      <Warnings request={request} />
      {company !== null && <CompanySection request={request} company={company} check={check} />}

      {(action?.own === undefined || own !== null) && (
        <WhichWalletOpens
          request={request}
          which={which}
          paysFrom={own?.paysFrom ?? null}
          busy={busy}
          looking={looking}
        />
      )}

      <AskDetails request={request} />

      {hasPasskey ? (
        <ApproveActions
          request={request}
          approving={own?.approving ?? { key: 'ask.approve-with-passkey' }}
          choosesAfter={choosesAfter}
          goOn={onChain ? before.goOn : null}
          canApprove={canApprove}
          approve={approve}
          decline={() => decline()}
          consent={consent}
          busy={busy}
          error={error}
          tried={tried}
          refused={refused}
        />
      ) : (
        <NoPasskeyToAnswer
          turnToIt={() => openWallet(opens)}
          chooseAnother={wallets.length > 1 && !offerList ? () => setChoosesAnother(true) : null}
          decline={() => decline()}
        />
      )}
    </InItsOwnWords>
  );
}
