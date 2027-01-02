import { SafeIcon } from '@hugeicons/core-free-icons';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { canonical } from 'vaults-core/core/crypto.js';
import {
  Alert,
  AlertDescription,
  Button,
  ComingSoon,
  EmptyState,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  RadioGroup,
  RadioGroupItem,
  Section,
  SectionRow,
  useText
} from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import {
  askedOf,
  choiceOf,
  chooseProver,
  type CompanyProver,
  giveNewVaultSecret,
  HOSTED_PROVERS,
  MINUTES_FOR_ONE_CALL,
  pickOf,
  PROVER_ACTED,
  PROVER_PICK,
  PROVER_STATE,
  PROVER_WHY,
  type ProverActed,
  type ProverSaid,
  type ProverWhy,
  type ProvingService,
  SECRET_ACTED,
  type SecretActed,
  serviceAddressRefusal,
  serviceNamed
} from '../adapters/company-prover.js';
import { OPENED, READ } from '../adapters/reads.js';
import { useSession } from '../session.js';
import { PanelFooter, usePanel } from '../shell/right-panel.js';
import { useCompanyRecords, useCompanyView } from './company-records.js';
import { ActDone, ActOutcome, type ActPhase, ActStopped } from './proposal-act.js';
import { useChosenBySaid, useProverSaid, useServiceSaid } from './proving.js';
import { useVaultCalled } from './vault-names.js';

type Past = Awaited<ReturnType<ProverSaid['before']>>;

const ON_DEVICE: CompanyProver = { prover: PROVER_PICK.device };

/** A choice as Settings says it is in force. */
function useChoiceSaid(): (choice: CompanyProver) => string {
  const t = useText();
  return (choice) => {
    if (choice.prover === 'device') return t('service.prover.inForce.device');
    const { name, at } = serviceNamed(choice);
    return choice.prover === 'own'
      ? t('service.prover.inForce.own', { at: at ?? name })
      : t('service.prover.inForce.hosted', { name, at: at ?? name });
  };
}

function ChosenBy({ seat, you }: { seat: string; you: string | null }) {
  const chosenBy = useChosenBySaid();
  return (
    <span className="text-sm text-muted-foreground" data-prover-chosen-by>
      {chosenBy(seat, you)}
    </span>
  );
}

/** Why a service the company chose is not used. */
function useNotUsedSaid(): (why: NonNullable<ProverSaid['notUsed']>['why']) => string {
  const t = useText();
  return (why) => {
    switch (why) {
      case 'recorded-too-late':
        return t('service.prover.notUsed.late');
      case 'before-a-recovery':
        return t('service.prover.notUsed.recovery');
      case 'before-a-removal':
        return t('service.prover.notUsed.removal');
      case 'over-another-choice':
        return t('service.prover.notUsed.over');
    }
  };
}

function Standing({ said }: { said: ProverSaid }) {
  const t = useText();
  const choiceSaid = useChoiceSaid();
  const serviceSaid = useServiceSaid();
  const whyNotUsed = useNotUsedSaid();
  const { inForce, waiting, notUsed, unread, you } = said;
  if (unread !== null)
    return (
      <SectionRow data-prover-unread>
        <span role="alert">{t('service.prover.unread')}</span>
      </SectionRow>
    );
  return (
    <>
      <SectionRow data-prover-in-force={(inForce?.choice ?? ON_DEVICE).prover}>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-muted-foreground">{t('service.prover.inForce.label')}</span>
          <span className="font-medium">{choiceSaid(inForce?.choice ?? ON_DEVICE)}</span>
          {inForce !== null ? (
            <ChosenBy seat={inForce.seat} you={you} />
          ) : notUsed !== null || waiting !== null ? null : (
            <span className="text-sm text-muted-foreground" data-prover-unchosen>
              {t('service.prover.unchosen')}
            </span>
          )}
        </div>
      </SectionRow>
      {waiting === null ? null : (
        <SectionRow data-prover-waiting={waiting.choice.prover}>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-muted-foreground">{t('service.prover.waiting.label')}</span>
            <span className="font-medium">{choiceSaid(waiting.choice)}</span>
            <ChosenBy seat={waiting.seat} you={you} />
            <span className="text-sm">
              {waiting.choice.prover === 'device'
                ? t('service.prover.waiting.device')
                : t('service.prover.waiting.service')}
            </span>
          </div>
        </SectionRow>
      )}
      {notUsed === null ? null : (
        <SectionRow data-prover-not-used={notUsed.why}>
          <span>
            {t('service.prover.notUsed', { service: serviceSaid(notUsed.choice), why: whyNotUsed(notUsed.why) })}
          </span>
        </SectionRow>
      )}
    </>
  );
}

