/**
 * Warns about conversions that came with the wallet but were not kept, because another of the same token is on its way
 * here. Without this, nobody would know of them.
 */
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { StatusAlert } from './status.js';

export function ConversionsMissed({ count }: { readonly count: number }): ReactNode {
  const say = useText();
  if (count === 0) return null;
  return (
    <StatusAlert tone="warning" role={null} title={say('came-with.conversions-missed', { count })}>
      {say('came-with.conversions-missed-what')}
    </StatusAlert>
  );
}
