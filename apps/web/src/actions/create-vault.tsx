import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Alert, AlertDescription, Button, ConfirmInYourAccount, Input, Label, Textarea, useText } from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import {
  adoptAgain,
  createVault,
  CREATING,
  type Creating,
  finishStarting,
  giveYourVaultKeys,
  openYourKeys,
  pressingAgainCanClear,
  type Readiness,
  readVaultReadiness,
  READY,
  SAID,
  type SaidCode,
  STARTING,
  type StartStopped,
  STOPPED,
  type VaultCreated
} from '../adapters/create-vault.js';
import { HANDOVER, type Handover, readHandover } from '../adapters/handover-state.js';
import { ACTED, type ActRefusal } from '../adapters/refusals.js';
import { stageTimeNoter, VAULT_USUAL_SECONDS } from '../adapters/usual-times.js';
import { PAGE } from '../pages.js';
import { useCompanyView } from '../records/company-records.js';
import { PageLink } from '../router.js';
import { useSession } from '../session.js';
import { useCreationFact } from '../setup/standing.js';
import { STEP, type StepProps } from '../setup/step-ids.js';
import { usePanel } from '../shell/right-panel.js';
import { secondsSince, StageProgress, useStageSince, useTicker } from '../stage-progress.js';

/** What resolves a set-up that stopped before its secret was approved, in the person's own words. */
function useStoppedSays(): (owed: Extract<VaultCreated, { of: typeof STARTING.owed }>) => string {
  const t = useText();
  const says: Record<StartStopped, string> = {
    [STOPPED.wallet]: t('createVault.stopped.wallet'),
    [STOPPED.walletAsk]: t('createVault.stopped.walletAsk'),
    [STOPPED.directory]: t('createVault.stopped.directory'),
    [STOPPED.signers]: t('createVault.stopped.signers'),
    [STOPPED.mismatch]: t('createVault.stopped.mismatch'),
    [STOPPED.tooFewApprovers]: t('createVault.stopped.tooFewApprovers'),
    [STOPPED.readersCannotOpen]: t('createVault.stopped.readersCannotOpen'),
    [STOPPED.anotherSecret]: t('createVault.stopped.anotherSecret'),
    [STOPPED.readBackOnly]: t('createVault.stopped.readBackOnly'),
    [STOPPED.earlierVault]: t('createVault.stopped.earlierVault'),
    [STOPPED.othersNotRead]: t('createVault.stopped.othersNotRead')
  };
  return ({ stopped, vault, called, unfinished, unseen }) => {
    if (stopped === undefined) return unseen === true ? t('createVault.startOwed.unseen') : t('createVault.startOwed');
    const said =
      stopped === STOPPED.earlierVault && called !== undefined
        ? t('createVault.stopped.earlierVaultNamed', { name: called })
        : says[stopped];
    return unfinished === undefined
      ? said
      : t('createVault.stopped.moreUnfinished', { said, count: unfinished, end: vault.slice(-6) });
  };
}

/* Every stage of creating a vault has its usual time, or null, in the usual times. */
VAULT_USUAL_SECONDS satisfies Record<Creating, number | null>;

/** What the person is being asked to confirm, if anything: creating a vault, or carrying on setting up the one named. */
const ASKING = { create: 'create', start: 'start' } as const;
type Asking =
  { of: typeof ASKING.create; beside?: string } | { of: typeof ASKING.start; vault: string; ownName?: true };

/** What each thing a press left out of the company's records is said as, in the person's words. */
function useSaidSays(): Record<SaidCode, string> {
  const t = useText();
  return {
    [SAID.proposalNotWrittenDown]: t('createVault.said.proposalNotWrittenDown'),
    [SAID.nameNotFiled]: t('createVault.said.nameNotFiled'),
    [SAID.nameGivenBefore]: t('createVault.said.nameGivenBefore'),
    [SAID.notListed]: t('createVault.said.notListed'),
    [SAID.carriedOn]: t('createVault.said.carriedOn')
  };
}

/** The four things the read of who holds the company can say after a vault is created, other than that its super admins hold it. */
const HELD_NOTICE: Record<
  Handover['of'],
  Extract<Handover['of'], 'change-owed' | 'held-by-other-keys' | 'unreadable' | 'unreachable'> | null