/** The services used before and not in force now, read where the choice was read. */
function usePast(said: ProverSaid | undefined): Past | null {
  const [past, setPast] = useState<{ readonly of: ProverSaid; readonly past: Past } | null>(null);
  const asked = said !== undefined && said.unread === null ? said : null;
  useEffect(() => {
    if (asked === null) return undefined;
    let alive = true;
    void asked.before().then((found) => {
      if (alive) setPast({ of: asked, past: found });
    });
    return () => {
      alive = false;
    };
  }, [asked]);
  return past !== null && past.of === asked ? past.past : null;
}

function Before({ past }: { past: Past }) {
  const t = useText();
  const panel = usePanel();
  const serviceSaid = useServiceSaid();
  const secret = (): void => panel.open({ title: t('service.prover.secret.button'), body: <NewSecretPanel /> });
  const row = (key: string, words: ReactNode) => (
    <SectionRow
      key={key}
      data-prover-before
      actions={
        <Button type="button" size="sm" variant="outline" data-action="give-new-secret" onClick={secret}>
          {t('service.prover.secret.button')}
        </Button>
      }
    >
      <span>{words}</span>
    </SectionRow>
  );
  return (
    <>
      {past.servedBefore.map((s: ProvingService) =>
        row(canonical(s), t('service.prover.before', { service: serviceSaid(s) }))
      )}
      {past.earlierUnread ? row(t('service.prover.before.unread'), t('service.prover.before.unread')) : null}
    </>
  );
}

/** Settings' section saying where the company's payments are proved; an admin changes it in the side panel. */
export function CompanyProverSection() {
  const t = useText();
  const panel = usePanel();
  const said = useProverSaid();
  const past = usePast(said);
  if (said === undefined) return null;
  const change = (): void => panel.open({ title: t('service.prover.form.title'), body: <ChangeProverPanel /> });
  return (
    <Section
      title={t('service.prover.title')}
      description={t('service.prover.description')}
      list={false}
      data-company-prover
      actions={
        said.mayChoose === true && said.mayFile ? (
          <Button type="button" variant="outline" data-action="change-prover" onClick={change}>
            {t('service.prover.change')}
          </Button>
        ) : undefined
      }
    >
      <Standing said={said} />
      {past === null ? null : <Before past={past} />}
      {said.mayChoose !== false ? null : (
        <SectionRow>
          <span className="text-muted-foreground" data-prover-admin-only>
            {t('service.prover.adminOnly')}
          </span>
        </SectionRow>
      )}
    </Section>
  );
}

/** The four lines under a choice in the list, always shown. */
function Lines({ rows }: { rows: readonly (readonly [string, string])[] }) {
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground" data-prover-lines>
      {rows.map(([label, words]) => (
        <p key={label}>
          <span className="font-medium">{label}: </span>
          {words}
        </p>
      ))}
    </div>
  );
}

interface Option {
  readonly pick: string;
  readonly name: string;
  readonly offered: boolean;
  readonly rows: readonly (readonly [string, string])[];
}

