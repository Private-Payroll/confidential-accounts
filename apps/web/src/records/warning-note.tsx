/** What a person should know of their company before they go on: said, and never in the way of anything. */
import { Alert02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from 'vaults-ui';

export function WarningNote({
  title,
  children,
  ...marks
}: {
  title: string;
  children: ReactNode;
  'data-one-key'?: 'company' | 'vault';
  'data-super-admins-warning'?: string;
}) {
  return (
    <Alert variant="warning" role="status" {...marks}>
      <HugeiconsIcon icon={Alert02Icon} aria-hidden />
      <AlertTitle className="text-foreground">{title}</AlertTitle>
      <AlertDescription className="text-foreground">{children}</AlertDescription>
    </Alert>
  );
}
