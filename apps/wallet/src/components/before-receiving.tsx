/** What Receive says to a person whose wallet has no way back, before the addresses and above them. */
import { WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { useDrawn } from '../accounts/drawn.js';
import { wordsHref } from '../routes.js';
import { StatusAlert } from './status.js';

/** What Receive shows first in a wallet with no way back, until the person says to show the addresses all the same. */
export function useReceiveFirst(walletId: string): {
  readonly asks: boolean;
  readonly line: boolean;
  readonly showAnyway: () => void;
} {
  const [shown, setShown] = useState<string | null>(null);
  const none = canComeBack(useWaysBack(walletId)) === 'no';
  const told = useDrawn(walletId, 'toldNoWayBack');
  const isTold = shown === walletId || (told !== null && told.length > 0);
  return {
    asks: none && !isTold,
    line: none && isTold,
    showAnyway: () => {
      setShown(walletId);
      const row = { kind: WalletKinds.toldNoWayBack };
      walletStore()
        .of(walletId)
        .change([row], () => ({ put: [{ ...row, value: { at: Date.now() } }], answer: undefined }))
        .catch((cause: unknown) => {
          console.warn('That this was said was not kept, so it is said again next time.', cause);
        });
    }
  };
}

/** Drawn in place of the addresses, which one press then shows. */
export function BeforeReceiving({
  walletId,
  showAnyway,
  back
}: {
  readonly walletId: string;
  readonly showAnyway: () => void;
  readonly back: () => void;
}): ReactNode {
  const say = useText();
  return (
    <>
      <StatusAlert tone="warning" title={say('way-back.none')}>
        {say('way-back.none-why')}
      </StatusAlert>
      <p className="m-0 text-sm text-muted-foreground">{say('before-money.receive')}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <a href={wordsHref(walletId)}>{say('before-money.words-first')}</a>
        </Button>
        <Button type="button" variant="outline" onClick={showAnyway}>
          {say('before-money.show-anyway')}
        </Button>
      </div>
      <div>
        <Button type="button" variant="ghost" onClick={back}>
          {say('before-money.back')}
        </Button>
      </div>
    </>
  );
}

/** The one line that stays above the addresses of a wallet with no way back. */
export function StillNoWayBack({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  return (
    <p className="m-0 text-sm text-warn" data-no-way-back>
      {say('way-back.none')}{' '}
      <a className="text-warn underline underline-offset-4" href={wordsHref(walletId)}>
        {say('way-back.write-words')}
      </a>
    </p>
  );
}