> = {
  [HANDOVER.held]: null,
  [HANDOVER.changeOwed]: HANDOVER.changeOwed,
  [HANDOVER.heldByOtherKeys]: HANDOVER.heldByOtherKeys,
  [HANDOVER.unreadable]: HANDOVER.unreadable,
  [HANDOVER.notOnChain]: HANDOVER.unreadable,
  [HANDOVER.unreachable]: HANDOVER.unreachable,
  [HANDOVER.notSignedIn]: HANDOVER.unreachable,
  [HANDOVER.anotherPerson]: HANDOVER.unreachable
};

/**
 * What the read of who holds the company says once a vault is created and it did not come to "held".
 * A change owed leads to the signers page and closes the panel this is drawn in.
 */
function HeldNotice({ of }: { of: NonNullable<(typeof HELD_NOTICE)[Handover['of']]> }) {
  const t = useText();
  const panel = usePanel();
  const says: Record<typeof of, string> = {
    [HANDOVER.changeOwed]: t('createVault.held.changeOwed'),
    [HANDOVER.heldByOtherKeys]: t('createVault.held.byOtherKeys'),
    [HANDOVER.unreadable]: t('createVault.held.unreadable'),
    [HANDOVER.unreachable]: t('createVault.held.unreachable')
  };
  return (
    <Alert data-held-notice={of}>
      <AlertDescription>{says[of]}</AlertDescription>
      {of === HANDOVER.changeOwed ? (
        <div>
          <Button asChild variant="outline">
            <PageLink to={PAGE.settingsSigners} onClick={panel.close} data-action="go-signers">
              {t('createVault.held.goSigners')}
            </PageLink>
          </Button>
        </div>
      ) : null}
    </Alert>
  );
}

/**
 * What resolves a stopped set-up: finish setting it up, or for an earlier vault found unfinished, make the new one as well.
 * Offered nothing where pressing again would stop the same way (signers' keys that do not match).
 */