function useOptions(): readonly Option[] {
  const t = useText();
  const labels = [t('service.prover.label.proved'), t('service.prover.label.private'), t('service.prover.label.sees')];
  const four = (last: string, words: readonly string[]): Option['rows'] =>
    [...labels, last].map((label, i) => [label, words[i]!] as const);
  const cannot = t('service.prover.label.cannot');
  const own = [t('service.prover.own.private'), t('service.prover.own.sees'), t('service.prover.own.cannot')];
  return [
    {
      pick: PROVER_PICK.device,
      name: t('service.prover.form.device'),
      offered: true,
      rows: four(t('service.prover.label.still'), [
        t('service.prover.device.proved'),
        t('service.prover.device.private'),
        t('service.prover.device.sees'),
        t('service.prover.device.cannot')
      ])
    },
    {
      pick: PROVER_PICK.own,
      name: t('service.prover.form.own'),
      offered: true,
      rows: four(cannot, [t('service.prover.own.proved'), ...own])
    },
    ...HOSTED_PROVERS.map(({ id, name }): Option => {
      const offered = serviceNamed({ prover: 'hosted', id }).at !== null;
      const hosted = [
        t('service.prover.hosted.private'),
        t('service.prover.hosted.sees'),
        t('service.prover.hosted.cannot')
      ];
      return {
        pick: id,
        name: t('service.prover.form.hosted', { name }),
        offered,
        rows: four(cannot, [t('service.prover.hosted.proved', { name }), ...(offered ? own : hosted)])
      };
    })
  ];
}

