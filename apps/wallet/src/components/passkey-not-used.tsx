/** What a person is told where they were, when the passkey asked of them again was not used. */
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { StatusAlert } from './status.js';

export function PasskeyNotUsed({
  nothingWas,
  walletId,
  children
}: {
  readonly nothingWas: 'sent' | 'made' | 'shown' | 'made-again';
  readonly walletId: string;
  /** What stands all the same. */
  readonly children?: ReactNode;
}): ReactNode {
  const say = useText();
  const back = canComeBack(useWaysBack(walletId));
  return (
    <StatusAlert role="status" title={say(`passkey.not-used.${nothingWas}`)}>
      {children}
      {back === 'no' ? say('passkey.not-used.and-lost') : undefined}
    </StatusAlert>
  );
}
