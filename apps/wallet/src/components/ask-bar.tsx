import type { ReactNode } from 'react';
import { cn } from 'vaults-ui/lib/utils';

/**
 * The buttons that answer a window, kept in sight at the bottom however long the window is. `app.css` keeps what is
 * scrolled into view from ending up behind them.
 */
export function AskBar({
  buttons,
  className,
  children
}: {
  readonly buttons: ReactNode;
  readonly className?: string;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <div
      className={cn(
        'sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-border bg-background px-1 py-3',
        className
      )}
      data-ask-actions
      data-ask-bar
    >
      <div className="flex flex-wrap gap-2">{buttons}</div>
      {children}
    </div>
  );
}

/**
 * The bar that holds Stop. It is the same height while steps run and while one asks, so a press meant for Stop does not
 * miss it.
 */
export function StopBar({
  buttons,
  children
}: {
  readonly buttons: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <AskBar buttons={buttons} className="mt-auto">
      <div className="min-h-8 text-xs text-muted-foreground *:m-0 *:text-xs">{children}</div>
    </AskBar>
  );
}
