import { ArrowRight01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Collapsible } from 'radix-ui';
import type * as React from 'react';
import { cn } from 'vaults-ui/lib/utils';

/*
 * shadcn's trace, mirrored for a right-to-left language, with its waiting text at full contrast and no title cut off.
 * What it draws opens only to its own detail, so its lines are never links.
 */

function Trace({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="trace" className={cn('flex w-full min-w-0 flex-col gap-0.5', className)} {...props} />;
}

function TraceLine({
  className,
  status,
  ...props
}: React.ComponentProps<'span'> & { status?: 'running' | 'error' | 'pending' }) {
  return (
    <span
      data-slot="trace-line"
      data-status={status}
      className={cn(
        'group/trace-line flex w-fit max-w-full min-w-0 items-center gap-2 text-sm data-[status=error]:text-destructive data-[status=pending]:text-muted-foreground',
        className
      )}
      {...props}
    />
  );
}

function TraceIcon({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-icon"
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center text-xs [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  );
}

function TraceTitle({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="trace-title"
      className={cn('min-w-0 group-data-[status=running]/trace-line:shimmer', className)}
      {...props}
    />
  );
}

function TraceDescription({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="trace-description" className={cn('text-xs text-muted-foreground', className)} {...props} />;
}

function TraceCollapsible({ className, ...props }: React.ComponentProps<typeof Collapsible.Root>) {
  return (
    <Collapsible.Root
      data-slot="trace-collapsible"
      className={cn('flex w-full min-w-0 flex-col', className)}
      {...props}
    />
  );
}

function TraceCollapsibleTrigger({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Collapsible.Trigger>, 'asChild'>) {
  return (
    <Collapsible.Trigger
      data-slot="trace-collapsible-trigger"
      className={cn(
        'group/trace-trigger flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md py-1 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        className
      )}
      {...props}
    >
      {children}
      <HugeiconsIcon
        icon={ArrowRight01Icon}
        strokeWidth={2}
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground transition-transform group-has-data-[status=error]/trace-trigger:text-destructive group-aria-expanded/trace-trigger:rotate-90 motion-reduce:transition-none rtl:rotate-180 rtl:group-aria-expanded/trace-trigger:rotate-90"
      />
    </Collapsible.Trigger>
  );
}

function TraceCollapsibleContent({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof Collapsible.Content>, 'asChild'>) {
  return (
    <Collapsible.Content
      data-slot="trace-collapsible-content"
      className="min-w-0 overflow-hidden data-open:animate-collapsible-down data-closed:animate-collapsible-up motion-reduce:animate-none"
      {...props}
    >
      <div
        data-slot="trace-collapsible-inner"
        className={cn(
          'ms-2 mt-1 mb-2 min-w-0 border-s ps-4 pe-1 text-sm leading-relaxed wrap-break-word text-muted-foreground',
          className
        )}
      >
        {children}
      </div>
    </Collapsible.Content>
  );
}

export {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
};
