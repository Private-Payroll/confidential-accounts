/** A wallet that has come to this page and is not kept yet: its passkey is made here, and the two are kept together. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';

import { StatusAlert } from '../components/status.js';
import { ErrorNote, StatusNote, WalletNameField } from '../components/ui.js';
import { useFocusHere } from '../lib/focus-here.js';
import { useSession } from '../session.js';
import type { Arriving } from '../session/recovering.js';

export function ArrivingHere({ arriving }: { readonly arriving: Arriving }): ReactNode {
  const say = useText();
  const { finishArriving, stopArriving, wallets, busy, error, phase, lock } = useSession();
  const { how, isHere, name, notMade } = arriving;
  const [walletName, setWalletName] = useState('');
  const here = useFocusHere<HTMLHeadingElement>();
  if (phase.name === 'unlocked')
    return (
      <div className="flex flex-col gap-5" data-arriving={how}>
        <StatusAlert tone="success" role="status" title={say(`arriving.right.${how}`)} />
        <p className="m-0">{say('arriving.one-is-open')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={lock}>
            {say('arriving.first-lock')}
          </Button>
          <Button type="button" variant="ghost" onClick={stopArriving}>
            {say('arriving.stop')}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-5" data-arriving={how}>
      <StatusAlert tone="success" role="status" title={say(`arriving.right.${how}`)} />
      <h1 className="m-0 outline-none" {...here}>
        {say('arriving.title')}
      </h1>
      <p className="m-0 text-muted-foreground">{say('arriving.from-then')}</p>
      {notMade !== null && (
        <StatusAlert role="status" title={say('arriving.not-made')}>
          {say('arriving.not-made-what')}
        </StatusAlert>
      )}
      {notMade !== 'cancelled' && <ErrorNote message={error} />}
      {isHere ? (
        <p className="m-0 text-sm text-muted-foreground">{say('arriving.is-here')}</p>
      ) : (
        <>
          {wallets.length > 0 && (
            <p className="m-0 text-sm text-muted-foreground">{say('arriving.beside', { count: wallets.length })}</p>
          )}
          <WalletNameField
            atStart
            label={say('arriving.name')}
            hint={`${name === null ? '' : `${say('arriving.name-came', { name })} `}${say('arriving.name-why')}`}
            value={walletName}
            onChange={setWalletName}
          />
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy !== null} onClick={() => void finishArriving(walletName)}>
          {say('arriving.make')}
        </Button>
        <Button type="button" variant="ghost" disabled={busy !== null} onClick={stopArriving}>
          {say('arriving.stop')}
        </Button>
      </div>
      <StatusNote message={busy} />
    </div>
  );
}
