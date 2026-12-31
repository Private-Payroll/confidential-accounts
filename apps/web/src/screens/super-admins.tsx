import { readAccountAddress, readCompanyLabel } from 'midnight-identity/profile/company-label';
import { useEffect, useId, useState } from 'react';
import {
  Alert,
  AlertDescription,
  Button,
  CopyText,
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  PageHeader,
  Section,
  SectionRow,
  Textarea,
  useText
} from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import { ChangeWent } from '../actions/change-went.js';
import { CommitteeChange } from '../actions/committee-change.js';
import { SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER } from '../adapters/one-key.js';
import { READ } from '../adapters/reads.js';
import { ACTED } from '../adapters/refusals.js';
import type { SuperAdminReach } from '../adapters/super-admin-doors.js';
import {
  approveChange,
  type ChangeShown,
  committeeAfter,
  countTyped,
  joinChange,
  notYetAdopted,
  raiseChange,
  reachOfTheCompany,
  readSuperAdmins,
  SUPER_ADMIN_WARNING,
  SUPER_ADMIN_WHY,
  type SuperAdminActed,
  type SuperAdminsRead,
  type SuperAdminWarning,
  type SuperAdminWhy
} from '../adapters/super-admins.js';
import { CountInput } from '../fields/form-fields.js';
import { PAGE } from '../pages.js';
import { useCompanyRecords, useCompanyView } from '../records/company-records.js';
import { WarningNote } from '../records/warning-note.js';
import { addressOf, useCurrentPage } from '../router.js';

type Words = ReturnType<typeof useText>;
type Key = { readonly tag: string; readonly value: string };
type Act = (reach: SuperAdminReach) => Promise<SuperAdminActed>;
/** What the page shows before the chain is read, and before the company is named; compared by the code, never shown. */
const NOT_YET = { reading: 'reading', unnamed: 'unnamed' } as const;
type Read = SuperAdminsRead | { readonly of: typeof NOT_YET.reading };

/** A key as the page names it: its start and its end, which tell the keys of one company apart. */
const short = (t: Words, k: Key): string =>
  t('superAdmins.key.short', { start: k.value.slice(0, 12), end: k.value.slice(-8) });
const KEY_TEXT = /^[0-9a-f]{64}$/u;

const WHY_SAYS = (t: Words): Record<SuperAdminWhy, string> => ({
  [SUPER_ADMIN_WHY.raiserLeaves]: t('superAdmins.why.raiser-leaves'),
  [SUPER_ADMIN_WHY.notASuperAdmin]: t('superAdmins.why.not-a-super-admin'),
  [SUPER_ADMIN_WHY.joinsMissing]: t('superAdmins.why.joins-missing'),
  [SUPER_ADMIN_WHY.noChange]: t('superAdmins.why.no-change'),
  [SUPER_ADMIN_WHY.notInstallable]: t('superAdmins.why.not-installable'),
  [SUPER_ADMIN_WHY.sameAsNow]: t('superAdmins.why.same-as-now')
});

function Acted({ acted }: { acted: SuperAdminActed | null }) {
  const t = useText();
  if (acted === null) return null;
  if (acted.of === ACTED.done && acted.went !== null) return <ChangeWent went={acted.went} />;
  if (acted.of === ACTED.done && acted.held !== null)
    return (
      <p className="text-sm" data-acted="held">
        {t('superAdmins.done.held', { held: acted.held })}
      </p>
    );
  if (acted.of === ACTED.done)
    return (
      <p className="text-sm" data-acted="kept">
        {t('superAdmins.done.kept')}
      </p>
    );
  if (acted.why !== undefined)
    return (
      <Alert data-super-admins-refused={acted.why}>
        <AlertDescription>{WHY_SAYS(t)[acted.why]}</AlertDescription>
      </Alert>
    );
  return <ActRefused why={acted.act} />;
}

function Warning({ warning }: { warning: SuperAdminWarning | null }) {
  const t = useText();
  if (warning === null) return null;
  const alone = warning !== SUPER_ADMIN_WARNING.everyNeeded;
  return (
    <WarningNote
      title={alone ? t('superAdmins.warning.one-enough') : t('superAdmins.warning.every-title')}
      data-super-admins-warning={warning}
    >
      {alone && <p>{t('superAdmins.warning.one-takes')}</p>}
      {warning === SUPER_ADMIN_WARNING.oneLeft && <p>{t('superAdmins.warning.one-left')}</p>}
      {warning === SUPER_ADMIN_WARNING.everyNeeded && <p>{t('superAdmins.warning.every-needed')}</p>}
      {alone && <p>{t('superAdmins.warning.three')}</p>}
    </WarningNote>
  );
}