/** The list of places; `own` is drawn inside the company's own server's choice. */
function Choices(props: { pick: string; busy: boolean; own: ReactNode; onPick: (pick: string) => void }) {
  const { pick, busy, own, onPick } = props;
  const t = useText();
  const options = useOptions();
  const ids = useId();
  return (
    <FieldSet disabled={busy}>
      <FieldLegend variant="label">{t('service.prover.form.legend')}</FieldLegend>
      <RadioGroup value={pick} onValueChange={onPick} data-field="prover-choice">
        {options.map((o) => (
          <Field key={o.pick} orientation="horizontal">
            <RadioGroupItem value={o.pick} id={ids + o.pick} disabled={busy || !o.offered} data-choice={o.pick} />
            <FieldContent>
              <span className="flex items-center gap-2">
                <FieldLabel htmlFor={ids + o.pick}>{o.name}</FieldLabel>
                {o.offered ? null : <ComingSoon explanation={t('service.prover.form.hosted.soon')} />}
              </span>
              <Lines rows={o.rows} />
              {o.pick === PROVER_PICK.own ? own : null}
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
    </FieldSet>
  );
}

function Address({ at, wrong, busy, onAt }: { at: string; wrong: boolean; busy: boolean; onAt: (at: string) => void }) {
  const t = useText();
  const id = useId();
  return (
    <Field data-invalid={wrong || undefined}>
      <FieldLabel htmlFor={id}>{t('service.prover.address.label')}</FieldLabel>
      <Input
        id={id}
        dir="ltr"
        value={at}
        disabled={busy}
        aria-invalid={wrong}
        data-field="prover-address"
        onChange={(e) => onAt(e.target.value)}
      />
      <FieldDescription>{t('service.prover.address.hint')}</FieldDescription>
      {wrong ? <FieldError data-problem="prover-address">{t('service.prover.address.wrong')}</FieldError> : null}
    </Field>
  );
}

function useWhySaid(): Record<ProverWhy, string> {
  const t = useText();
  return {
    [PROVER_WHY.anotherFirst]: t('service.prover.why.anotherFirst'),
    [PROVER_WHY.anotherRecorded]: t('service.prover.why.anotherRecorded'),
    [PROVER_WHY.notAnswering]: t('service.prover.why.notAnswering'),
    [PROVER_WHY.tooLate]: t('service.prover.why.tooLate'),
    [PROVER_WHY.notAdmin]: t('service.prover.why.notAdmin'),
    [PROVER_WHY.unread]: t('service.prover.why.unread'),
    [PROVER_WHY.keyBeingChanged]: t('service.prover.why.keyBeingChanged'),
    [PROVER_WHY.stopped]: t('service.prover.why.stopped'),
    [PROVER_WHY.other]: t('service.prover.why.other')
  };
}

function ChoiceOutcome({ phase, acted, device }: { phase: ActPhase; acted: ProverActed | null; device: boolean }) {
  const t = useText();
  const why = useWhySaid();
  const said = acted?.of === PROVER_ACTED.said ? acted.state : null;
  return (
    <ActOutcome phase={phase} refused={acted?.of === PROVER_ACTED.refused ? acted.why : null}>
      {said === null ? null : (
        <ActDone data-prover-done={said}>
          {said === PROVER_STATE.inForce
            ? device
              ? t('service.prover.done.device')
              : t('service.prover.done.inForce')
            : said === PROVER_STATE.notRecorded
              ? t('service.prover.done.notRecorded')
              : t('service.prover.done.unread')}
        </ActDone>
      )}
      {acted?.of !== PROVER_ACTED.stopped ? null : (
        <ActStopped calm={false} data-prover-stopped={acted.why}>
          <AlertDescription>{why[acted.why]}</AlertDescription>
        </ActStopped>
      )}
    </ActOutcome>
  );
}

/** The press, tied to the form, with why it is off and what it does; `children` is what came of it. */
function Press(props: { form: string; pick: string; off: boolean; whyOff: string | null; children: ReactNode }) {
  const t = useText();
  const { form, pick, off, whyOff, children } = props;
  const id = useId();
  return (
    <PanelFooter>
      <div className="flex flex-col gap-2 text-sm">
        <div>
          <Button type="submit" form={form} disabled={off} aria-describedby={id} data-action="choose-prover">
            {t('service.prover.press')}
          </Button>
        </div>
        {whyOff === null ? null : (
          <p id={id} data-why-off>
            {whyOff}
          </p>
        )}
        <p className="text-muted-foreground">
          {pick === 'device' ? t('service.prover.press.note.device') : t('service.prover.press.note')}
        </p>
        {children}
      </div>
    </PanelFooter>
  );
}

/** The list of places a payment can be proved, and the press that asks the wallet for one. */
function ChangeProverPanel() {
  const t = useText();
  const form = useId();
  const { person } = useSession();
  const view = useCompanyView();
  const { reload } = useCompanyRecords();
  const said = useProverSaid();
  const current = said?.waiting?.choice ?? said?.inForce?.choice ?? ON_DEVICE;
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const [phase, setPhase] = useState<ActPhase>(null);
  const [acted, setActed] = useState<{ readonly ended: ProverActed; readonly device: boolean } | null>(null);
  const pick = picked ?? pickOf(current);
  const at = typed ?? (current.prover === 'own' ? current.at : '');
  const asked = askedOf(pick, at.trim());
  const busy = phase !== null;
  /*
   * Nothing counts as already chosen when the choice was not read, or when a waiting service's time to be recorded had
   * passed as the panel opened.
   */
  const until = said?.waiting?.until ?? null;
  const standing = said?.unread === null && (until === null || openedAt <= until);
  const same = standing && canonical(choiceOf(asked)) === canonical(current);
  const wrong = tried && pick === 'own' && serviceAddressRefusal(at.trim()) !== null;
  const unfilled = pick === 'own' && at.trim() === '';
  const off = busy || view === null || same || unfilled;
  const whyOff = busy
    ? null
    : unfilled
      ? t('service.prover.press.noAddress')
      : same
        ? t('service.prover.press.same')
        : null;

  const choose = async (): Promise<void> => {
    if (view === null || off) return;
    setTried(true);
    if (asked.prover === 'own' && serviceAddressRefusal(asked.at) !== null) return;
    setActed(null);
    setPhase({ step: 0, steps: 0 });
    const ended = await chooseProver(person.id, view, asked, (step, steps) => setPhase({ step, steps }));
    setPhase(null);
    setActed({ ended, device: asked.prover === 'device' });
    if (ended.of !== PROVER_ACTED.refused) reload();
  };

  return (
    <form
      id={form}
      className="flex flex-col gap-4 text-sm"
      data-action="change-prover-panel"
      onSubmit={(e) => {
        e.preventDefault();
        void choose();
      }}
    >
      <Choices
        pick={pick}
        busy={busy}
        onPick={setPicked}
        own={pick === 'own' ? <Address at={at} wrong={wrong} busy={busy} onAt={setTyped} /> : null}
      />
      <Press form={form} pick={pick} off={off} whyOff={whyOff}>
        <ChoiceOutcome phase={phase} acted={acted?.ended ?? null} device={acted?.device ?? false} />
      </Press>
    </form>
  );
}

/** How many approvals and transactions a vault's new secret takes, and for how long the vault pays nobody. */
function SecretCost() {
  const t = useText();
  const { company } = useCompanyRecords();
  const open = company?.of === OPENED.open ? company : null;
  const approvals = open?.approvalsNeeded.of === READ.read ? open.approvalsNeeded.value : null;
  const signers = open?.approvalsForSigners;
  const seated = signers?.of === READ.read ? signers.value.seated : null;
  return (
    <p data-secret-cost>
      {approvals === null || seated === null
        ? t('service.prover.secret.uncounted')
        : t('service.prover.secret.says', {
            count: approvals,
            transactions: approvals + seated + 1,
            minutes: (seated + 1) * MINUTES_FOR_ONE_CALL
          })}
    </p>
  );
}

function SecretEnd({ acted, vault, retired }: { acted: SecretActed; vault: string; retired: boolean }) {
  const t = useText();
  if (acted.of === SECRET_ACTED.refused) return <ActRefused why={acted.why} />;
  const says = {
    [SECRET_ACTED.secret]: t('service.prover.secret.done', { vault }),
    [SECRET_ACTED.raised]: t('service.prover.secret.raised', { vault }),
    [SECRET_ACTED.open]: t('service.prover.secret.open', { vault }),
    [SECRET_ACTED.unfinished]: retired
      ? t('service.prover.secret.unfinished.retired', { vault })
      : t('service.prover.secret.unfinished', { vault })
  };
  return (
    <Alert data-secret-end={acted.of}>
      <AlertDescription>{says[acted.of]}</AlertDescription>
    </Alert>
  );
}

/** The company's vaults, retired ones too as they may hold money, each with its own press: one vault a press. */
function NewSecretPanel() {
  const t = useText();
  const { person } = useSession();
  const view = useCompanyView();
  const { company, reload } = useCompanyRecords();
  const called = useVaultCalled();
  const [phase, setPhase] = useState<ActPhase>(null);
  const [acted, setActed] = useState<{
    readonly ended: SecretActed;
    readonly vault: string;
    readonly retired: boolean;
  } | null>(null);
  const vaults = company?.of === OPENED.open ? company.vaults : null;
  const rows = vaults?.of === READ.read ? vaults.value : [];
  const named = rows.flatMap((v, i) => {
    if (v.adopted !== true && v.retired !== true) return [];
    const name = called(v.vault) ?? t('vaults.tile.name', { number: i + 1 });
    const retired = v.retired === true;
    return [{ vault: v.vault, retired, name: retired ? t('service.prover.secret.retired', { vault: name }) : name }];
  });

  const give = async ({ vault, name, retired }: (typeof named)[number]): Promise<void> => {
    if (view === null || phase !== null) return;
    setActed(null);
    setPhase({ step: 0, steps: 0 });
    const ended = await giveNewVaultSecret(person.id, view, vault, (step, steps) => setPhase({ step, steps }));
    setPhase(null);
    setActed({ ended, vault: name, retired });
    if (ended.of !== SECRET_ACTED.refused) reload();
  };

  return (
    <div className="flex flex-col gap-4 text-sm" data-action="new-secret-panel">
      <SecretCost />
      {vaults !== null && vaults.of !== READ.read ? <p>{t('service.prover.secret.unread')}</p> : null}
      {vaults?.of === READ.read && named.length === 0 ? (
        <EmptyState icon={SafeIcon}>{t('service.prover.secret.none')}</EmptyState>
      ) : null}
      {named.map((row) => (
        <div key={row.vault} className="flex items-center justify-between gap-2" data-secret-vault={row.vault}>
          <span className="font-medium">{row.name}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={phase !== null || view === null}
            data-action="new-secret"
            onClick={() => void give(row)}
          >
            {t('service.prover.secret.press')}
          </Button>
        </div>
      ))}
      <ActOutcome phase={phase}>
        {acted === null ? null : <SecretEnd acted={acted.ended} vault={acted.vault} retired={acted.retired} />}
      </ActOutcome>
    </div>
  );
}
