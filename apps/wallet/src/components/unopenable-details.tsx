/** What a screen shows when a wallet cannot read its saved details. */
import type { StorageFailure } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { StatusAlert } from './status.js';

/** A wallet that cannot read its own saved details: why, and for good damage the way to go on. */
export function UnopenableDetails({
  code,
  children
}: {
  readonly code: StorageFailure;
  /** What was not done because of it. */
  readonly children: string;
}): ReactNode {
  const say = useText();
  return (
    <StatusAlert tone="danger" title={say('details.unopenable.title')}>
      <p className="m-0" data-unopenable-why>
        {say(`store.${code}.says`)}
      </p>
      <p className="m-0">{children}</p>
      {(code === 'damaged' || code === 'unopenable') && <p className="m-0">{say('details.unopenable.way-on')}</p>}
    </StatusAlert>
  );
}
