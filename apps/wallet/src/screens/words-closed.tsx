/** What the page of a wallet's words says before it shows any. */
import type { ReactNode } from 'react';
import { Button, Card, CardContent, useText } from 'vaults-ui';

import { useWaysBack } from '../accounts/can-come-back.js';
import { walletNameOf } from '../accounts/wallet-names.js';
import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { NoPasskeyHere } from './unlock.js';

/** How a person leaves the page before they are done with it. */
export interface WayOut {
  readonly waiting: boolean;
  readonly onLater?: () => void;
}

/** Later, or back to the tab where a company waits. */
export function LeaveIt({ out }: { readonly out: WayOut }): ReactNode {
  const say = useText();
  if (out.waiting)
    return (
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          window.close();
        }}
      >
        {say('words.close')}
      </Button>
    );
  if (out.onLater !== undefined)
    return (
      <Button type="button" variant="ghost" onClick={out.onLater}>
        {say('words.later')}
      </Button>
    );
  return (
    <Button asChild variant="ghost">
      <a href={hrefOf('home')}>{say('words.later')}</a>
    </Button>
  );
}

export function WhoseWords({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const name = walletNameOf(walletId);
  return name === null ? null : (
    <p className="m-0 text-sm font-medium" data-whose-words>
      {say('words.whose', { name })}
    </p>
  );
}

/** For a page opened from a company's window: whose words these are, and that the company waits. */
function WaitingElsewhere({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const name = walletNameOf(walletId);
  const waits = say('words.waiting');
  return (
    <StatusAlert role={null} title={name === null ? waits : say('words.whose', { name })}>
      {name === null ? undefined : waits}
    </StatusAlert>
  );
}

const Step = ({ title, why }: { readonly title: string; readonly why: string }): ReactNode => (
  <div>
    <p className="m-0 font-medium">{title}</p>
    <p className="m-0 text-sm text-muted-foreground">{why}</p>
  </div>
);

export function ClosedPage({
  walletId,
  hasPasskey,
  asking,
  notUsed,
  problem,
  show,
  out
}: {
  readonly walletId: string;
  readonly hasPasskey: boolean;
  readonly asking: boolean;
  readonly notUsed: boolean;
  readonly problem: string | null;
  readonly show: () => void;
  readonly out: WayOut;
}): ReactNode {
  const say = useText();
  const again = useWaysBack(walletId).words !== null;
  return (
    <div className="flex flex-col gap-4">
      {out.waiting ? <WaitingElsewhere walletId={walletId} /> : <WhoseWords walletId={walletId} />}
      <h1 className="m-0">{say(again ? 'words.again' : 'words.title')}</h1>
      <p className="m-0 text-muted-foreground">{say(again ? 'words.again-what' : 'words.what')}</p>
      {hasPasskey ? (
        <>
          {!again && (
            <StatusAlert tone="warning" role={null} title={say('words.without')}>
              {say('words.without-why')}
            </StatusAlert>
          )}
          <Card>
            <CardContent className="flex flex-col gap-3">
              <Step title={say('words.paper')} why={say('words.paper-then')} />
              <Step title={say('words.passkey-first')} why={say('words.passkey-why')} />
            </CardContent>
          </Card>
          {notUsed && <PasskeyNotUsed nothingWas="shown" walletId={walletId} />}
          <ErrorNote message={problem} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={asking} onClick={show}>
              {say(notUsed ? 'words.try-again' : 'words.show')}
            </Button>
            <LeaveIt out={out} />
          </div>
        </>
      ) : (
        <NoPasskeyHere />
      )}
    </div>
  );
}

export function NoSuchWallet(): ReactNode {
  const say = useText();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="m-0">{say('words.not-here')}</h1>
      <p className="m-0 text-muted-foreground">{say('words.not-here-how')}</p>
      <div>
        <Button asChild>
          <a href={hrefOf('home')}>{say('words.to-wallet')}</a>
        </Button>
      </div>
    </div>
  );
}

/** Another wallet is open here, and only one is open at a time: that one is locked the way every wallet is. */
export function OpenThisOne({ walletId, lock }: { readonly walletId: string; readonly lock: () => void }): ReactNode {
  const say = useText();
  return (
    <div className="flex flex-col gap-4">
      <WhoseWords walletId={walletId} />
      <h1 className="m-0">{say('words.again')}</h1>
      <p className="m-0 text-muted-foreground">{say('words.another-open')}</p>
      <div>
        <Button type="button" onClick={lock}>
          {say('words.open-this')}
        </Button>
      </div>
    </div>
  );
}
