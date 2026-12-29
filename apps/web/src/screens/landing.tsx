import { Add01Icon, Building03Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useEffect, useState } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  useText
} from 'vaults-ui';

import { ActRefused } from '../act-refused.js';
import { ACTED, type ActRefusal } from '../adapters/refusal-codes.js';
import {
  type CompanyNames,
  companyNamesFor,
  NO_NAMES,
  OF,
  REFUSAL,
  type SavedKeysKept,
  signIn,
  type SignInRefusal
} from '../adapters/session.js';
import { HOME, PAGES, VIEWS } from '../pages.js';
import { go, useAddress } from '../router.js';
import { type Session, useSessionIfAny } from '../session.js';
import { openCompany, startSetupAt } from '../setup/asked.js';
import { STEP } from '../setup/step-ids.js';
import { CompanyFacts, useCompanyName } from '../shell/company-facts.js';
import { CompanyNotListed } from '../shell/company-not-listed.js';
import { useVisitor } from '../visitor.js';

/** The landing page: what the product is, and the way in; once signed in, every company the person signs for and
 * "Create a company" in the same place. */
export function Landing() {
  const t = useText();
  const session = useSessionIfAny();
  return (
    <main className="grid min-h-svh md:grid-cols-2" data-screen="landing" data-signed-in={session !== null}>
      <section className="flex flex-col justify-center gap-4 bg-muted p-8 md:p-16">
        <h1 className="text-3xl font-semibold tracking-tight">{t('app.title')}</h1>
        <p className="max-w-md text-lg">{t('landing.what')}</p>
        <p className="max-w-md text-sm text-muted-foreground">{t('landing.privacy')}</p>
      </section>
      <section className="flex flex-col justify-center gap-4 p-8 md:p-16">
        {session === null ? <SignIn /> : <ChooseACompany session={session} />}
      </section>
    </main>
  );
}

