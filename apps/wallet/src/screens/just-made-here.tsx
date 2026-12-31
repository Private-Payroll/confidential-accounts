/** Above a company's ask, the one line about a wallet made in its window: the ask goes on, and nothing more is pressed.
 * An ask that money comes by has its own notice, and says this only where that one is not drawn. */
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { StatusAlert } from '../components/status.js';
import { ORIGIN } from '../page-origin.js';
import { wordsHref } from '../routes.js';
import { useSession } from '../session.js';

export function JustMadeHere(): ReactNode {
  const { justMade, walletId } = useSession();
  return justMade === walletId ? <ItsWords walletId={walletId} /> : null;
}

function ItsWords({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  if (canComeBack(useWaysBack(walletId)) === 'yes') return null;
  return (
    <StatusAlert tone="warning" role={null} title={say('just-made.title')}>
      {say('just-made.why')}{' '}
      <a href={`${ORIGIN}/${wordsHref(walletId, { waiting: true })}`} target="_blank" rel="noopener noreferrer">
        {say('just-made.words')}
      </a>{' '}
      {say('just-made.where', { host: new URL(ORIGIN).host })}
    </StatusAlert>
  );
}
