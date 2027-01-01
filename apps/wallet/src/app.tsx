/** Which screen the wallet draws for what this browser holds and the address. */
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useContext, useEffect, useRef } from 'react';

import { forgetInbox, openInbox } from './accounts/inbox-live.js';
import { BalanceEnginesContext } from './chain/balance-context.js';
import { LockingSoon } from './components/locking-soon.js';
import { onDemand } from './components/page-on-demand.js';
import { Shell } from './components/ui.js';
import { FRAMING } from './framing.js';
import { ORIGIN } from './page-origin.js';
import { useRoute } from './router.js';
import type { Route } from './routes.js';
import { Approve } from './screens/approve.js';
import { ApproveEntry } from './screens/approve-entry.js';
import { Broken } from './screens/broken.js';
import { Explore } from './screens/explore.js';
import { Home } from './screens/home.js';
import { JustMadeHere } from './screens/just-made-here.js';
import { Locking } from './screens/locking.js';
import { NotBuilt } from './screens/notbuilt.js';
import { NotFound } from './screens/notfound.js';
import { Recover } from './screens/recover.js';
import { Secure } from './screens/secure.js';
import { Send } from './screens/send.js';
import { StoreClosed, StoreOpening } from './screens/store-not-open.js';
import { Unlock } from './screens/unlock.js';
import { Unsupported } from './screens/unsupported.js';
import { WalletGone } from './screens/wallet-gone.js';
import { Welcome } from './screens/welcome.js';
import { WordsPage } from './screens/words.js';
import { NoSuchWallet, OpenThisOne } from './screens/words-closed.js';
import type { Phase } from './session.js';
import { useSession } from './session.js';
import { wordsOfTheWallet } from './session/asked-first.js';
import type { CameBack } from './session/recovering.js';
import { goOnLooking, lookFor, restFromLooking } from './shell/money-walk.js';

/** The gallery of parts is no place of a person's, so it loads only where its address is typed. */
const Kit = onDemand(() => import('./screens/kit.js').then((page) => page.Kit));
/* None is a first screen, so each loads when it is asked for and the wallet opens the sooner. */
const OfferDevice = onDemand(() => import('./screens/add-device.js').then((page) => page.OfferDevice));
const ReceiveDevice = onDemand(() => import('./screens/receive-device.js').then((page) => page.ReceiveDevice));
const Settings = onDemand(() => import('./screens/settings.js').then((page) => page.Settings));
const SavedRecords = onDemand(() => import('./screens/saved-records.js').then((page) => page.SavedRecords));

/** A person's own details, which nothing else in the wallet draws. */
const ProfileScreen = onDemand(() => import('./screens/profile.js').then((page) => page.ProfileScreen));

/** The phases an approval passes through: being read, nothing to make yet, locked, open, and why it cannot go on. */
const FRAMED_PHASES: ReadonlySet<string> = new Set([
  'opening',
  'closed',
  'welcome',
  'locked',
  'locking',
  'unlocked',
  'gone'
]);

const FRAMED_ELSEWHERE =
  'only an approval opens inside another page. Everything else in your wallet opens in a tab of ' +
  'its own, where you can see its address.';

/** Inside another page the wallet is an approval and nothing else: a page around it could put any other control
 * under a press. */
function FramedRefusal({ says }: { readonly says: string }): ReactNode {
  return (
    <>
      <h1 data-framed-refusal>Open your wallet on its own</h1>
      <p className="lede">{says.charAt(0).toUpperCase() + says.slice(1)}</p>
      <p>
        <a href={`${ORIGIN}/`} target="_blank" rel="noopener noreferrer">
          Open your wallet in a new tab
        </a>
      </p>
    </>
  );
}

/** A screen whose parts come one under another, spaced as the kit's page layouts space theirs. */
function Stacked({ children }: { readonly children: ReactNode }): ReactNode {
  return <div className="flex flex-col gap-6">{children}</div>;
}

/** The way in, for every phase that is not "in". Null only when unlocked. */
function entryFor(phase: Phase): ReactNode | null {
  switch (phase.name) {
    case 'welcome':
      return <Welcome />;
    case 'locked':
      return <Unlock />;
    case 'opening':
      return <StoreOpening />;
    case 'closed':
      return <StoreClosed code={phase.code} />;
    case 'locking':
      return <Locking />;
    case 'gone':
      return <WalletGone proved={phase.proved} />;
    case 'broken':
      // Drawn afresh for each wallet: a yes said of one is never left standing for the next.
      return <Broken key={phase.walletId} walletId={phase.walletId} code={phase.code} />;
    default:
      return null;
  }
}

