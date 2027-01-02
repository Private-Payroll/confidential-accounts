/** The locked screen. A passkey the wallet has, its words or its pieces open it, and nothing here makes a passkey. */
import type { ComponentProps, ReactNode } from 'react';
import { useState, useSyncExternalStore } from 'react';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { walletNameOf } from '../accounts/wallet-names.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote, Moon, StatusNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { AddAnotherWallet, WalletsHere } from './wallets-here.js';

/** Whether this browser can still read a passkey of the wallet, followed as another tab brings one. */
const useHasPasskey = (walletId: string): boolean => {
  const store = walletStore();
  return useSyncExternalStore(store.subscribe, () => store.passkeysOf(walletId).length > 0);
};

export function Unlock(): ReactNode {
  const { walletId } = useSession();
  const name = walletNameOf(walletId);
  const say = useText();
  const hasPasskey = useHasPasskey(walletId);
  return (
    <div className="flex flex-col gap-5">
      <div className="hero">
        <Moon large />
        <h1>{say('locked.title')}</h1>
        {name !== null && (
          <p data-whole-wallet="">
            <strong>{name}</strong>
          </p>
        )}
        {hasPasskey && <OpenIt />}
      </div>
      {hasPasskey ? <IfItIsLost walletId={walletId} /> : <NoPasskeyHere />}
      <AddAnotherWallet />
    </div>
  );
}

/** The one press that opens it, with what came of the last one where the person is. */
function OpenIt(): ReactNode {
  const say = useText();
  const { phase, unlock, passkeyRefused, busy, error, wallets } = useSession();
  const notUsed = passkeyRefused === 'not-used';
  const itself = phase.name === 'locked' && phase.itself === true;
  return (
    <>
      {itself && !notUsed && <p className="lede">{say('locked.itself')}</p>}
      {notUsed && <StatusAlert role="status" title={say('locked.not-used')} />}
      <div className="actions">
        <Button type="button" size="lg" disabled={busy !== null} onClick={() => void unlock()}>
          {say(notUsed ? 'locked.try-again' : 'locked.unlock')}
        </Button>
        <StatusNote message={busy} />
        {!notUsed && <ErrorNote message={error} />}
      </div>
      {wallets.length > 1 && (
        <p className="m-0 text-sm text-muted-foreground">{say('locked.several', { count: wallets.length })}</p>
      )}
      <WalletsHere />
    </>
  );
}

/**
 * The way to the words and the pieces. It also ends the page of a wallet that came back, which has the same address.
 */
function UseWords(props: ComponentProps<'a'>): ReactNode {
  const say = useText();
  const { doneComingBack } = useSession();
  return (
    <a {...props} href={hrefOf('recover')} onClick={doneComingBack}>
      {say('locked.use-words')}
    </a>
  );
}

const Ways = ({ firstIs }: { readonly firstIs: 'default' | 'outline' }): ReactNode => {
  const say = useText();
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant={firstIs}>
        <UseWords />
      </Button>
      <Button asChild variant="outline">
        <a href={hrefOf('add-device')}>{say('locked.other-device')}</a>
      </Button>
    </div>
  );
};

/**
 * What to do when the passkey is gone. Where nothing on record would bring the wallet back, it is said before the
 * passkey is lost.
 */
function IfItIsLost({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const comesBack = canComeBack(useWaysBack(walletId)) === 'yes';
  if (!comesBack)
    return (
      <>
        <StatusAlert tone="warning" role={null} title={say('locked.keep-safe')}>
          {say('locked.no-way-back')}
        </StatusAlert>
        <Ways firstIs="outline" />
      </>
    );
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {say('locked.lost')}
        </CardTitle>
        <CardDescription>{say('locked.lost-how')}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline">
          <UseWords />
        </Button>
      </CardContent>
    </Card>
  );
}

export function NoPasskeyHere(): ReactNode {
  const say = useText();
  const { wallets } = useSession();
  const [others, setOthers] = useState(false);
  return (
    <>
      <StatusAlert tone="warning" role={null} title={say('locked.none-known')}>
        {say('locked.none-known-how')}
      </StatusAlert>
      <Ways firstIs="default" />
      {others ? (
        <WalletsHere />
      ) : (
        wallets.length > 1 && (
          <div>
            <Button type="button" variant="ghost" onClick={() => setOthers(true)}>
              {say('locked.open-another')}
            </Button>
          </div>
        )
      )}
    </>
  );
}
