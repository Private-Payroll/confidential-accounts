/** What home says about whether the wallet is secured. */
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, useText } from 'vaults-ui';

import type { WaysBack } from '../accounts/can-come-back.js';
import type { SecuredSetup } from '../accounts/pieces.js';
import { beganAs } from '../accounts/wallets-held.js';
import { OldSets, PieceRows } from '../components/piece-map.js';
import { WaysBackRows } from '../components/ways-back.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { day } from '../lib/day.js';

/** This wallet is on another device too. Whether it has pieces is written there, so neither a tick nor a warning
 * would be true. */
export function PairedUnknownCard({ at }: { readonly at: number }): ReactNode {
  const say = useText();
  return (
    <Card aria-label={say('home.paired.label')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {say('way-back.not-known', { day: day(at) })}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="m-0 text-sm text-muted-foreground">{say('home.paired.why')}</p>
        <p className="m-0 mt-3 text-xs text-muted-foreground">{say('way-back.paired-how')}</p>
      </CardContent>
    </Card>
  );
}

/** It says dated facts alone: a cut that was proved and read back, or a recovery from real pieces, which may not be
 * all of them. */
export function SecuredCard({ setup }: { readonly setup: SecuredSetup }): ReactNode {
  const say = useText();
  const facts = { day: day(setup.rebuiltAt), count: setup.pieces.length, needed: setup.threshold };
  return (
    <Card aria-label={say('home.pieces.title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="flex items-center gap-2">
          <span className="ok" aria-hidden="true">
            ✓
          </span>{' '}
          {say('home.pieces.title')}
        </CardTitle>
        <CardDescription>
          {say(setup.partial ? 'secure.secured.when-partial' : 'secure.secured.when', facts)}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <PieceRows pieces={setup.pieces} />
        <p className="m-0 mt-3 text-xs text-muted-foreground">{say('home.pieces.subwallets')}</p>
        <OldSets older={setup.superseded} />
      </CardContent>
    </Card>
  );
}

/** When this wallet began or arrived here. It shows no number of devices: no wallet can know how many hold it. */
export function ThisDeviceCard({ secret }: { readonly secret: Secret }): ReactNode {
  const made = beganAs(walletIdOf(secret), 'made');
  const linked = beganAs(walletIdOf(secret), 'paired');
  if (!made && !linked) return null;
  return (
    <Card aria-label="When this browser got this account">
      <CardContent className="flex items-center gap-3">
        <Glyph icon={GLYPH.wallet} className="size-5 text-muted-foreground" />
        <p className="m-0 text-sm text-foreground">
          {made ? `Created in this browser on ${day(made.at)}.` : `Linked on ${day(linked!.at)}.`}
        </p>
      </CardContent>
    </Card>
  );
}

/** The ways this wallet comes back, each with its door. Another device has no other door. */
export function SetUp({
  walletId,
  ways,
  isSaid
}: {
  readonly walletId: string;
  readonly ways: WaysBack;
  /** Whether the page's notice offers the words and the pieces already. */
  readonly isSaid: boolean;
}): ReactNode {
  const say = useText();
  return (
    <Card aria-label={say('way-back.title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {say('way-back.title')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <WaysBackRows walletId={walletId} ways={ways} isSaid={isSaid} />
        <p className="m-0 mt-3 text-xs text-muted-foreground">{say('way-back.another-wallet')}</p>
      </CardContent>
    </Card>
  );
}