/** What of the saved keys the wallet could not read, each named, and that it reads an older copy only. */
function SavedKeysKept({ kept, session, names }: { kept: SavedKeysKept; session: Session; names: CompanyNames }) {
  const t = useText();
  const nameOf = useCompanyName();
  const parts: Readonly<Record<string, string>> = {
    pendingSeats: t('landing.kept.part.pendingSeats'),
    formerSeats: t('landing.kept.part.formerSeats'),
    creations: t('landing.kept.part.creations'),
    creationsSetAside: t('landing.kept.part.creationsSetAside'),
    directoryEntriesOwed: t('landing.kept.part.directoryEntriesOwed'),
    seatInvitationsKept: t('landing.kept.part.seatInvitationsKept'),
    roleChangesKept: t('landing.kept.part.roleChangesKept'),
    payeeJoinsKept: t('landing.kept.part.payeeJoinsKept'),
    pins: t('landing.kept.part.pins'),
    paidBy: t('landing.kept.part.paidBy')
  };
  const said = ({ part, name, seat }: SavedKeysKept['unread'][number]): string => {
    const what = seat
      ? t('landing.kept.part.seat')
      : Object.hasOwn(parts, part)
        ? parts[part]!
        : t('landing.kept.part.other');
    const company = session.companies.find((c) => c.id === name);
    return company === undefined
      ? what
      : t('landing.kept.of', { part: what, company: nameOf(company, names.get(company.id) ?? null) });
  };
  return (
    <Alert data-saved-keys-kept>
      <AlertDescription>
        {kept.readOnly ? <p data-read-only>{t('landing.kept.readOnly')}</p> : null}
        {kept.unread.length === 0 ? null : (
          <>
            <p>{t('landing.kept.unread')}</p>
            <ul data-unread>
              {kept.unread.map((n, at) => (
                <li key={at} data-unread-part={n.part}>
                  {said(n)}
                </li>
              ))}
            </ul>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** The person's companies in the order the service listed them, each named as the switcher names it (never by a name
 * the service gives), and "Create a company". */
function ChooseACompany({ session }: { session: Session }) {
  const t = useText();
  const nameOf = useCompanyName();
  const address = useAddress();
  const [names, setNames] = useState<CompanyNames>(NO_NAMES);
  const [again, setAgain] = useState(0);
  const [pressing, setPressing] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ readonly id: string; readonly why: ActRefusal } | null>(null);
  useEffect(() => {
    let alive = true;
    void companyNamesFor(session.person.id).then((n) => {
      if (alive) setNames(n);
    });
    return () => {
      alive = false;
    };
  }, [session.person.id, session.companies, again]);
  /* The one press that asks the wallet for a company a page load left unopened; the names are then read again with its key released. */
  const openWithWallet = async (id: string): Promise<void> => {
    setPressing(id);
    setRefused(null);
    try {
      const ended = await (await import('../adapters/company-records.js')).openWithYourAccount(session.person.id, id);
      if (ended.of === ACTED.refused) setRefused({ id, why: ended.why });
    } finally {
      setPressing(null);
      setAgain((n) => n + 1);
    }
  };
  const open = (id: string): void =>
    openCompany(id, () => {
      session.chooseCompany(id);
      /* Shown in place of a page that waits for a company, the list leaves its address alone, and that page opens. */
      if (address === PAGES[HOME.visitor].path) session.chooseView(VIEWS.company);
    });
  const create = (): void => {
    startSetupAt(STEP.createCompany, true);
    go(HOME.setup);
  };
  return (
    <div className="flex max-w-sm flex-col gap-3" data-choose-a-company>
      {names.kept === undefined ? null : <SavedKeysKept kept={names.kept} session={session} names={names} />}
      <h2 className="text-lg font-semibold">
        {session.companies.length === 0 ? t('landing.choose.none') : t('landing.choose.title')}
      </h2>
      {session.companies.length === 0 ? null : (
        <ul className="flex flex-col gap-2" data-companies>
          {session.companies.map((c) => (
            <li key={c.id} className="flex flex-col gap-1">
              <Button
                variant="outline"
                className="h-auto w-full justify-start gap-3 py-2"
                onClick={() => open(c.id)}
                data-company={c.id}
              >
                <HugeiconsIcon icon={Building03Icon} strokeWidth={2} className="size-4" />
                <CompanyFacts company={c} name={names.get(c.id) ?? null} whyUnnamed={names.whyNot?.get(c.id) ?? null} />
              </Button>
              {names.whyNot?.get(c.id) !== 'not-opened-yet' ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  className="self-start"
                  disabled={pressing !== null}
                  onClick={() => {
                    void openWithWallet(c.id);
                  }}
                  aria-label={t('landing.notOpened.openLabel', { name: nameOf(c, names.get(c.id) ?? null) })}
                  data-action="open-with-your-wallet"
                  data-company-for={c.id}
                >
                  {t('landing.notOpened.open')}
                </Button>
              )}
              {refused?.id !== c.id ? null : (
                <div data-refused-for={c.id}>
                  <ActRefused why={refused.why} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <CompanyNotListed after={names} />
      <Button
        className="w-full"
        variant={session.companies.length === 0 ? 'default' : 'ghost'}
        onClick={create}
        data-action="create-company"
      >
        <HugeiconsIcon icon={Add01Icon} strokeWidth={2} className="size-4" />
        {t('switcher.create')}
      </Button>
    </div>
  );
}

/** The two ways in for a visitor, both signing in with their account. */
function SignIn() {
  const t = useText();
  const { signedInNow } = useVisitor();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<{ why: SignInRefusal; retryAfterSeconds: number | null } | null>(null);

  const start = async (): Promise<void> => {
    setRefusal(null);
    setBusy(true);
    const r = await signIn({ name: t('app.title'), purpose: t('signIn.purpose') });
    setBusy(false);
    if (r.of === OF.refused) {
      setRefusal({ why: r.why, retryAfterSeconds: r.retryAfterSeconds });
      return;
    }
    await signedInNow();
  };

  return (
    <>
      <Card className="max-w-sm">
        <CardHeader>
          <CardTitle>{t('landing.new.title')}</CardTitle>
          <CardDescription>{t('landing.new.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            className="w-full"
            disabled={busy}
            onClick={() => {
              void start();
            }}
            data-action="get-started"
          >
            {t('landing.getStarted')}
          </Button>
        </CardContent>
      </Card>
      <Card className="max-w-sm">
        <CardHeader>
          <CardTitle>{t('landing.returning.title')}</CardTitle>
          <CardDescription>{t('landing.returning.body')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            className="w-full"
            variant="outline"
            disabled={busy}
            onClick={() => {
              void start();
            }}
            data-action="log-in"
          >
            {t('landing.logIn')}
          </Button>
        </CardContent>
      </Card>
      <p className="max-w-sm text-xs text-muted-foreground">{t('landing.howSigningInWorks')}</p>
      {refusal === null ? null : <SignInRefused why={refusal.why} retryAfterSeconds={refusal.retryAfterSeconds} />}
    </>
  );
}

/** The words for a refusal of the sign-in, and what to do about it, in the person's language; asked by the landing page and by the join page. */
export function signInRefusedSays(
  t: ReturnType<typeof useText>,
  why: SignInRefusal,
  retryAfterSeconds: number | null
): string {
  const says: Record<SignInRefusal, string> = {
    [REFUSAL.notSetUp]: t('signIn.refused.notSetUp'),
    [REFUSAL.noWindow]: t('signIn.refused.noWindow'),
    [REFUSAL.windowGone]: t('signIn.refused.windowGone'),
    [REFUSAL.declined]: t('signIn.refused.declined'),
    [REFUSAL.expired]: t('signIn.refused.expired'),
    [REFUSAL.ranOut]: t('signIn.refused.ranOut'),
    [REFUSAL.answeredTooLate]: t('signIn.refused.answeredTooLate'),
    [REFUSAL.unreadable]: t('signIn.refused.unreadable'),
    [REFUSAL.silent]: t('signIn.refused.silent'),
    [REFUSAL.gaveUp]: t('signIn.refused.gaveUp'),
    [REFUSAL.didNotFinish]: t('signIn.refused.didNotFinish'),
    [REFUSAL.refused]: t('signIn.refused.refused'),
    [REFUSAL.tooMany]:
      retryAfterSeconds === null
        ? t('signIn.refused.tooMany')
        : t('signIn.refused.tooManyWait', { count: Math.ceil(retryAfterSeconds / 60) }),
    [REFUSAL.unavailable]: t('signIn.refused.unavailable'),
    [REFUSAL.unreachable]: t('signIn.refused.unreachable')
  };
  return says[why];
}

function SignInRefused({ why, retryAfterSeconds }: { why: SignInRefusal; retryAfterSeconds: number | null }) {
  const t = useText();
  return (
    <Alert className="max-w-sm" data-refusal={why}>
      <AlertTitle>{t('signIn.refused.title')}</AlertTitle>
      <AlertDescription>{signInRefusedSays(t, why, retryAfterSeconds)}</AlertDescription>
    </Alert>
  );
}