function StopResolvedBy({
  result,
  disabled,
  ask
}: {
  result: Extract<VaultCreated, { of: typeof STARTING.owed | typeof STARTING.awaiting }>;
  disabled: boolean;
  ask: (a: Asking) => void;
}) {
  const t = useText();
  const stopped = result.of === STARTING.owed ? result.stopped : undefined;
  if (!pressingAgainCanClear(stopped)) return null;
  const earlier = stopped === STOPPED.earlierVault;
  const notRead = stopped === STOPPED.othersNotRead;
  return (
    <div className="flex flex-wrap gap-3">
      {notRead ? null : (
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => ask({ of: ASKING.start, vault: result.vault, ...(earlier ? { ownName: true as const } : {}) })}
          data-action="finish-start"
        >
          {t('createVault.finishStart')}
        </Button>
      )}
      {earlier || notRead ? (
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => ask({ of: ASKING.create, beside: result.vault })}
          data-action="make-as-well"
        >
          {notRead ? t('createVault.makeAllTheSame') : t('createVault.makeAsWell')}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Creates a vault in the person's wallet, or with `starting` carries on setting up that vault (with `retired`, adopting it again).
 * Shown by the setup wizard's vault step and in the panel the Vaults page and a vault's page open.
 */
/** Whether a vault can be created in the company `view` shows, read again when the view changes and on `read`. */
function useVaultReadiness(
  personId: string,
  view: ReturnType<typeof useCompanyView>
): readonly [Readiness | null, () => Promise<void>] {
  const [ready, setReady] = useState<Readiness | null>(null);
  /* No view, no readiness: dropped while drawing, so the page never shows a read of a company it no longer has. */
  if (view === null && ready !== null) setReady(null);
  const readNow = useCallback(() => (view === null ? null : readVaultReadiness(personId, view)), [personId, view]);
  useEffect(() => {
    const pending = readNow();
    if (pending === null) return undefined;
    let alive = true;
    void pending.then((r) => {
      if (alive) setReady(r);
    });
    return () => {
      alive = false;
    };
  }, [readNow]);
  const read = async (): Promise<void> => {
    const r = await readNow();
    if (r !== null) setReady(r);
  };
  return [ready, read];
}

/** Notes how long each stage of a creation took on this device, and nothing once the panel is left. */
function useStageTimeNoted(stage: Creating | null, since: number): void {
  const noteStageTime = useRef(stageTimeNoter());
  const timedStage = stage === null || stage === CREATING.done ? null : stage;
  useEffect(() => {
    noteStageTime.current(
      timedStage === null ? null : [timedStage],
      since,
      timedStage === null ? null : VAULT_USUAL_SECONDS[timedStage]
    );
  }, [timedStage, since]);
  useEffect(
    () => () => {
      noteStageTime.current(null, 0, null);
    },
    []
  );
}

export function CreateVault({
  leadTo,
  onChanged,
  starting,
  retired
}: StepProps & { starting?: string; retired?: string }) {
  const t = useText(),
    view = useCompanyView();
  const stoppedSays = useStoppedSays();
  const { person, company } = useSession();
  const saidSays = useSaidSays();
  const nameId = useId();
  const descriptionId = useId();
  const whyId = useId();
  const { creation, reread } = useCreationFact(company);
  const [ready, read] = useVaultReadiness(person.id, view);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [opening, setOpening] = useState<ActRefusal | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [stage, setStage] = useState<Creating | null>(null);
  const [result, setResult] = useState<VaultCreated | null>(null);
  /* What the read of who holds the company said once a vault was created; the notice under the outcome is shown for any read but "held". */
  const [held, setHeld] = useState<Handover['of'] | null>(null);
  /* Whether this person's vault keys were just given here, or why not. */
  const [gave, setGave] = useState<typeof ACTED.done | ActRefusal | null>(null);
  /* The vault being carried on that has no name this device can read: its name and description are asked before it is. */
  const [nameOwed, setNameOwed] = useState<string | null>(null);
  /* The vault whose name has been read: the confirm to carry a vault on waits for it. */
  const [nameReadFor, setNameReadFor] = useState<string | null>(null);
  /* The vault being carried on whose name could not be read here. */
  const [nameUnreadFor, setNameUnreadFor] = useState<string | null>(null);

  /* Asked to carry on setting up one vault, from this signer's own device: asked once, once the company has been read. */
  const askedToStart = useRef<string | null>(null);
  useEffect(() => {
    if (starting === undefined || ready === null || asking !== null || askedToStart.current === starting) return;
    askedToStart.current = starting;
    setAsking({ of: ASKING.start, vault: starting });
  }, [starting, ready, asking]);

  /*
   * A vault asked to be carried on is read for its name; with none filed, the name is asked again and handed to the set
   * up. A name that could not be read is said so, and no name is asked over one that may be filed.
   */
  useEffect(() => {
    if (asking?.of !== ASKING.start || view === null) return undefined;
    let alive = true;
    const vault = asking.vault;
    void import('../adapters/company-vaults-read.js')
      .then(async ({ readVaultName, NAME_NOT_READ }) => ({
        filed: await readVaultName(person.id, view, vault, NAME_NOT_READ),
        unread: NAME_NOT_READ
      }))
      .then(({ filed, unread }) => {
        if (alive) {
          setNameOwed(filed === null ? vault : null);
          setNameUnreadFor(filed === unread ? vault : null);
          setNameReadFor(vault);
        }
      });
    return () => {
      alive = false;
    };
  }, [asking, person.id, view]);

  const busy = stage !== null;
  const typed = { name: name.trim(), description: description.trim() };
  const nameGiven = (vault: string, own?: boolean) =>
    own !== true && nameOwed === vault && typed.name !== '' ? typed : undefined;
  const act = async (asked: Asking): Promise<void> => {
    if (view === null) return;
    setAsking(null);
    setResult(null);
    setStage(CREATING.checking);
    const r =
      asked.of === ASKING.create
        ? await createVault(person.id, view, setStage, typed, asked.beside)
        : retired !== undefined
          ? await adoptAgain(person.id, view, asked.vault, retired, setStage)
          : await finishStarting(person.id, view, asked.vault, setStage, nameGiven(asked.vault, asked.ownName));
    const handover = r.of === ACTED.done ? await readHandover(person.id, view) : null;
    /* Any read of who holds the company but "held" is said under the outcome: a vault created does not make the company's account held. */
    setHeld(handover === null ? null : handover.of);
    setResult(r);
    setStage(null);
    await read();
    onChanged();
  };

  const openKeys = async (): Promise<void> => {
    setOpening(null);
    const r = await openYourKeys(person.id);
    setOpening(r.of === ACTED.refused ? r.why : null);
    await Promise.all([read(), reread()]);
  };

  const giveKeys = async (): Promise<void> => {
    if (view === null) return;
    setGave(null);
    const r = await giveYourVaultKeys(person.id, view);
    setGave(r.of === ACTED.refused ? r.why : ACTED.done);
    await read();
    onChanged();
  };

  /* Not finished: the creation read is in and does not confirm it. Keys not open on a company the service reads as finished are the keys' reason, not this one. */
  const unfinished =
    creation !== null &&
    !creation.confirmedFinished &&
    !(creation.standing === 'finished' && ready?.of === READY.locked);
  const named = name.trim() !== '';
  /* A vault the wallet made earlier keeps the name it was given then, which the wallet files: the one typed here is another's. */
  const askingTheName = asking?.of === ASKING.start && asking.ownName !== true && nameOwed === asking.vault;
  /* Creating a vault gives this person's own vault keys first, in the same action, so their keys still to give do not hold it back. */
  /* Keys not open here hold nothing back either: the action in the wallet reads them itself and checks the vault can be created. */
  const canCreate =
    company !== null &&
    creation !== null &&
    !unfinished &&
    (ready?.of === READY.ready || ready?.of === READY.yoursMissing || ready?.of === READY.locked) &&
    named &&
    !busy;
  const why =
    company === null
      ? t('createVault.why.noCompany')
      : ready === null || creation === null
        ? t('createVault.why.reading')
        : unfinished
          ? t('createVault.why.notFinished')
          : ready.of === READY.yoursMissing && !named
            ? t('createVault.why.yoursMissing')
            : ready.of === READY.rosterRefused
              ? t('createVault.why.rosterRefused')
              : ready.of === READY.notOnChain
                ? t('createVault.why.notOnChain')
                : ready.of === READY.locked && !named
                  ? t('createVault.why.locked')
                  : !named
                    ? t('createVault.why.nameFirst')
                    : null;
  const now = useTicker();
  const stageSince = useStageSince(now, stage ?? null);
  useStageTimeNoted(stage, stageSince);
  const STAGE_SAYS: Record<Creating, string> = {
    [CREATING.checking]: t('createVault.stage.checking'),
    [CREATING.building]: t('createVault.stage.building'),
    [CREATING.done]: t('createVault.stage.done')
  };

  return (
    <div className="flex max-w-xl flex-col gap-4" data-action="create-vault" data-state={ready?.of ?? undefined}>
      <p className="text-sm text-muted-foreground">{t('createVault.what')}</p>
      <div className="flex flex-col gap-2">
        <Label htmlFor={nameId}>{t('createVault.nameLabel')}</Label>
        <Input
          id={nameId}
          data-field="vault-name"
          value={name}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
          disabled={busy || (asking !== null && !askingTheName)}
        />
        <p className="text-xs text-muted-foreground">{t('createVault.nameHint')}</p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={descriptionId}>{t('createVault.descriptionLabel')}</Label>
        <Textarea
          id={descriptionId}
          data-field="vault-description"
          value={description}
          maxLength={1000}
          onChange={(e) => setDescription(e.target.value)}
          disabled={busy || (asking !== null && !askingTheName)}
        />
        <p className="text-xs text-muted-foreground">{t('createVault.descriptionHint')}</p>
      </div>
      {why === null ? null : (
        <p id={whyId} className="text-sm" data-why={ready?.of ?? 'no-company'}>
          {why}
        </p>
      )}
      {ready?.of === ACTED.refused ? <ActRefused why={ready.why} /> : null}

      {asking === null ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={!canCreate || busy}
            aria-describedby={!canCreate && why !== null ? whyId : undefined}
            onClick={() => setAsking({ of: ASKING.create })}
            data-action="create-vault-now"
          >
            {t('vaults.create')}
          </Button>
          {company === null ? (
            <Button variant="outline" onClick={() => leadTo(STEP.createCompany)} data-lead-to={STEP.createCompany}>
              {t('createVault.goCreateCompany')}
            </Button>
          ) : null}
          {unfinished ? (
            <Button
              variant="outline"
              className="h-auto whitespace-normal text-start"
              onClick={() => leadTo(STEP.finishCompany)}
              data-lead-to={STEP.finishCompany}
            >
              {t('setup.blocked.go', { step: t('setup.step.finishCompany.name') })}
            </Button>
          ) : null}
          {ready?.of === READY.yoursMissing ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                void giveKeys();
              }}
              data-action="give-vault-keys"
            >
              {t('createVault.goGiveKeys')}
            </Button>
          ) : null}
          {ready?.of === READY.locked ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                void openKeys();
              }}
              data-action="open-with-your-account"
            >
              {t('records.locked.open')}
            </Button>
          ) : null}
          {ready?.of === READY.rosterRefused || ready?.of === READY.notOnChain || ready?.of === ACTED.refused ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                void read();
              }}
              data-action="read-again"
            >
              {t('createVault.readAgain')}
            </Button>
          ) : null}
        </div>
      ) : asking.of === ASKING.start && asking.ownName !== true && nameReadFor !== asking.vault ? null : asking.of ===
          ASKING.start &&
        asking.ownName !== true &&
        nameUnreadFor === asking.vault ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm" data-name-unread>
            {t('createVault.resume.nameUnread')}
          </p>
          <Button variant="outline" onClick={() => setAsking(null)}>
            {t('kit.confirm.cancel')}
          </Button>
        </div>
      ) : askingTheName && !named ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm" data-name-again>
            {t('createVault.resume.nameAgain')}
          </p>
          <Button variant="outline" onClick={() => setAsking(null)}>
            {t('kit.confirm.cancel')}
          </Button>
        </div>
      ) : (
        <ConfirmInYourAccount
          summary={asking.of === ASKING.create ? t('createVault.confirm') : t('createVault.confirmStart')}
          busy={busy}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            void act(asking);
          }}
        />
      )}
      {stage === null ? null : (
        <p className="text-sm" role="status" data-stage={stage}>
          {STAGE_SAYS[stage]}
        </p>
      )}
      {stage === null || stage === CREATING.done ? null : (
        <StageProgress
          stage={stage}
          elapsedSeconds={secondsSince(now, stageSince)}
          usualSeconds={VAULT_USUAL_SECONDS[stage]}
        />
      )}
      <div className="flex flex-col gap-4" role="status" data-outcome>
        {result?.of === ACTED.done ? (
          <>
            <p className="text-sm" data-created={result.vault}>
              {t('createVault.done')}
            </p>
            {held === null || HELD_NOTICE[held] === null ? null : <HeldNotice of={HELD_NOTICE[held]} />}
          </>
        ) : null}
        {result?.of === ACTED.done || result?.of === STARTING.awaiting ? (
          result.said === undefined ? null : (
            <div className="flex flex-col gap-1" data-said>
              {result.said.map((code) => (
                <p key={code} className="text-sm" data-said-code={code}>
                  {saidSays[code]}
                </p>
              ))}
            </div>
          )
        ) : null}
        {result?.of === STARTING.awaiting || result?.of === STARTING.owed ? (
          <div
            className="flex flex-col gap-2"
            data-result={result.of}
            data-round={result.of === STARTING.awaiting ? result.round : undefined}
            data-stopped={result.of === STARTING.owed ? result.stopped : undefined}
          >
            <p className="text-sm" data-says>
              {result.of === STARTING.owed
                ? stoppedSays(result)
                : result.round === 'adoption'
                  ? t('createVault.awaiting.adoption', { approvals: result.approvals, needed: result.needed })
                  : t('createVault.awaiting.firstSecret', { approvals: result.approvals, needed: result.needed })}
            </p>
            <StopResolvedBy result={result} disabled={busy || asking !== null} ask={setAsking} />
          </div>
        ) : null}
      </div>
      {gave === ACTED.done ? (
        <p className="text-sm" data-gave-keys>
          {t('createVault.keysGiven')}
        </p>
      ) : null}
      {gave === null || gave === ACTED.done ? null : <ActRefused why={gave} />}
      {opening === null ? null : <ActRefused why={opening} />}
      {result?.of === ACTED.refused ? <ActRefused why={result.why} /> : null}
    </div>
  );
}
