import { Suspense, useCallback, useEffect, useState } from 'react';
import { Button, PageLoading, useText } from 'vaults-ui';

import { keepCompanyPicked, readCompanyPicked } from './adapters/kept-sign-in.js';
import { tabStorage } from './adapters/kept-skips.js';
import {
  companiesReadThisVisit,
  type Company,
  OF,
  signOut as endSignIn,
  type WhoIsSignedIn,
  whoIsSignedIn
} from './adapters/session.js';
import {
  HOME,
  isBuilt,
  mayOpen,
  outerOf,
  type Page,
  type PageId,
  PAGES,
  type Params,
  type View,
  type Viewer,
  viewFor,
  VIEWS
} from './pages.js';
import type { Preferences } from './preferences.js';
import {
  CurrentPageProvider,
  forgetLink,
  go,
  holdLink,
  homeOf,
  resolve,
  RESOLVED,
  type Resolved,
  useAddress
} from './router.js';
import { type Session, SessionProvider } from './session.js';
import { AccountFrame } from './shell/account-frame.js';
import { ComingSoonPage } from './shell/coming-soon-page.js';
import { FocusedFrame } from './shell/focused-frame.js';
import { NoPage } from './shell/no-page.js';
import { Shell } from './shell/shell.js';
import { VisitorProvider } from './visitor.js';

/** Where the page is while the service is first asked who is signed in. */
const LOADING = { of: 'loading' } as const;

/** The companies read this visit, asked only of a person signed in: a visitor reads none, and the code that holds them stays unloaded. */
const readsOf = async (w: WhoIsSignedIn): Promise<readonly string[]> =>
  w.of === OF.signedIn ? companiesReadThisVisit() : [];

/** The page a visitor asked for before signing in, gone on to once they have. Kept for this tab only. */
let wanted: PageId | null = null;

/** The company a person is in: the one they picked, never another in its place. */
interface Picked {
  readonly person: string;
  readonly company: string;
}

/** The pick a new answer to who is signed in leaves: the one held, else the one this tab kept, else the only company there is. */
function pickOf(who: WhoIsSignedIn, held: Picked | null): Picked | null {
  if (who.of === OF.nobody) return null;
  if (who.of !== OF.signedIn) return held;
  const person = who.person.id;
  if (held?.person === person) return held;
  const company = readCompanyPicked(tabStorage(), person) ?? (who.companies.length === 1 ? who.companies[0]!.id : null);
  return company === null ? null : { person, company };
}

export interface AppProps {
  preferences: Preferences;
  choose: (change: Partial<Preferences>) => void;
  mac: boolean;
}

/** The application: who is signed in, the page their address opens, and the frame it is shown in. A visitor sees the landing
 * page, a signed-in person the menu and the page, and nobody anything until the service has said which. */