/** The change kept for the account now: what it installs, which joining keys have signed, and the press this key may make. */
function KeptChange({
  change,
  iAmOne,
  busy,
  run
}: {
  change: ChangeShown;
  iAmOne: boolean;
  busy: boolean;
  run: (act: Act) => void;
}) {
  const t = useText();
  const mineToSign = change.joining.some((j) => j.mine && !j.signed);
  const waiting = change.joining.some((j) => !j.signed);
  return (
    <div className="flex flex-col gap-3" data-kept-change={change.chainId}>
      <Section
        title={t('superAdmins.change.title')}
        description={t('superAdmins.change.after', { count: change.committee.length, threshold: change.threshold })}
        empty={null}
      >
        <SectionRow>
          <span className="text-sm" data-raised-by>
            {change.raisedByMine
              ? t('superAdmins.change.raised-by-you')
              : t('superAdmins.change.raised-by', { key: short(t, change.raisedBy) })}
          </span>
        </SectionRow>
        {change.committee.map((k) => (
          <SectionRow key={k.value}>
            <span className="font-mono text-sm">{short(t, k)}</span>
          </SectionRow>
        ))}
        {change.joining.map((j) => (
          <SectionRow key={j.key.value}>
            <span className="text-sm" data-joining={j.signed ? 'signed' : 'waiting'}>
              {j.signed
                ? t('superAdmins.change.joined', { key: short(t, j.key) })
                : t('superAdmins.change.join-waits', { key: short(t, j.key) })}
            </span>
          </SectionRow>
        ))}
      </Section>
      <Warning warning={change.warning} />
      <div className="flex flex-wrap gap-3">
        {mineToSign ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => run((reach) => joinChange(reach, change.chainId))}
            data-action="join"
          >
            {t('superAdmins.join')}
          </Button>
        ) : null}
        {iAmOne ? (
          <Button
            variant="outline"
            disabled={busy || waiting}
            onClick={() => run((reach) => approveChange(reach, change))}
            data-action="approve"
          >
            {t('superAdmins.approve')}
          </Button>
        ) : null}
      </div>
      {iAmOne && waiting ? (
        <p className="text-sm text-muted-foreground" data-joins-waiting>
          {t('superAdmins.why.joins-missing')}
        </p>
      ) : null}
    </div>
  );
}

/** Raise a change: which keys stay, which keys join, and how many must sign. Shown only to a key on the committee now. */
function RaiseForm({
  now,
  busy,
  run
}: {
  now: { committee: readonly Key[]; threshold: number };
  busy: boolean;
  run: (act: Act) => void;
}) {
  const t = useText();
  const [kept, setKept] = useState<readonly string[]>(now.committee.map((k) => k.value));
  const [added, setAdded] = useState('');
  const [threshold, setThreshold] = useState<string | number>(now.threshold);
  const ids = { add: useId(), threshold: useId() };
  const adding = added
    .split(/\s+/u)
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v !== '');
  const unreadable = adding.filter((v) => !KEY_TEXT.test(v));
  const chosen = countTyped(threshold);
  const raise = (): void => {
    if (chosen === null) return;
    run((reach) =>
      raiseChange(reach, { committee: committeeAfter(now.committee, kept, adding), threshold: chosen }, now)
    );
  };
  return (
    <Section title={t('superAdmins.raise.title')} description={t('superAdmins.raise.what')} list={false} data-raise>
      {now.committee.map((k) => (
        <label key={k.value} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={kept.includes(k.value)}
            data-keep={k.value}
            onChange={(e) => setKept(e.target.checked ? [...kept, k.value] : kept.filter((v) => v !== k.value))}
          />
          <span className="font-mono">{short(t, k)}</span>
        </label>
      ))}
      <Field>
        <FieldLabel htmlFor={ids.add}>{t('superAdmins.raise.add')}</FieldLabel>
        <FieldContent>
          <Textarea id={ids.add} value={added} onChange={(e) => setAdded(e.target.value)} data-add-keys />
          <FieldDescription>
            {unreadable.length > 0 ? t('superAdmins.raise.unreadable') : t('superAdmins.raise.add.hint')}
          </FieldDescription>
        </FieldContent>
      </Field>
      <Field>
        <FieldLabel htmlFor={ids.threshold}>{t('superAdmins.raise.threshold')}</FieldLabel>
        <FieldContent>
          <CountInput id={ids.threshold} value={threshold} onChange={setThreshold} data-threshold />
        </FieldContent>
      </Field>
      <p className="text-sm" data-every-key-lost>
        {t('superAdmins.lastKey')}
      </p>
      {!SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER && (
        <p className="text-sm" data-any-one-can>
          {t('superAdmins.raise.anyOne')}
        </p>
      )}
      <div>
        <Button disabled={busy || unreadable.length > 0 || chosen === null} onClick={raise} data-action="raise">
          {t('superAdmins.raise.press')}
        </Button>
      </div>
    </Section>
  );
}

