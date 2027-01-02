/** The small shared pieces every screen builds from. */
import type { Identity, Secret } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  FocusedLayout,
  PageLayout,
  Separator,
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useSidebar
} from 'vaults-ui';

import { INDEXER_HOST, NETWORK } from '../config.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { ORIGIN } from '../page-origin.js';
import type { RouteName } from '../routes.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { AccountChip, FlowAccountChip } from '../shell/account.js';
import { BottomBar, Rail } from '../shell/nav.js';
import { useRail } from '../shell/rail.js';
import { ThemePicker, useTheme } from '../shell/theme.js';
import type { Theme, ThemeChoice } from '../shell/themes.js';

const { lock: LOCK } = GLYPH;

export function Moon({ large }: { readonly large?: boolean }): ReactNode {
  return <div className={large ? 'moon-large' : 'moon'} aria-hidden="true" />;
}

/** A failure in the words of whatever failed, never rewritten: they say what happened and what to do. */
export function ErrorNote({ message }: { readonly message: string | null }): ReactNode {
  if (!message) return null;
  return (
    <div className="error" role="alert">
      {message}
    </div>
  );
}

/** A ceremony in flight, announced to screen readers as it changes. */
export function StatusNote({ message }: { readonly message: string | null }): ReactNode {
  return (
    <div className="status" role="status" aria-live="polite">
      {message ?? ''}
    </div>
  );
}

/** Copies to the clipboard and says so briefly. `copied` can name whose address it was, since the address does not. */
export function CopyButton({
  text,
  label,
  copied: copiedLabel,
  kit
}: {
  readonly text: string;
  readonly label: string;
  readonly copied?: string;
  /** The kit's button, for a screen built from the kit's parts; left out, a plain one that the screen's own rules dress. */
  readonly kit?: boolean;
}): ReactNode {
  /* The value itself, so that the confirmation goes when another takes its place and never names the wrong wallet. */
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  const onClick = (): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedText(text);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopiedText(null), 1600);
    });
  };
  const words = copiedText === text ? (copiedLabel ?? 'Copied') : label;
  if (kit === true) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={onClick}>
        {words}
      </Button>
    );
  }
  return (
    <button type="button" onClick={onClick}>
      {words}
    </button>
  );
}

/** Asks for the whole wallet's name before its passkey is made, because the name a passkey is saved under can never be
 * changed from here. An empty answer is allowed. */
export function WalletNameField({
  value,
  onChange,
  label,
  hint,
  atStart = false
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly label: string;
  /** In line with a column that begins at the left, and not in the middle of a centred screen. */
  readonly atStart?: boolean;
  /** The sentence under the box, where the one for a new wallet does not fit. */
  readonly hint?: ReactNode;
}): ReactNode {
  return (
    /* Set to the left of a column of its own, because some of these screens are centred. */
    <div
      className="wallet-name-field"
      style={{
        maxWidth: '22rem',
        marginTop: '1rem',
        marginInline: atStart ? undefined : 'auto',
        textAlign: 'left'
      }}
    >
      <label className="small" htmlFor="whole-wallet-name">
        {label}
      </label>
      <input
        id="whole-wallet-name"
        type="text"
        maxLength={24}
        autoComplete="off"
        placeholder="e.g. “Rent money”, “Company”"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={{ width: '100%' }}
      />
      <p className="faint small" style={{ marginTop: '0.4rem', marginBottom: 0 }}>
        {hint ?? (
          <>
            Optional. It goes on the passkey your browser saves, so a chooser listing several passkeys for this site
            says which wallet each one opens. It has to be set now: once a passkey exists, nothing here can rename it.
          </>
        )}
      </p>
    </div>
  );
}

/** What the wallet runs and whom it tells, in one copy for both frames. */
function Foot(): ReactNode {
  return (
    <footer className="border-t px-6 pt-4 pb-5 text-center text-xs text-muted-foreground">
      Test build: keys and ceremonies run entirely in this browser; the passkey proves you to this browser only.
      Balances are read from {INDEXER_HOST}, which learns the addresses this wallet asks about. This wallet asks when
      you tell it to, and by itself when a wallet has just been brought back and while it looks for how a payment ended.
    </footer>
  );
}

/** What the frame of a place needs. A screen that is not a place passes none, and gets no navigation. */
export interface PlaceChrome {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly route: RouteName;
}

/** What the frame of a flow needs: only the account it is about, shown and not to be pressed, so that nobody leaves a
 * ceremony half done. */
export interface FlowChrome {
  readonly identity: Identity;
  readonly secret: Secret;
}

/** Inside the page that asked: no frame of its own, only whose wallet this is and where it is served from. */
function FramedPage({ column, children }: { readonly column: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className="min-h-svh bg-background text-foreground" data-framed>
      <main className="px-4 py-4 outline-none" tabIndex={-1} data-page-body>
        <div className={`${column} flex flex-col gap-4`}>
          <p className="m-0 text-xs text-muted-foreground" data-framed-origin>
            Your wallet, served from <span className="font-mono">{ORIGIN}</span>
          </p>
          {children}
        </div>
      </main>
    </div>
  );
}