/** What a frame, the gallery or the phase shows in place of any route's own screen, or null. */
function insteadOfARoute(phase: Phase, { name }: Route): ReactNode | null {
  // Above every other gate: a frame the wallet was not built for shows nothing, and its own shows an approval alone.
  if (FRAMING.of === 'refused')
    return (
      <Shell bare>
        <FramedRefusal says={FRAMING.why} />
      </Shell>
    );
  // The last copy of a wallet may be in this tab, so nothing else is drawn over it but the cutting of its pieces.
  if (phase.name === 'gone')
    return (
      <Shell narrow bare={FRAMING.of === 'framed'}>
        {phase.proved && name === 'secure' && FRAMING.of !== 'framed' ? (
          <Secure secret={phase.secret} />
        ) : (
          entryFor(phase)
        )}
      </Shell>
    );
  if (FRAMING.of === 'framed' && (name !== 'approve' || !FRAMED_PHASES.has(phase.name)))
    return (
      <Shell bare>
        <FramedRefusal says={FRAMED_ELSEWHERE} />
      </Shell>
    );
  if (name === 'kit')
    return (
      <Shell widePage>
        <Kit />
      </Shell>
    );
  if (phase.name === 'unsupported')
    return (
      <Shell narrow>
        <Unsupported />
      </Shell>
    );
  // Its root is still here, so nothing is drawn beside the cover but an ask, which goes on when the wallet is locked.
  if (phase.name === 'locking' && name !== 'approve') return <Shell narrow>{entryFor(phase)}</Shell>;
  // An ask is answered as far as it needs no wallet; every other screen waits for the wallets.
  if ((phase.name === 'opening' || phase.name === 'closed') && name !== 'approve')
    return <Shell narrow>{entryFor(phase)}</Shell>;
  // A wallet that cannot be opened owns the window, except for the two ways out of it.
  if (phase.name === 'broken' && name !== 'recover' && name !== 'add-device')
    return <Shell narrow>{entryFor(phase)}</Shell>;
  return null;
}

const NOT_FOUND = (path: string): ReactNode => (
  <Shell narrow>
    <NotFound path={path} />
  </Shell>
);
const RECOVERING = (
  <Shell narrow>
    <Recover />
  </Shell>
);
const RECEIVING = (
  <Shell narrow>
    <ReceiveDevice />
  </Shell>
);

/** A route's screen while no wallet is open. */
function withNoWalletOpen(phase: Phase, route: Route): ReactNode {
  switch (route.name) {
    case 'not-found':
      return NOT_FOUND(route.path);
    case 'recover':
      return RECOVERING;
    case 'add-device':
      return RECEIVING;
    case 'approve':
      // A page opened this window to ask, and waits behind it: it is told that a wallet listens.
      return (
        <Shell narrow bare={FRAMING.of === 'framed'}>
          <ApproveEntry phase={phase} entry={entryFor(phase)} />
        </Shell>
      );
    default:
      return <Shell narrow>{entryFor(phase)}</Shell>;
  }
}

type Unlocked = Extract<Phase, { readonly name: 'unlocked' }>;

/** The screen a route draws over an open wallet: the four places, and the acts reached from them. */
function drawnFor({ identity, secret }: Unlocked, route: Route): ReactNode {
  switch (route.name) {
    case 'settings':
      return <Settings secret={secret} />;
    case 'activity':
    case 'address-book':
      return <NotBuilt route={route.name} />;
    case 'explore':
      return <Explore />;
    case 'send':
      return <Send identity={identity} secret={secret} />;
    case 'secure':
      return <Secure secret={secret} />;
    case 'offer-device':
      return <OfferDevice secret={secret} />;
    case 'saved-records':
      return <SavedRecords secret={secret} />;
    case 'profile':
      return (
        <Stacked>
          <ProfileScreen secret={secret} />
        </Stacked>
      );
    case 'approve':
      return (
        <Stacked>
          <Approve identity={identity} secret={secret} above={<JustMadeHere />} />
        </Stacked>
      );
    default:
      return <Home identity={identity} secret={secret} />;
  }
}

/** A route's screen over an open wallet, in the frame that route has. */
function overAnOpenWallet(phase: Unlocked, route: Route): ReactNode {
  const { identity, secret } = phase;
  const drawn = drawnFor(phase, route);
  switch (route.name) {
    case 'secure':
    case 'offer-device':
    case 'saved-records':
      // The wallet it is about is named, and cannot be pressed: a switch half way would act on another.
      return (
        <Shell narrow flow={{ identity, secret }}>
          {drawn}
        </Shell>
      );
    case 'send':
    case 'profile':
      return <Shell>{drawn}</Shell>;
    case 'approve':
      return <Shell bare={FRAMING.of === 'framed'}>{drawn}</Shell>;
    case 'address-book':
      return <Shell narrow>{drawn}</Shell>;
    case 'settings':
    case 'activity':
    case 'explore':
      return <Shell place={{ identity, secret, route: route.name }}>{drawn}</Shell>;
    default:
      return <Shell place={{ identity, secret, route: 'home' }}>{drawn}</Shell>;
  }
}

