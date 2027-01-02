/** The last minute before an open wallet locks itself, said over whatever screen is shown. */
import type { ReactNode } from 'react';
import { Button, useText } from 'vaults-ui';

import { useSession } from '../session.js';

/**
 * It lies over the page and moves nothing, so a press already on its way lands where it was meant. Its container is on
 * the page from the start, since a screen reader speaks what changes inside one and not a container that appears.
 */
export function LockingSoon(): ReactNode {
  const say = useText();
  const { soon, stayOpen } = useSession().idle;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4 print:hidden" role="status">
      {soon && (
        <div
          className="pointer-events-auto flex items-center gap-3 rounded-lg border bg-background px-4 py-2 text-sm shadow-lg"
          data-locking-soon
        >
          {say('idle.soon')}
          <Button type="button" size="sm" variant="outline" onClick={stayOpen}>
            {say('idle.stay')}
          </Button>
        </div>
      )}
    </div>
  );
}
