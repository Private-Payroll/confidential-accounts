// The settings section that forgets this wallet.
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Input, Label, Section, useText } from 'vaults-ui';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { wordsHref } from '../routes.js';
import { useSession } from '../session.js';

/** Forgets the open wallet. The person types the account's name, not the open wallet's. */
export function DangerSection({
  secret,
  account
}: {
  readonly secret: Secret;
  /** The main account's name, which names the whole account. */
  readonly account: string;
}): ReactNode {
  const { startOver, wallets } = useSession();
  const walletId = walletIdOf(secret);
  const others = wallets.filter(({ id }) => id !== walletId);
  const [typed, setTyped] = useState('');
  const armed = typed.trim() === account;

  return (
    <div data-danger-frame className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 md:p-5">
      <Section
        list={false}
        box={false}
        aria-label="Forget this wallet"
        data-tone="danger"
        title={<span className="text-destructive">Forget this wallet</span>}
        description={
          others.length === 0
            ? 'Takes this wallet off this browser. Nothing on the chain changes.'
            : `Takes this wallet off this browser. The other ${
                others.length === 1 ? 'wallet here is' : `${others.length} wallets here are`
              } untouched, and ` + 'nothing on the chain changes.'
        }
      >
        {others.length > 0 && <OthersStay others={others} />}
        <NoWayBackNote walletId={walletId} />

        <ClearsAndKeeps />

        <div className="max-w-prose">
          <Label htmlFor="forget-confirm" className="mb-2">
            Type your main account&rsquo;s name, <strong>{account}</strong>, to forget the whole wallet
          </Label>
          <Input
            id="forget-confirm"
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>

        <div>
          <Button type="button" variant="destructive" disabled={!armed} onClick={startOver}>
            Forget this wallet
          </Button>
        </div>
      </Section>
    </div>
  );
}

function OthersStay({ others }: { readonly others: ReturnType<typeof useSession>['wallets'] }): ReactNode {
  return (
    <p className="m-0 max-w-prose text-sm text-foreground">
      <strong>This is about this wallet only.</strong>{' '}
      {others.length === 1 ? 'The other wallet' : `The other ${others.length} wallets`} in this browser (
      {others.map((wallet, i) => wallet.name ?? `an unnamed wallet, number ${i + 1}`).join(', ')}){' '}
      {others.length === 1 ? 'stays' : 'stay'} exactly as
      {others.length === 1 ? ' it is' : ' they are'}, with{' '}
      {others.length === 1 ? 'its own passkey' : 'their own passkeys'}.
    </p>
  );
}

/** Whether the wallet can be brought back once it is forgotten here. */
export function NoWayBackNote({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const ways = useWaysBack(walletId);
  const back = canComeBack(ways);
  if (back === 'yes')
    return (
      <p className="m-0 max-w-prose text-sm text-foreground">
        {say(ways.words === null ? 'forget.back-by-pieces' : 'forget.back-by-words')}
      </p>
    );
  return (
    <p className="m-0 max-w-prose text-sm text-foreground">
      <strong>{say(back === 'no' ? 'forget.no-way-back' : 'forget.not-known')}</strong> {say('forget.lost-for-good')}{' '}
      <a className="text-primary underline-offset-4 hover:underline" href={wordsHref(walletId)}>
        {say('forget.words-first')}
      </a>
    </p>
  );
}

function ClearsAndKeeps(): ReactNode {
  const say = useText();
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div>
        <h3 className="m-0 mb-1 text-sm font-semibold text-foreground">What this clears</h3>
        <ul className="m-0 list-disc pl-5 text-sm text-muted-foreground">
          <li>this wallet, with every account in it</li>
          <li>the record of this browser&rsquo;s passkeys</li>
          <li>{say('forget.clears-ways-back')}</li>
          <li>when this browser got the wallet</li>
          <li>the name of this wallet and its accounts</li>
          <li>the saved balances</li>
          <li>your profile and the record of what you shared</li>
          <li>the key in this browser that unsealed it</li>
        </ul>
      </div>
      <div>
        <h3 className="m-0 mb-1 text-sm font-semibold text-foreground">What it does not</h3>
        <ul className="m-0 list-disc pl-5 text-sm text-muted-foreground">
          <li>the pieces themselves, wherever you placed them</li>
          <li>this wallet on any other device</li>
          <li>any other wallet in this browser</li>
          <li>anything on the chain, including money at your addresses</li>
          <li>{say('settings.forget.keeps-sends')}</li>
          <li>{say('settings.forget.keeps-secret')}</li>
          <li>your theme and sidebar</li>
        </ul>
      </div>
    </div>
  );
}
