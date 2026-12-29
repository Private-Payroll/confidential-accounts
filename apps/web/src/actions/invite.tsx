import { useEffect, useId, useState } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  RadioGroup,
  RadioGroupItem,
  useText
} from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import {
  CLASSIFICATIONS,
  emptyDraft,
  FIELD,
  FORM,
  INVITE_KIND,
  INVITE_WAY,
  INVITED,
  type Invited,
  type InviteDraft,
  type InviteKind,
  type InviteProblem,
  type InviteWhy,
  PROBLEM,
  READER_ROLES,
  ROLE,
  ROLES,
  SCOPE,
  sendInvite,
  WHY,
  WORDS_OF_SENT
} from '../adapters/invite.js';
import { OPENED, READ } from '../adapters/reads.js';
import { PayField, TermsChoice } from '../fields/form-fields.js';
import { PAGE } from '../pages.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { atAddressOf, InviteLink, InviteSent, SignerApprovals } from '../records/invite-sent.js';
import { PageLink } from '../router.js';
import { useSession } from '../session.js';
import type { StepProps } from '../setup/step-ids.js';
import { CompanyNotListed } from '../shell/company-not-listed.js';
import { useHolds, usePanel } from '../shell/right-panel.js';

/** The kinds the wizard's People step offers: signers have a step of their own. */
const WIZARD_KINDS: readonly InviteKind[] = [INVITE_KIND.employee, INVITE_KIND.vendor];
const EVERY_KIND: readonly InviteKind[] = [
  INVITE_KIND.employee,
  INVITE_KIND.vendor,
  INVITE_KIND.signer,
  INVITE_KIND.superAdmin
];

/** The words of every refusal the wallet can give, and of every problem the form can find, each by its code. */
function useWhySays(): Record<InviteWhy, string> {
  const t = useText();
  return {
    [WHY.notACompany]: t('invite.why.not-a-company'),
    [WHY.noSavedKeys]: t('invite.why.no-saved-keys'),
    [WHY.noSeat]: t('invite.why.no-seat'),
    [WHY.seatNotHeld]: t('invite.why.seat-not-held'),
    [WHY.notOnChain]: t('invite.why.not-on-chain'),
    [WHY.rosterNotOpened]: t('invite.why.roster-not-opened'),
    [WHY.notAToken]: t('invite.why.not-a-token'),
    [WHY.noName]: t('invite.why.no-name'),
    [WHY.notAnAsset]: t('invite.why.not-an-asset'),
    [WHY.noPay]: t('invite.why.no-pay'),
    [WHY.noClassification]: t('invite.why.no-classification'),
    [WHY.noStart]: t('invite.why.no-start'),
    [WHY.noTerms]: t('invite.why.no-terms'),
    [WHY.noRole]: t('invite.why.no-role'),
    [WHY.signerByAddress]: t('invite.why.signer-by-address'),
    [WHY.superAdmin]: t('invite.why.super-admin'),
    [WHY.notAKind]: t('invite.why.not-a-kind'),
    [WHY.noOpening]: t('invite.why.no-opening'),
    [WHY.ownAddress]: t('invite.why.own-address'),
    [WHY.widerScope]: t('invite.why.wider-scope'),
    [WHY.notVaults]: t('invite.why.not-vaults'),
    [WHY.vaultNotAdopted]: t('invite.why.vault-not-adopted'),
    [WHY.notAThreshold]: t('invite.why.not-a-threshold'),
    [WHY.thresholdRefused]: t('invite.why.threshold-refused'),
    [WHY.notMade]: t('invite.why.not-made'),
    [WHY.notFiled]: t('invite.why.not-filed'),
    [WHY.raisedNotFiled]: t('invite.why.raised-not-filed'),
    [WHY.mayBeSent]: t('invite.why.may-be-sent'),
    [WHY.filedNotEntered]: t('invite.why.filed-not-entered'),
    [WHY.offerNotRead]: t('invite.why.offer-not-read'),
    [WHY.noPin]: t('invite.why.no-pin'),
    [WHY.labelClash]: t('invite.why.label-clash'),
    [WHY.registryUnread]: t('invite.why.registry-unread'),
    [WHY.pinnedElsewhere]: t('invite.why.pinned-elsewhere'),
    [WHY.seatNotYours]: t('invite.why.seat-not-yours'),
    [WHY.stopped]: t('invite.why.stopped'),
    [WHY.other]: t('invite.why.other')
  };
}