/** The frame of a screen: with navigation around a place, and without it around one task or a dead end. */
export function Shell({
  children,
  narrow,
  widePage,
  place,
  flow,
  bare
}: {
  readonly children: ReactNode;
  /** A column for one task: the entry screens and the ceremonies. */
  readonly narrow?: boolean;
  /** Carried by `app.tsx` for `#/kit` alone, which lays out wide specimens. */
  readonly bare?: boolean;
  readonly widePage?: boolean;
  readonly place?: PlaceChrome;
  readonly flow?: FlowChrome;
}): ReactNode {
  const { phase, lock } = useSession();
  const { theme, choice, setChoice } = useTheme();

  /* The column keeps a screen of reading, or of one task, from running the width of a monitor. */
  const column =
    narrow === true ? 'mx-auto w-full max-w-md' : widePage === true ? 'mx-auto w-full' : 'mx-auto w-full max-w-2xl';

  if (bare === true) return <FramedPage column={column}>{children}</FramedPage>;

  /* No menu: the wallet's name and network stand for a title, and the chip and Lock for a way out. */
  if (!place) {
    return (
      <FocusedLayout
        title={
          <span className="flex items-center gap-3">
            <a className="wordmark" href={hrefOf('home')}>
              <Moon />
              Midnight Identity
            </a>
            <Badge variant="outline" className="font-mono font-normal text-muted-foreground">
              {NETWORK}
            </Badge>
          </span>
        }
        exit={
          <span className="flex items-center gap-2">
            {/* Identity, not navigation. Rendered only where an account
                exists to name - never on welcome, unlock or recover. */}
            {flow !== undefined && <FlowAccountChip identity={flow.identity} secret={flow.secret} />}
            {phase.name === 'unlocked' && (
              <Button type="button" variant="outline" onClick={lock}>
                Lock
              </Button>
            )}
          </span>
        }
      >
        {/* Focusable so navigation can move the keyboard and the screen reader
            to the new screen, which is what a page load would have done. */}
        <div className={`${column} outline-none`} tabIndex={-1} data-page-body>
          {children}
        </div>
        <Foot />
      </FocusedLayout>
    );
  }

  return (
    <PlaceFrame
      place={place}
      theme={theme}
      choice={choice}
      onTheme={setChoice}
      onLock={phase.name === 'unlocked' ? lock : null}
      column={column}
    >
      {children}
    </PlaceFrame>
  );
}

/** A place: the sidebar, which keeps the person's choice to fold it, the header, the page and the phone's bar. */
function PlaceFrame({
  place,
  theme,
  choice,
  onTheme,
  onLock,
  column,
  children
}: {
  readonly place: PlaceChrome;
  readonly theme: Theme;
  readonly choice: ThemeChoice;
  readonly onTheme: (next: ThemeChoice) => void;
  readonly onLock: (() => void) | null;
  readonly column: string;
  readonly children: ReactNode;
}): ReactNode {
  const rail = useRail();
  const { collapsed, toggle } = rail;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'b' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
  return (
    <SidebarProvider
      /* The sidebar, and the space it holds beside the page, never reach a printed sheet. */
      className="print:**:data-[slot=sidebar]:hidden"
      open={!collapsed}
      onOpenChange={(open) => {
        if (open === collapsed) toggle();
      }}
    >
      <Rail
        current={place.route}
        identity={place.identity}
        secret={place.secret}
        theme={theme}
        choice={choice}
        onTheme={onTheme}
        onLock={onLock}
      />
      <SidebarInset className="min-w-0 outline-none" tabIndex={-1} data-page-body>
        <PlaceHead place={place} theme={theme} choice={choice} onTheme={onTheme} onLock={onLock} />
        <div className="flex-1">
          <PageLayout>
            <div className={column}>{children}</div>
          </PageLayout>
        </div>
        <Foot />
        <BottomBar current={place.route} />
      </SidebarInset>
    </SidebarProvider>
  );
}

/** Folds the sidebar, saying which way it will go. It names its own `data-slot`, which the tooltip would replace. */
function FoldControl(): ReactNode {
  const { open } = useSidebar();
  const label = open ? 'Hide the sidebar' : 'Show the sidebar';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <SidebarTrigger
          type="button"
          data-slot="sidebar-trigger"
          aria-label={label}
          aria-expanded={open}
          className="hidden md:inline-flex"
        />
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** A place's header. On a phone, where there is no sidebar, it also carries the account chip, the theme and Lock. */
function PlaceHead({
  place,
  theme,
  choice,
  onTheme,
  onLock
}: {
  readonly place: PlaceChrome;
  readonly theme: Theme;
  readonly choice: ThemeChoice;
  readonly onTheme: (next: ThemeChoice) => void;
  readonly onLock: (() => void) | null;
}): ReactNode {
  return (
    <header
      className={[
        'sticky top-0 z-20 flex min-h-12 shrink-0 items-center gap-2 rounded-t-xl border-b py-1',
        'bg-background/95 px-3 backdrop-blur-sm',
        'print:hidden'
      ].join(' ')}
    >
      <FoldControl />
      <Separator orientation="vertical" className="me-1 hidden data-vertical:h-4 data-vertical:self-center md:block" />
      <span className="flex min-w-0 flex-1 md:hidden">
        <AccountChip identity={place.identity} secret={place.secret} variant="bar" />
      </span>
      <span className="hidden flex-1 md:block" />
      <Badge variant="outline" className="shrink-0 font-mono font-normal text-muted-foreground">
        {NETWORK}
      </Badge>
      <Button asChild variant="ghost" size="icon" className="text-muted-foreground">
        <a href={hrefOf('profile')} aria-label="My profile" title="My profile">
          <Glyph icon={GLYPH.details} />
        </a>
      </Button>
      <div className="flex shrink-0 items-center gap-1 md:hidden">
        <ThemePicker choice={choice} theme={theme} onChoose={onTheme} />
        {onLock !== null && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onLock}
            aria-label="Lock the wallet"
            title="Lock the wallet"
            className="text-muted-foreground"
          >
            <Glyph icon={LOCK} />
          </Button>
        )}
      </div>
    </header>
  );
}
