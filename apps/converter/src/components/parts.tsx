/** The small parts every screen of this page is drawn with: the mark, a coin, a panel, a note and a line. */
import { Alert02Icon, CheckmarkBadge01Icon, HelpCircleIcon, InformationCircleIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Alert, AlertDescription, AlertTitle } from 'vaults-ui/components/alert';
import { Badge } from 'vaults-ui/components/badge';
import { useText } from 'vaults-ui/i18n/provider';

export const Icon = ({ icon, className = 'size-4' }: { icon: IconSvgElement; className?: string }) => (
  <HugeiconsIcon icon={icon} strokeWidth={2} className={className} aria-hidden />
);

/** The mark of this page: one coin, half open and half closed. */
export const Mark = ({ className = 'size-6' }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden>
    <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="2" />
    <path d="M 12 2.5a9.5 9.5 0 0 1 0 19z" fill="currentColor" />
  </svg>
);

/** A token as it stands in public, an open ring; or in private, a closed disc. */
export const Coin = ({
  letter,
  closed = false,
  size = 'size-8'
}: {
  letter: string;
  closed?: boolean;
  size?: string;
}) => (
  <span
    aria-hidden
    className={`flex ${size} shrink-0 items-center justify-center rounded-full text-[0.7rem] font-semibold ${
      closed ? 'bg-foreground text-background' : 'border-2 border-foreground/70 text-foreground'
    }`}
  >
    {letter}
  </span>
);

export const Side = ({ of }: { of: 'public' | 'private' }) => {
  const t = useText();
  return <Badge variant="outline">{t(`form.${of}`)}</Badge>;
};

/** Whether somebody we trust confirmed who issues the token. */
export const VerifiedMark = ({ verified }: { verified: boolean }) => {
  const t = useText();
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium">
      <Icon icon={verified ? CheckmarkBadge01Icon : HelpCircleIcon} className="size-3.5" />
      {t(verified ? 'form.verified' : 'form.unverified')}
    </span>
  );
};

export function Note({
  tone = 'info',
  title,
  children,
  action
}: {
  tone?: 'info' | 'warn' | 'bad';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Alert role={tone === 'bad' ? 'alert' : 'status'} variant={tone === 'warn' ? 'warning' : 'default'}>
      <Icon icon={tone === 'info' ? InformationCircleIcon : Alert02Icon} />
      {title === undefined ? null : (
        <AlertTitle className={tone === 'bad' ? 'text-destructive' : ''}>{title}</AlertTitle>
      )}
      <AlertDescription className="flex min-w-0 flex-col gap-2 text-foreground/80">
        {children}
        {action === undefined ? null : <div className="flex flex-wrap gap-2 pt-1">{action}</div>}
      </AlertDescription>
    </Alert>
  );
}

export const Panel = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <section
    className={`flex min-w-0 flex-col gap-4 rounded-2xl bg-background p-4 shadow-sm ring-1 ring-foreground/10 md:p-5 ${className}`}
  >
    {children}
  </section>
);

export const Line = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-4">
    <dt className="shrink-0 text-muted-foreground">{name}</dt>
    <dd className="min-w-0 text-end wrap-anywhere">{children}</dd>
  </div>
);

/** The heading of what has taken the form's place, which takes the focus unless a window over the page holds it. */
export function Heading({ children }: { children: ReactNode }) {
  const own = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement?.closest('[role="dialog"]') == null) own.current?.focus();
  }, []);
  return (
    <h1
      ref={own}
      tabIndex={-1}
      className="font-heading text-xl font-semibold tracking-tight wrap-anywhere outline-none"
    >
      {children}
    </h1>
  );
}

/** A dialog on a phone is a sheet at the foot of the screen. */
export const SHEET =
  'max-h-[92svh] overflow-y-auto max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none';