function useProblemSays(most: number, says: string): Record<InviteProblem, string> {
  const t = useText();
  return {
    [PROBLEM.noName]: t('invite.problem.no-name'),
    [PROBLEM.noStart]: t('invite.problem.no-start'),
    [PROBLEM.badStart]: t('invite.problem.bad-start'),
    [PROBLEM.badEnd]: t('invite.problem.bad-end'),
    [PROBLEM.endBeforeStart]: t('invite.problem.end-before-start'),
    [PROBLEM.badEmail]: t('invite.problem.bad-email'),
    [PROBLEM.noAsset]: t('invite.problem.no-asset'),
    [PROBLEM.noAmount]: t('invite.problem.no-amount'),
    [PROBLEM.badAmount]: t('invite.problem.bad-amount'),
    [PROBLEM.zeroAmount]: t('invite.problem.zero-amount'),
    [PROBLEM.tooManyDecimals]: t('invite.problem.too-many-decimals'),
    [PROBLEM.noAddress]: t('invite.problem.no-address'),
    [PROBLEM.badAddress]: t('invite.problem.bad-address'),
    [PROBLEM.notPrivateAddress]: t('invite.problem.not-private-address'),
    [PROBLEM.noRole]: t('invite.problem.no-role'),
    [PROBLEM.roleReader]: t('invite.problem.role-reader'),
    [PROBLEM.superAdmin]: t('invite.problem.super-admin'),
    [PROBLEM.badThreshold]: t('invite.problem.bad-threshold'),
    [PROBLEM.thresholdTooHigh]: t('invite.problem.threshold-too-high', { count: most }),
    [PROBLEM.thresholdRefused]: t('invite.problem.threshold-refused', { says })
  };
}

function useKindSays(): Record<InviteKind, string> {
  const t = useText();
  return {
    [INVITE_KIND.employee]: t('invite.kind.employee'),
    [INVITE_KIND.vendor]: t('invite.kind.vendor'),
    [INVITE_KIND.signer]: t('invite.kind.signer'),
    [INVITE_KIND.superAdmin]: t('invite.kind.superAdmin')
  };
}

function useClassSays(): Record<string, string> {
  const t = useText();
  return {
    [CLASSIFICATIONS[0]]: t('invite.classification.fullTime'),
    [CLASSIFICATIONS[1]]: t('invite.classification.partTime')
  };
}

function useRoleDoes(): Record<string, string> {
  const t = useText();
  return {
    [ROLE.admin]: t('invite.role.admin.says'),
    [ROLE.approver]: t('invite.role.approver.says'),
    [ROLE.initiator]: t('invite.role.initiator.says')
  };
}

function useRoleSays(): Record<string, string> {
  const t = useText();
  return {
    [ROLE.admin]: t('invite.role.admin'),
    [ROLE.approver]: t('invite.role.approver'),
    [ROLE.initiator]: t('invite.role.initiator'),
    [ROLE.limited]: t('invite.role.limited'),
    [ROLE.accountant]: t('invite.role.accountant')
  };
}

type Phase =
  | { readonly of: 'edit' }
  | { readonly of: 'busy'; readonly step: number; readonly steps: number }
  | { readonly of: 'sent'; readonly link: string | null; readonly already: boolean; readonly draft: InviteDraft };

/**
 * ONE INVITE PANEL FOR EVERY PLACE SOMEBODY IS INVITED. In the setup wizard's People step it is drawn in place (employees and
 * vendors); anywhere else it is a button that opens the form in the side panel, for the kinds the page gives (`kind` fixes one).
 */
export function InvitePeople({
  leadTo,
  onChanged,
  kind,
  kinds,
  onInvited
}: Partial<StepProps> & {
  kind?: InviteKind;
  kinds?: readonly InviteKind[];
  onInvited?: () => void;
}) {
  const offered = kind !== undefined ? [kind] : (kinds ?? (leadTo !== undefined ? WIZARD_KINDS : EVERY_KIND));
  if (leadTo !== undefined)
    return (
      <div className="max-w-xl">
        <InviteForm
          kinds={offered}
          onInvited={() => {
            onInvited?.();
            onChanged?.();
          }}
          onHandedOver={() => {
            onChanged?.();
          }}
        />
      </div>
    );
  return <InviteOpener kinds={offered} fixed={kind !== undefined} onInvited={onInvited} />;
}