export function App({ preferences, choose, mac }: AppProps) {
  const [who, setWho] = useState<WhoIsSignedIn | typeof LOADING>(LOADING);
  const [chosenView, setChosenView] = useState<View>(VIEWS.company);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [reads, setReads] = useState<readonly string[]>([]);
  /* Before the first address is read: an invitation link's token is taken out of it and held, once per load. */
  useState(() => {
    holdLink(window.location.pathname, window.location.hash);
    return null;
  });
  const address = useAddress();

  const answered = useCallback((w: WhoIsSignedIn) => {
    setWho(w);
    setPicked((held) => pickOf(w, held));
  }, []);
  const ask = useCallback(async () => {
    const w = await whoIsSignedIn();
    answered(w);
    setReads(await readsOf(w));
  }, [answered]);
  useEffect(() => {
    void whoIsSignedIn().then(async (w) => {
      answered(w);
      setReads(await readsOf(w));
    });
  }, [answered]);
  useEffect(() => {
    if (picked !== null) keepCompanyPicked(tabStorage(), picked.person, picked.company);
  }, [picked]);

  const signedIn = who.of === OF.signedIn ? who : null;
  const companies: readonly Company[] = signedIn?.companies ?? [];
  const signs = companies.length > 0;
  const viewer: Viewer = {
    signedIn: signedIn !== null,
    view: viewFor(signs, chosenView),
    signs,
    reads: signedIn === null ? [] : reads
  };
  const shown = picked !== null && companies.some((c) => c.id === picked.company) ? picked.company : null;

  /* A visitor at an address they may not open goes to the landing page, and on to it once signed in; for a signed-in person
   * a page they may not open, such as one of the other view, shows as no page. */
  const resolved = resolve(address, viewer);
  const ready = who.of === OF.signedIn || who.of === OF.nobody;
  const turnedAway = ready && !viewer.signedIn && resolved.of === RESOLVED.notYours ? resolved.id : null;
  useEffect(() => {
    if (turnedAway === null) return;
    wanted = turnedAway;
    go(HOME.visitor, true);
  }, [turnedAway]);

  /* Signed in, the person goes on to the page they asked for before, when they may open it, and stays where they are otherwise. */
  const signedInNow = useCallback(async () => {
    const next = await whoIsSignedIn();
    const readNow = await readsOf(next);
    answered(next);
    setReads(readNow);
    const signsNow = next.of === OF.signedIn && next.companies.length > 0;
    const after: Viewer = {
      signedIn: next.of === OF.signedIn,
      view: viewFor(signsNow, VIEWS.company),
      signs: signsNow,
      reads: readNow
    };
    setChosenView(VIEWS.company);
    const target = afterSignIn(resolve(window.location.pathname, after), wanted, after);
    wanted = null;
    if (target !== null) go(target, true);
  }, [answered]);

  /* The one list of companies, asked for again after one is created; the new one is picked, whether or not the service
   * answers this time, so that no other is ever opened in its place. */
  const creator = signedIn?.person.id ?? null;
  const companiesChanged = useCallback(
    async (created?: string) => {
      const next = await whoIsSignedIn();
      if (created !== undefined && creator !== null) {
        setPicked({ person: creator, company: created });
        setChosenView(VIEWS.company);
      }
      answered(next);
    },
    [answered, creator]
  );

  const signOut = useCallback(async () => {
    forgetLink();
    const r = await endSignIn();
    keepCompanyPicked(tabStorage(), '', null);
    setWho({ of: OF.nobody });
    setPicked(null);
    setReads([]);
    go(HOME.visitor, true);
    return r.of === OF.signedOut;
  }, []);

  if (who.of === LOADING.of) return <div className="min-h-svh bg-background" aria-busy={true} />;
  if (who.of === OF.unreachable)
    return (
      <>
        <ServiceUnreachable
          retry={() => {
            void ask();
          }}
        />
        <AccountFrame />
      </>
    );
  if (who.of === OF.recordsApart)
    return (
      <RecordsApart
        signOut={() => {
          void signOut();
        }}
      />
    );

  const page =
    resolved.of === RESOLVED.page ? (
      <PageView id={resolved.id} params={resolved.params} />
    ) : (
      <NoPage home={homeOf(viewer)} />
    );

  if (signedIn === null) {
    return (
      <VisitorContext signedInNow={signedInNow}>
        {page}
        <AccountFrame />
      </VisitorContext>
    );
  }

  const session: Session = {
    person: signedIn.person,
    companies,
    company: shown,
    chooseCompany: (company) => {
      setPicked({ person: signedIn.person.id, company });
    },
    viewer,
    chooseView: (view) => {
      setChosenView(view);
      go(HOME[viewFor(signs, view)]);
    },
    preferences,
    choose,
    signOut: () => {
      void signOut();
    },
    mac,
    companiesChanged,
    readerOpened: () => {
      void companiesReadThisVisit().then(setReads);
    }
  };
  /* The landing page is outside the menu for a signed-in person too. Its list of companies stands in for a company's page
   * while the person is in none of theirs, so that none is shown that they did not pick. */
  const picksFirst =
    resolved.of === RESOLVED.page && PAGES[resolved.id].audience === VIEWS.company && signs && shown === null;
  if (picksFirst || (resolved.of === RESOLVED.page && resolved.id === HOME.visitor)) {
    return (
      <SessionProvider session={session}>
        {picksFirst ? <PageView id={HOME.visitor} /> : page}
        <AccountFrame />
      </SessionProvider>
    );
  }
  return (
    <SessionProvider session={session}>
      <InFrame current={resolved.of === RESOLVED.page ? resolved.id : null}>{page}</InFrame>
      <AccountFrame />
    </SessionProvider>
  );
}

