/** Conversions that came and are not kept here, since another of the same token is on its way: said, or nobody knows of them. */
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
