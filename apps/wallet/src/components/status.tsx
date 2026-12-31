import type { HTMLAttributes, ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle, Badge } from 'vaults-ui';
import { cn } from 'vaults-ui/lib/utils';

import type { IconSvgElement } from '../glyphs.js';
import { GLYPH, Glyph } from '../glyphs.js';

/** The kit's alert and badge in the wallet's own statuses, which the kit carries in part: its `warning`, and `destructive` for danger. */

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

/* On a tinted ground the muted grey is too faint to read, so the text there takes the page's own colour. */
const READ_ON_A_TINT = 'text-foreground *:data-[slot=alert-description]:text-foreground';

const TONE: Record<AlertTone, string> = {
  info: '*:[svg]:text-primary',
  success: `border-good/45 bg-good-dim *:[svg]:text-good ${READ_ON_A_TINT}`,
  warning: '*:data-[slot=alert-title]:text-foreground *:data-[slot=alert-description]:text-foreground',
  danger: `border-destructive/40 bg-destructive/10 *:[svg]:text-destructive ${READ_ON_A_TINT}`
};

const VARIANT = { info: 'default', success: 'default', warning: 'warning', danger: 'destructive' } as const;

const SEVERITY_GLYPH: Record<AlertTone, IconSvgElement> = {
  info: GLYPH.info,
  success: GLYPH.success,
  warning: GLYPH.warning,
  danger: GLYPH.danger
};

/* A danger interrupts, a warning is announced politely, the rest is read in its place; `null` means no role at all. */
const DEFAULT_ROLE: Record<AlertTone, string | undefined> = {
  info: undefined,
  success: undefined,
  warning: 'status',
  danger: 'alert'
};

export function StatusAlert({
  tone = 'info',
  title,
  children,
  role,
  className
}: {
  readonly tone?: AlertTone;
  readonly title?: ReactNode;
  readonly children?: ReactNode;
  readonly role?: string | null;
  readonly className?: string;
}): ReactNode {
  return (
    <Alert
      variant={VARIANT[tone]}
      role={role === undefined ? DEFAULT_ROLE[tone] : (role ?? undefined)}
      data-tone={tone}
      className={cn(TONE[tone], className)}
    >
      <Glyph icon={SEVERITY_GLYPH[tone]} />
      {title !== undefined && <AlertTitle>{title}</AlertTitle>}
      {children !== undefined && <AlertDescription>{children}</AlertDescription>}
    </Alert>
  );
}

export type BadgeTone = 'neutral' | 'accent' | 'pending' | 'sent' | 'failed' | 'warning';

const BADGE: Record<BadgeTone, { readonly variant: 'outline' | 'secondary' | 'destructive'; readonly look: string }> = {
  neutral: { variant: 'outline', look: 'text-muted-foreground' },
  accent: { variant: 'secondary', look: '' },
  pending: { variant: 'outline', look: 'border-pending-border bg-pending-dim text-pending' },
  sent: { variant: 'outline', look: 'border-good/45 bg-good-dim text-good' },
  failed: { variant: 'destructive', look: '' },
  warning: { variant: 'outline', look: 'border-warn-border bg-warn-dim text-warn-text' }
};

export function StatusBadge({
  tone = 'neutral',
  className,
  ...rest
}: { readonly tone?: BadgeTone } & HTMLAttributes<HTMLSpanElement>): ReactNode {
  const { variant, look } = BADGE[tone];
  return <Badge variant={variant} data-tone={tone} className={cn(look, className)} {...rest} />;
}