/** The frame a signed-in person's page is shown in: a focused page, such as the setup wizard, on its own with no menu,
 * whether or not they have a company; every other page beside the menu. */
export function InFrame({ current, children }: { current: PageId | null; children?: React.ReactNode }) {
  const focused = current === null ? undefined : (PAGES[current] as Page).focused;
  if (current !== null && focused !== undefined)
    return (
      <FocusedFrame current={current} exit={focused.exit}>
        {children}
      </FocusedFrame>
    );
  return <Shell current={current}>{children}</Shell>;
}

/** Where a person goes once signed in: the page they asked for before, when they may open it; nowhere (null), when the page
 * they are on opens for them; else the landing page. */
export function afterSignIn(here: Resolved, asked: PageId | null, after: Viewer): PageId | null {
  if (asked !== null && mayOpen(PAGES[asked], after)) return asked;
  return here.of === RESOLVED.page ? null : HOME.visitor;
}

/** A page, shown inside the pages it sits in, as Appearance is inside Settings. One not built yet shows what it will be, and
 * one loaded on demand the shape of a page while it loads. */
export function PageView({ id, params = {} }: { id: PageId; params?: Params }) {
  const page = PAGES[id];
  const own = isBuilt(page) ? <page.shows.screen /> : <ComingSoonPage id={id} />;
  const inside = outerOf(page as Page);
  const framed = inside === undefined ? own : <OuterPage id={inside}>{own}</OuterPage>;
  return (
    <CurrentPageProvider id={id} params={params}>
      <Suspense fallback={<PageLoading data-loading="" />}>{framed}</Suspense>
    </CurrentPageProvider>
  );
}

function OuterPage({ id, children }: { id: PageId; children: React.ReactNode }) {
  const page = PAGES[id];
  if (!isBuilt(page)) return <>{children}</>;
  const Outer = page.shows.screen;
  return <Outer>{children}</Outer>;
}

/* ---------------- a visitor ---------------- */

function VisitorContext({ signedInNow, children }: { signedInNow: () => Promise<void>; children?: React.ReactNode }) {
  return <VisitorProvider signedInNow={signedInNow}>{children}</VisitorProvider>;
}

/* ---------------- when the service cannot answer ---------------- */

function ServiceUnreachable({ retry }: { retry: () => void }) {
  const t = useText();
  return (
    <main
      className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 p-6"
      data-screen="service-unreachable"
    >
      <h1 className="text-xl font-semibold">{t('service.unreachable.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('service.unreachable.body')}</p>
      <div>
        <Button onClick={retry}>{t('service.unreachable.retry')}</Button>
      </div>
    </main>
  );
}

function RecordsApart({ signOut }: { signOut: () => void }) {
  const t = useText();
  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 p-6" data-screen="records-apart">
      <h1 className="text-xl font-semibold">{t('service.recordsApart.title')}</h1>
      <p className="text-sm text-muted-foreground">{t('service.recordsApart.body')}</p>
      <div>
        <Button variant="outline" onClick={signOut}>
          {t('account.signOut')}
        </Button>
      </div>
    </main>
  );
}