/**
 * The vaults the company created that its account does not list yet, left out of every change until it does: named to a
 * signer from the company's own list; a super admin with no seat cannot read that list, and is told so.
 */
function NotYetAdopted({ contracts, member }: { contracts: readonly string[]; member: boolean }) {
  const t = useText();
  const view = useCompanyView();
  const [vaults, setVaults] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!member || view === null) return undefined;
    let alive = true;
    void notYetAdopted(view, contracts).then(
      (v) => {
        if (alive) setVaults(v);
      },
      () => {
        if (alive) setVaults([]);
      }
    );
    return () => {
      alive = false;
    };
  }, [view, contracts, member]);
  if (!member)
    return (
      <p className="text-sm text-muted-foreground" data-not-adopted-unseen>
        {t('superAdmins.notAdopted.unseen')}
      </p>
    );
  if (vaults.length === 0) return null;
  return (
    <Section
      title={t('superAdmins.notAdopted.title')}
      description={t('superAdmins.notAdopted.what')}
      empty={null}
      data-not-adopted
    >
      {vaults.map((v) => (
        <SectionRow key={v}>
          <span className="font-mono text-sm break-all">{v}</span>
        </SectionRow>
      ))}
    </Section>
  );
}

/** Who holds the company on the chain, with the person's own key and the change in progress. `reopen` is called once the
 * wallet may have sent the change to a contract, so the page reads who holds the company afresh. */
function SuperAdminsOf({ from, member, reopen }: { from: SuperAdminReach; member: boolean; reopen?: () => void }) {
  const t = useText();
  const [reach, setReach] = useState(from);
  const [read, setRead] = useState<Read>({ of: NOT_YET.reading });
  const [busy, setBusy] = useState(false);
  const [acted, setActed] = useState<SuperAdminActed | null>(null);
  useEffect(() => {
    let alive = true;
    void readSuperAdmins(reach).then((r) => {
      if (alive) setRead(r);
    });
    return () => {
      alive = false;
    };
  }, [reach]);
  const run = (act: Act): void => {
    if (busy) return;
    setBusy(true);
    setActed(null);
    void act(reach)
      .then(async (r) => {
        setActed(r);
        if (r.of === ACTED.done && r.went !== null) reopen?.();
        setRead(await readSuperAdmins(reach));
      })
      .finally(() => setBusy(false));
  };
  if (read.of === NOT_YET.reading)
    return (
      <p className="text-sm" data-super-admins="reading">
        {t('superAdmins.reading')}
      </p>
    );
  if (read.of !== READ.read) return <ActRefused why={read.act} />;
  return (
    <div className="flex flex-col gap-6" data-super-admins="read">
      <Section
        title={t('superAdmins.held.title')}
        description={
          <>
            {t('superAdmins.held.count', { count: read.committee.length, threshold: read.threshold })}
            {!SUPER_ADMINS_ARE_HELD_TO_THEIR_NUMBER && <> {t('superAdmins.held.any-one')}</>}
          </>
        }
        empty={null}
        data-held
      >
        {read.committee.map((k) => (
          <SectionRow key={k.key.value}>
            <span className="font-mono text-sm" data-key-mine={k.mine ? 'yes' : undefined}>
              {k.mine ? t('superAdmins.held.mine', { key: short(t, k.key) }) : short(t, k.key)}
            </span>
          </SectionRow>
        ))}
      </Section>
      <Warning warning={read.warning} />
      {read.mine === null ? (
        <div>
          <Button variant="outline" onClick={() => setReach({ ...reach, asSuperAdmin: true })} data-action="use-my-key">
            {t('superAdmins.mine.use')}
          </Button>
        </div>
      ) : (
        <Section
          title={t('superAdmins.mine.title')}
          description={read.iAmOne ? t('superAdmins.mine.one') : t('superAdmins.mine.not-one')}
          list={false}
          data-my-key
        >
          <CopyText
            text={read.mine.value}
            label={t('superAdmins.mine.copy')}
            copied={t('invite.link.copied')}
            refused={t('superAdmins.mine.refused')}
          />
        </Section>
      )}
      {read.changes.map((c) => (
        <KeptChange key={c.chainId} change={c} iAmOne={read.iAmOne} busy={busy} run={run} />
      ))}
      <NotYetAdopted contracts={read.contracts} member={member} />
      {read.iAmOne ? (
        <RaiseForm
          /* A change that landed gives a new form: kept from before it, one would leave out whoever joined. */
          key={read.committee.reduce((all, k) => all + k.key.value, '')}
          now={{ committee: read.committee.map((k) => k.key), threshold: read.threshold }}
          busy={busy}
          run={run}
        />
      ) : null}
      <Acted acted={acted} />
    </div>
  );
}

