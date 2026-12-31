/** What a person is told where they were, when the passkey asked of them again was not used. */
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { StatusAlert } from './status.js';

export function PasskeyNotUsed({
  nothingWas,
  walletId
}: {
  readonly nothingWas: 'sent' | 'made' | 'shown';
  readonly walletId: string;
}): ReactNode {
  const say = useText();
  const back = canComeBack(useWaysBack(walletId));
  return (
    <StatusAlert role="status" title={say(`passkey.not-used.${nothingWas}`)}>
      {back === 'no' ? say('passkey.not-used.and-lost') : undefined}
    </StatusAlert>
  );
}