/** Asks for the inbox while a wallet is open, whichever screen is shown. Locking ends it and empties what it held. */
function useInbox(phase: Phase): void {
  const phaseNow = useRef(phase);
  useEffect(() => {
    phaseNow.current = phase;
  }, [phase]);
  const identity = phase.name === 'unlocked' ? phase.identity : null;
  useEffect(() => {
    if (identity === null) {
      forgetInbox();
      return undefined;
    }
    return openInbox(identity, () => phaseNow.current.name === 'unlocked');
  }, [identity]);
}

/** Looks for the money of a wallet that was brought back, whichever screen is shown: it rests with a lock and goes on after it. */
function useMoneyLookedFor(phase: Phase, cameBack: CameBack | null): void {
  const engines = useContext(BalanceEnginesContext);
  const open = phase.name === 'unlocked' ? phase : null;
  const begun = useRef<CameBack | null>(null);
  useEffect(() => {
    if (open === null) return undefined;
    const walletId = walletIdOf(open.secret);
    goOnLooking(walletId, open, engines);
    return () => {
      restFromLooking(walletId);
    };
  }, [open, engines]);
  useEffect(() => {
    if (open === null || cameBack === null || begun.current === cameBack) return;
    begun.current = cameBack;
    if (cameBack.walletId === walletIdOf(open.secret)) lookFor(cameBack.walletId, open, engines);
  }, [open, cameBack, engines]);
}

/** Moves the focus to a screen that is turned to, for the keyboard and a screen reader. The first drawing is no move. */
function useFocusOnTheScreen(name: Route['name']): void {
  const navigated = useRef(false);
  useEffect(() => {
    if (!navigated.current) {
      navigated.current = true;
      return;
    }
    document.querySelector<HTMLElement>('[data-page-body]')?.focus();
  }, [name]);
}

/** The words of a wallet this browser holds: of the open one, or of one that the same passkey opens here. */
function WordsOf({
  walletId,
  ...page
}: {
  readonly walletId: string;
  readonly waiting?: boolean;
  readonly onLater?: () => void;
}): ReactNode {
  const { phase, askAgain, openFor, lock, wallets } = useSession();
  const open = phase.name === 'unlocked' ? phase : null;
  const isIt = open !== null && walletIdOf(open.secret) === walletId;
  const reveal = async (): Promise<readonly string[] | null> => {
    if (isIt) {
      const proved = await askAgain('show-words');
      return proved && wordsOfTheWallet(proved, open.secret);
    }
    const opened = await openFor('show-words', walletId);
    return opened && wordsOfTheWallet(opened.proved, opened.secret);
  };
  const isHere = wallets.some(({ id }) => id === walletId);
  if (!isHere || (open !== null && !isIt))
    return <Shell narrow>{isHere ? <OpenThisOne walletId={walletId} lock={lock} /> : <NoSuchWallet />}</Shell>;
  return <WordsPage {...page} walletId={walletId} reveal={reveal} open={isIt ? open : null} />;
}

/** One decision, made in one place: the screen that this browser's state and the address add up to. */
function TheScreen(): ReactNode {
  const { phase, recovery, arriving, cameBack, justMade, wordsOffered, walletId } = useSession();
  const route = useRoute();
  useInbox(phase);
  useMoneyLookedFor(phase, cameBack);
  useFocusOnTheScreen(route.name);

  const instead = insteadOfARoute(phase, route);
  if (instead !== null) return instead;
  // One place for both, since the passkey that shows the words may be the one that opens the wallet.
  if (route.name === 'words' && (phase.name === 'unlocked' || phase.name === 'locked')) {
    const whose = route.walletId ?? walletId;
    return <WordsOf key={whose} walletId={whose} waiting={route.waiting} />;
  }
  if (phase.name !== 'unlocked') return withNoWalletOpen(phase, route);
  if (route.name === 'home' && justMade === walletId) return <WordsOf walletId={walletId} onLater={wordsOffered} />;
  if (route.name === 'not-found') return NOT_FOUND(route.path);
  // Each of these opens a wallet: its last screen stays, to say how it ended, but never over another wallet.
  const isComing = arriving !== null || cameBack?.walletId === walletIdOf(phase.secret);
  if (route.name === 'recover' && (recovery !== null || isComing)) return RECOVERING;
  if (route.name === 'add-device' && isComing) return RECEIVING;
  return overAnOpenWallet(phase, route);
}

export function App(): ReactNode {
  return (
    <>
      <LockingSoon />
      <TheScreen />
    </>
  );
}
