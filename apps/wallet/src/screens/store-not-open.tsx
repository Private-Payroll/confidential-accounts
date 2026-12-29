// What a person sees while this browser's wallets are being read, and why when they cannot be.
import type { StorageFailure } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Button, useText } from 'vaults-ui';

import { Moon } from '../components/ui.js';
import { useSession } from '../session.js';

/** The wallets are being read: it ends within five seconds, in the wallet or in why not. */
export function StoreOpening(): ReactNode {
  const say = useText();
  return (
    <div className="hero" data-store-opening>
      <Moon large />
      <p className="lede" role="status">
        {say('store.opening')}
      </p>
    </div>
  );
}

/** The refusals with words of their own; any other is the browser's own refusal. */
const NAMED: ReadonlySet<StorageFailure> = new Set<StorageFailure>(['held-up', 'newer', 'full']);

/** Why this browser gave no wallet to read, and what to do. */
export function StoreClosed({ code }: { readonly code: StorageFailure }): ReactNode {
  const say = useText();
  const { tryAgain } = useSession();
  const why = NAMED.has(code) ? code : 'refused';
  return (
    <div className="hero" data-store-closed={why}>
      <Moon large />
      <h1>{say(`store.${why}.title`)}</h1>
      <p className="lede">{say(`store.${why}.says`)}</p>
      <div className="actions">
        {why === 'newer' ? (
          <Button
            type="button"
            size="lg"
            onClick={() => {
              window.location.reload();
            }}
          >
            {say('store.reload')}
          </Button>
        ) : (
          <Button type="button" size="lg" onClick={tryAgain}>
            {say('store.try-again')}
          </Button>
        )}
      </div>
    </div>
  );
}