/** Settings > Super admins: who holds the account and every vault, a change of them raised, joined and approved here, and
 * the link a super admin with no seat opens. */
export function SuperAdmins() {
  const t = useText();
  const { reload } = useCompanyRecords();
  const view = useCompanyView();
  const [reach, setReach] = useState<SuperAdminReach | null | typeof NOT_YET.unnamed>(null);
  useEffect(() => {
    if (view === null) return undefined;
    let alive = true;
    void reachOfTheCompany(view).then(
      (r) => {
        if (alive) setReach(r ?? NOT_YET.unnamed);
      },
      () => {
        if (alive) setReach(NOT_YET.unnamed);
      }
    );
    return () => {
      alive = false;
    };
  }, [view]);
  return (
    <div className="flex flex-col gap-6" data-screen="super-admins">
      <p className="text-sm text-muted-foreground">{t('superAdmins.intro')}</p>
      {reach === NOT_YET.unnamed ? (
        <p className="text-sm" data-super-admins="unnamed">
          {t('superAdmins.unnamed')}
        </p>
      ) : null}
      {reach !== null && reach !== NOT_YET.unnamed ? (
        <>
          <SuperAdminsOf from={reach} member reopen={reload} />
          <Section
            title={t('superAdmins.link.title')}
            description={t('superAdmins.link.what')}
            list={false}
            data-super-admin-link
          >
            <CopyText
              text={
                window.location.origin +
                addressOf(PAGE.superAdminsByLink, {
                  id: reach.company.accountId,
                  label: reach.company.label,
                  account: reach.company.account
                })
              }
              label={t('superAdmins.link.copy')}
              copied={t('invite.link.copied')}
              refused={t('invite.link.refused')}
            />
          </Section>
        </>
      ) : null}
      <Section title={t('committeeChange.name')} list={false} data-hand-over>
        <CommitteeChange />
      </Section>
    </div>
  );
}

/** The same page for a super admin with no seat, opened from a link that names the company; the wallet checks the name on the chain. */
export function SuperAdminsByLink() {
  const t = useText();
  const { params } = useCurrentPage();
  const label = readCompanyLabel(params.label);
  const account = readAccountAddress(params.account);
  const id = params.id ?? '';
  const [reach] = useState<SuperAdminReach | null>(() =>
    label === null || account === null || id === ''
      ? null
      : { company: { accountId: id, label, account }, asSuperAdmin: true }
  );
  return (
    <div className="flex flex-col gap-6" data-screen="super-admins-by-link">
      <PageHeader title={t('page.superAdminsByLink.name')} />
      <p className="text-sm text-muted-foreground">{t('superAdmins.intro')}</p>
      {reach === null ? (
        <Alert data-super-admins="no-link">
          <AlertDescription>{t('superAdmins.noLink')}</AlertDescription>
        </Alert>
      ) : (
        <SuperAdminsOf from={reach} member={false} />
      )}
    </div>
  );
}