function InviteOpener({
  kinds,
  fixed,
  onInvited
}: {
  kinds: readonly InviteKind[];
  fixed: boolean;
  onInvited: (() => void) | undefined;
}) {
  const t = useText();
  const panel = usePanel();
  const { reload } = useCompanyRecords();
  const vendor = fixed && kinds[0] === INVITE_KIND.vendor;
  const open = (): void =>
    panel.open({
      title: vendor ? t('invite.title.vendor') : t('invite.title'),
      description: t('invite.description'),
      body: (
        <InviteForm
          kinds={kinds}
          onInvited={() => {
            reload();
            onInvited?.();
          }}
          onHandedOver={reload}
          onLeave={panel.close}
        />
      )
    });
  return (
    <Button data-action="invite" onClick={open}>
      {vendor ? t('invite.open.vendor') : t('people.invite')}
    </Button>
  );
}

function InviteForm({
  kinds,
  onInvited,
  onHandedOver,
  onLeave
}: {
  kinds: readonly InviteKind[];
  onInvited: () => void;
  onHandedOver: () => void;
  onLeave?: () => void;
}) {
  const t = useText(),
    view = useCompanyView();
  const whySays = useWhySays();
  const kindSays = useKindSays();
  const classSays = useClassSays();
  const { person, company } = useSession();
  const { company: records } = useCompanyRecords();
  const ids = {
    wayLink: useId(),
    wayAddress: useId(),
    scopeAll: useId(),
    scopeChosen: useId(),
    name: useId(),
    email: useId(),
    title: useId(),
    start: useId(),
    end: useId(),
    amount: useId(),
    termsAmount: useId(),
    address: useId(),
    asset: useId(),
    termsAsset: useId(),
    threshold: useId()
  };
  const first = kinds.find((k) => k !== INVITE_KIND.superAdmin) ?? INVITE_KIND.employee;
  const [draft, setDraft] = useState<InviteDraft>(() => emptyDraft(first));
  const [phase, setPhase] = useState<Phase>({ of: FORM.edit });
  const [wrong, setWrong] = useState<{
    field: keyof InviteDraft;
    problem: InviteProblem;
    most: number;
    says: string;
  } | null>(null);
  const [seated, setSeated] = useState<number | null>(null);
  const problemSays = useProblemSays(wrong?.most ?? 0, wrong?.says ?? '');
  const [stopped, setStopped] = useState<Extract<Invited, { of: 'stopped' }> | null>(null);
  const [refused, setRefused] = useState<Extract<Invited, { of: 'refused' }>['why'] | null>(null);
  /* The token of an invitation that may already be part made: the same press again carries on that one, and the form is held still. */
  const [token, setToken] = useState<string | undefined>(undefined);
  const held = token !== undefined;
  const busy = phase.of === 'busy';
  const locked = busy || held;
  const typed = [
    draft.name,
    draft.email,
    draft.title,
    draft.startDate,
    draft.endDate,
    draft.amount,
    draft.termsAmount,
    draft.address
  ];
  const [startedAs] = useState({ role: draft.role, threshold: draft.threshold });
  const chosen = draft.role !== startedAs.role || draft.threshold !== startedAs.threshold;
  useHolds(phase.of !== FORM.sent && (chosen || typed.some((entry) => entry !== '') || stopped !== null), busy);
  const set = (patch: Partial<InviteDraft>): void => {
    setDraft((d) => ({ ...d, ...patch }));
    setWrong(null);
  };
  const problemOf = (field: keyof InviteDraft): string | null =>
    wrong?.field === field ? problemSays[wrong.problem] : null;
  const signer = draft.kind === INVITE_KIND.signer;
  const employeeOrVendor = draft.kind === INVITE_KIND.employee || draft.kind === INVITE_KIND.vendor;
  const atAddress = atAddressOf(draft);
  /* A reader holds no seat, so what an invitation asks for is not asked: the form points to where read access is given. */
  const reader = signer && (READER_ROLES as readonly string[]).includes(draft.role);

  const idOfField: Partial<Record<keyof InviteDraft, string>> = {
    [FIELD.name]: ids.name,
    [FIELD.email]: ids.email,
    [FIELD.startDate]: ids.start,
    [FIELD.endDate]: ids.end,
    [FIELD.amount]: ids.amount,
    [FIELD.termsAmount]: ids.termsAmount,
    [FIELD.address]: ids.address,
    [FIELD.asset]: ids.asset,
    [FIELD.threshold]: ids.threshold
  };
  const wrongAt = wrong === null ? null : (idOfField[wrong.field] ?? null);
  /* Each press that finds something wrong brings the person back to it, the same field as before included. */
  useEffect(() => {
    if (wrong !== null && wrongAt !== null) document.getElementById(wrongAt)?.focus();
  }, [wrong, wrongAt]);

  const send = async (): Promise<void> => {
    if (view === null || busy) return;
    setWrong(null);
    setStopped(null);
    setRefused(null);
    setPhase({ of: FORM.busy, step: 0, steps: 0 });
    const ended = await sendInvite(
      person.id,
      view,
      draft,
      token,
      (step, steps) => setPhase({ of: FORM.busy, step, steps }),
      seated
    );
    if (ended.of === INVITED.done) {
      setToken(undefined);
      setPhase({ of: FORM.sent, link: ended.link, already: ended.already, draft });
      onInvited();
      return;
    }
    setPhase({ of: FORM.edit });
    if (ended.of === INVITED.problem)
      setWrong({ field: ended.field, problem: ended.problem, most: ended.most ?? 0, says: ended.says ?? '' });
    else if (ended.of === INVITED.refused) setRefused(ended.why);
    else {
      setStopped(ended);
      setToken(ended.keeps ? (ended.token ?? undefined) : undefined);
      if (ended.handedOver) onHandedOver();
    }
  };

  if (phase.of === 'sent')
    return (
      <InviteSent
        draft={phase.draft}
        link={phase.link}
        already={phase.already}
        onAnother={() => {
          setDraft(emptyDraft(first));
          setPhase({ of: FORM.edit });
        }}
      />
    );

  return (
    <form
      className="flex flex-col gap-5 text-sm"
      data-invite="form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <CompanyNotListed after={records} />
      {kinds.length > 1 ? (
        <FieldSet disabled={locked}>
          <FieldLegend variant="label">{t('invite.kind.label')}</FieldLegend>
          <RadioGroup
            value={draft.kind}
            onValueChange={(v) => set({ kind: kinds.find((k) => k === v) ?? draft.kind })}
            data-field="kind"
          >
            {kinds.map((k) => (
              <Field key={k} orientation="horizontal">
                <RadioGroupItem
                  value={k}
                  id={ids.name + k}
                  disabled={locked || k === INVITE_KIND.superAdmin}
                  data-kind={k}
                  className={k === INVITE_KIND.superAdmin ? 'disabled:opacity-70' : undefined}
                />
                {k === INVITE_KIND.superAdmin ? (
                  <FieldContent>
                    <FieldLabel
                      htmlFor={ids.name + k}
                      className="opacity-80 peer-disabled:opacity-80 group-data-[disabled=true]/field:opacity-80"
                    >
                      {kindSays[k]}
                    </FieldLabel>
                    <FieldDescription data-invite-refused-kind="super-admin">
                      {t('invite.kind.superAdmin.why')}
                    </FieldDescription>
                  </FieldContent>
                ) : (
                  <FieldLabel htmlFor={ids.name + k}>{kindSays[k]}</FieldLabel>
                )}
              </Field>
            ))}
          </RadioGroup>
        </FieldSet>
      ) : null}

      <FieldGroup>
        {reader ? null : (
          <Field data-invalid={problemOf(FIELD.name) !== null || undefined}>
            <FieldLabel htmlFor={ids.name}>{t('invite.name')}</FieldLabel>
            <Input
              id={ids.name}
              data-field="name"
              value={draft.name}
              disabled={locked}
              aria-invalid={problemOf(FIELD.name) !== null}
              onChange={(e) => set({ name: e.target.value })}
            />
            {problemOf(FIELD.name) === null ? null : (
              <FieldError data-problem="name">{problemOf(FIELD.name)}</FieldError>
            )}
          </Field>
        )}

        {employeeOrVendor ? (
          <FieldSet disabled={locked}>
            <FieldLegend variant="label">{t('invite.way.label')}</FieldLegend>
            <RadioGroup
              value={draft.way}
              onValueChange={(v) => set({ way: Object.values(INVITE_WAY).find((w) => w === v) ?? draft.way })}
              data-field="way"
            >
              <Field orientation="horizontal">
                <RadioGroupItem value={INVITE_WAY.link} id={ids.wayLink} disabled={locked} data-way="link" />
                <FieldLabel htmlFor={ids.wayLink}>{t('invite.way.link')}</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <RadioGroupItem value={INVITE_WAY.address} id={ids.wayAddress} disabled={locked} data-way="address" />
                <FieldLabel htmlFor={ids.wayAddress}>{t('invite.way.address')}</FieldLabel>
              </Field>
            </RadioGroup>
          </FieldSet>
        ) : null}

        {atAddress && !reader ? (
          <Field data-invalid={problemOf(FIELD.address) !== null || undefined}>
            <FieldLabel htmlFor={ids.address}>
              {signer ? t('invite.address.signer') : t('invite.address.person')}
            </FieldLabel>
            <Input
              id={ids.address}
              data-field="address"
              dir="ltr"
              value={draft.address}
              disabled={locked}
              aria-invalid={problemOf(FIELD.address) !== null}
              onChange={(e) => set({ address: e.target.value })}
            />
            <FieldDescription>
              {signer ? t('invite.address.signer.hint') : t('invite.address.person.hint')}
            </FieldDescription>
            {problemOf(FIELD.address) === null ? null : (
              <FieldError data-problem="address">{problemOf(FIELD.address)}</FieldError>
            )}
          </Field>
        ) : null}

        {employeeOrVendor ? (
          <>
            <Field data-invalid={problemOf(FIELD.email) !== null || undefined}>
              <FieldLabel htmlFor={ids.email}>{t('invite.email')}</FieldLabel>
              <Input
                id={ids.email}
                data-field="email"
                type="email"
                value={draft.email}
                disabled={locked}
                aria-invalid={problemOf(FIELD.email) !== null}
                onChange={(e) => set({ email: e.target.value })}
              />
              {problemOf(FIELD.email) === null ? null : (
                <FieldError data-problem="email">{problemOf(FIELD.email)}</FieldError>
              )}
            </Field>
            {draft.kind === INVITE_KIND.employee ? (
              <Field>
                <FieldLabel htmlFor={ids.title}>{t('invite.title.field')}</FieldLabel>
                <Input
                  id={ids.title}
                  data-field="title"
                  value={draft.title}
                  disabled={locked}
                  onChange={(e) => set({ title: e.target.value })}
                />
              </Field>
            ) : null}
            <Field data-invalid={problemOf(FIELD.startDate) !== null || undefined}>
              <FieldLabel htmlFor={ids.start}>{t('invite.start')}</FieldLabel>
              <Input
                id={ids.start}
                data-field="start-date"
                type="date"
                value={draft.startDate}
                disabled={locked}
                aria-invalid={problemOf(FIELD.startDate) !== null}
                onChange={(e) => set({ startDate: e.target.value })}
              />
              {problemOf(FIELD.startDate) === null ? null : (
                <FieldError data-problem="startDate">{problemOf(FIELD.startDate)}</FieldError>
              )}
            </Field>
            <Field data-invalid={problemOf(FIELD.endDate) !== null || undefined}>
              <FieldLabel htmlFor={ids.end}>{t('invite.end')}</FieldLabel>
              <Input
                id={ids.end}
                data-field="end-date"
                type="date"
                value={draft.endDate}
                disabled={locked}
                aria-invalid={problemOf(FIELD.endDate) !== null}
                onChange={(e) => set({ endDate: e.target.value })}
              />
              {problemOf(FIELD.endDate) === null ? null : (
                <FieldError data-problem="endDate">{problemOf(FIELD.endDate)}</FieldError>
              )}
            </Field>
          </>
        ) : null}

        {draft.kind === INVITE_KIND.employee ? (
          <>
            <FieldSet disabled={locked}>
              <FieldLegend variant="label">{t('invite.classification')}</FieldLegend>
              <RadioGroup
                value={draft.classification}
                onValueChange={(v) => set({ classification: v })}
                data-field="classification"
              >
                {CLASSIFICATIONS.map((c) => (
                  <Field key={c} orientation="horizontal">
                    <RadioGroupItem value={c} id={ids.title + c} disabled={locked} data-classification={c} />
                    <FieldLabel htmlFor={ids.title + c}>{classSays[c]}</FieldLabel>
                  </Field>
                ))}
              </RadioGroup>
            </FieldSet>
            <PayField
              idAsset={ids.asset}
              idAmount={ids.amount}
              asset={draft.asset}
              amount={draft.amount}
              locked={locked}
              field={FIELD.amount}
              assetField={FIELD.asset}
              problem={problemOf(FIELD.amount) ?? problemOf(FIELD.asset)}
              fieldName={t('invite.pay')}
              onAsset={(asset) => set({ asset })}
              onAmount={(amount) => set({ amount })}
            />
          </>
        ) : null}

        {draft.kind === INVITE_KIND.vendor ? (
          <TermsChoice
            terms={draft.terms}
            onTerms={(terms) => set({ terms })}
            idAmount={ids.termsAmount}
            idAsset={ids.termsAsset}
            asset={draft.termsAsset}
            amount={draft.termsAmount}
            locked={locked}
            amountField={FIELD.termsAmount}
            assetField={FIELD.termsAsset}
            problem={problemOf(FIELD.termsAmount) ?? problemOf(FIELD.asset)}
            onAsset={(termsAsset) => set({ termsAsset })}
            onAmount={(termsAmount) => set({ termsAmount })}
          />
        ) : null}

        {signer ? (
          <>
            <RoleChoice
              role={draft.role}
              locked={locked}
              reader={reader}
              idPrefix={ids.title}
              onRole={(role) => set({ role })}
              onLeave={onLeave}
            />
            {reader ? null : (
              <>
                <ScopeChoice idAll={ids.scopeAll} idChosen={ids.scopeChosen} />
                <ThresholdField
                  id={ids.threshold}
                  value={draft.threshold}
                  locked={locked}
                  problem={problemOf(FIELD.threshold)}
                  onValue={(threshold) => set({ threshold })}
                  onSeated={setSeated}
                />
                <SignerApprovals />
              </>
            )}
          </>
        ) : null}
      </FieldGroup>

      {stopped !== null ? (
        <Alert
          data-invite-stopped={stopped.why}
          variant={stopped.keeps || stopped.handedOver ? 'default' : 'destructive'}
        >
          <AlertTitle>{t('invite.stopped.title')}</AlertTitle>
          <AlertDescription>
            {stopped.handedOver && !WORDS_OF_SENT.has(stopped.why) ? t('invite.sent') : whySays[stopped.why]}
          </AlertDescription>
          {stopped.keeps ? (
            <AlertDescription data-invite-closing>
              {draft.kind === INVITE_KIND.signer && stopped.why !== WHY.offerNotRead
                ? t('invite.stopped.closingSigner')
                : t('invite.stopped.closing')}
            </AlertDescription>
          ) : null}
        </Alert>
      ) : null}
      {stopped?.link != null ? <InviteLink link={stopped.link} /> : null}
      {refused === null ? null : <ActRefused why={refused} />}
      {busy ? (
        <p role="status" className="text-muted-foreground" data-invite-working>
          {phase.steps > 0 ? t('invite.working.step', { step: phase.step, steps: phase.steps }) : t('invite.working')}
        </p>
      ) : null}
      {reader ? null : (
        <>
          <p className="text-muted-foreground">{t('invite.walletNote')}</p>
          <div>
            <Button
              type="submit"
              disabled={busy || company === null}
              data-action={held ? 'invite-press-again' : 'send-invite'}
            >
              {held ? t('invite.pressAgain') : t('invite.send')}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

/** The role a signer is invited as: every role the company has, a reader's role saying where read access is given instead. */
function RoleChoice({
  role,
  locked,
  reader,
  idPrefix,
  onRole,
  onLeave
}: {
  role: string;
  locked: boolean;
  reader: boolean;
  idPrefix: string;
  onRole: (r: string) => void;
  onLeave?: () => void;
}) {
  const t = useText();
  const roleSays = useRoleSays();
  const roleDoes = useRoleDoes();
  return (
    <FieldSet disabled={locked}>
      <FieldLegend variant="label">{t('invite.role.label')}</FieldLegend>
      <RadioGroup value={role} onValueChange={onRole} data-field="role">
        {ROLES.map((r) => (
          <Field key={r} orientation="horizontal">
            <RadioGroupItem value={r} id={idPrefix + r} disabled={locked} data-role={r} />
            <FieldContent>
              <FieldLabel htmlFor={idPrefix + r}>{roleSays[r]!}</FieldLabel>
              {roleDoes[r] === undefined ? null : <FieldDescription data-role-says={r}>{roleDoes[r]}</FieldDescription>}
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
      {reader ? (
        <FieldDescription data-invite-reader>
          {t('invite.role.reader')}{' '}
          <PageLink to={PAGE.settingsRoles} onClick={onLeave} data-action="go-roles">
            {t('page.settingsRoles.name')}
          </PageLink>
        </FieldDescription>
      ) : null}
    </FieldSet>
  );
}

/** The vaults a signer may act on: every vault; a chosen set cannot be given yet, and says what to do. */
function ScopeChoice({ idAll, idChosen }: { idAll: string; idChosen: string }) {
  const t = useText();
  return (
    <FieldSet disabled>
      <FieldLegend variant="label">{t('invite.scope.label')}</FieldLegend>
      <RadioGroup value={SCOPE.all} data-field="scope">
        <Field orientation="horizontal">
          <RadioGroupItem value={SCOPE.all} id={idAll} data-scope="all" />
          <FieldLabel htmlFor={idAll}>{t('invite.scope.all')}</FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <RadioGroupItem
            value={SCOPE.chosen}
            id={idChosen}
            disabled
            data-scope="chosen"
            className="disabled:opacity-70"
          />
          <FieldLabel
            htmlFor={idChosen}
            className="opacity-80 peer-disabled:opacity-80 group-data-[disabled=true]/field:opacity-80"
          >
            {t('invite.scope.chosen')}
          </FieldLabel>
        </Field>
      </RadioGroup>
      <FieldDescription data-invite-later="scope">{t('invite.scope.chosen.why')}</FieldDescription>
    </FieldSet>
  );
}

/** The approvals the company will need once the invited signer has a seat: the number it asks for now, or one up to the signers it
 * would then have. Where the seats the chain holds were not read, the number cannot be changed from here. */
function ThresholdField({
  id,
  value,
  locked,
  problem,
  onValue,
  onSeated
}: {
  id: string;
  value: number | null;
  locked: boolean;
  problem: string | null;
  onValue: (v: number | null) => void;
  onSeated: (seated: number | null) => void;
}) {
  const t = useText();
  const { company } = useCompanyRecords();
  const open = company?.of === OPENED.open ? company : null;
  const nowRead = open?.approvalsNeeded;
  const now = nowRead?.of === READ.read ? nowRead.value : null;
  const seatsRead = open?.approvalsForSigners;
  const seated = seatsRead?.of === READ.read ? seatsRead.value.seated : null;
  useEffect(() => {
    onSeated(seated);
  }, [seated, onSeated]);
  const most = seated === null ? null : seated + 1;
  const from = value ?? now ?? 1;
  const canMore = most !== null && from < most;
  const canFewer = most !== null && from > 1;
  const shown =
    value !== null
      ? t('invite.threshold.value', { count: value })
      : now === null
        ? t('invite.threshold.keeps.unknown')
        : t('invite.threshold.keeps', { count: now });
  return (
    <FieldSet disabled={locked} data-invalid={problem !== null || undefined}>
      <FieldLegend variant="label">{t('invite.threshold.label')}</FieldLegend>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked || !canFewer}
          aria-label={t('invite.threshold.fewer')}
          data-action="threshold-fewer"
          onClick={() => onValue(Math.max(from - 1, 1))}
        >
          -
        </Button>
        <span id={id} tabIndex={-1} role="status" className="min-w-32 text-center" data-threshold-value>
          {shown}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked || !canMore}
          aria-label={t('invite.threshold.more')}
          data-action="threshold-more"
          onClick={() => onValue(Math.min(from + 1, most ?? from))}
        >
          +
        </Button>
        {value === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={locked}
            data-action="threshold-keep"
            onClick={() => onValue(null)}
          >
            {t('invite.threshold.keep')}
          </Button>
        )}
      </div>
      <FieldDescription role="status" data-threshold-hint>
        {most === null
          ? t('invite.threshold.unread')
          : value === null || value === now
            ? t('invite.threshold.hint')
            : now === null
              ? t('invite.threshold.changed')
              : value > now
                ? t('invite.threshold.higher', { count: now })
                : t('invite.threshold.lower')}
      </FieldDescription>
      {problem === null ? null : <FieldError data-problem="threshold">{problem}</FieldError>}
    </FieldSet>
  );
}
