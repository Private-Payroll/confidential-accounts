/** The home screen of an open wallet. */
import type { Identity, Secret } from 'midnight-identity';
import { enoughLeft, walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';

import { canComeBack, useWaysBack } from '../accounts/can-come-back.js';
import { ownedAddressFor } from '../accounts/owned-address.js';
import { piecesOf } from '../accounts/pieces.js';
import { displayNameOf } from '../accounts/subwallets.js';
import { nameAccount } from '../accounts/wallet-names.js';
import { beganAs } from '../accounts/wallets-held.js';
import { InboxCard } from '../components/inbox-card.js';
import { StatusAlert } from '../components/status.js';
import { NoWayBackNotice } from '../components/ways-back.js';
import { NETWORK } from '../config.js';
import { hrefOf } from '../routes.js';
import { useWallets } from '../shell/wallets.js';
import { HeroCard } from './home-hero.js';
import { PendingSendsCard } from './home-payments.js';
import { PairedUnknownCard, SecuredCard, SetUp, ThisDeviceCard } from './home-securing.js';
import { QuickActions } from './home-shortcuts.js';
import { AllWalletsCard, RecentActivity } from './home-wallet-cards.js';

/** The money in an open wallet, what can be done with it, and first of all whether the wallet is secured. */
export function Home({ identity, secret }: { readonly identity: Identity; readonly secret: Secret }): ReactNode {
  const { names, account } = useWallets(secret);
  const walletId = useMemo(() => walletIdOf(secret), [secret]);

  /* A printed sheet does not follow a new name, so a rename on a secured wallet says that the sheet is out of date. */
  const [sheetStale, setSheetStale] = useState(false);
  /* Bumped whenever a sync establishes a number, so the all-wallets card
   * re-reads its checkpoint summaries without owning the sync itself. */
  const [checkpointsChanged, setCheckpointsChanged] = useState(0);

  const rename = async (name: string): Promise<void> => {
    await nameAccount(walletId, account, name);
    if (piecesOf(walletId) !== null) setSheetStale(true);
  };

  const name = displayNameOf(account, names);
  /* The one way from an account to an address to show: it carries its owner, so no address is drawn without a name. */
  const owned = useMemo(() => ownedAddressFor(identity, account, names, NETWORK), [identity, account, names]);
  const ways = useWaysBack(walletId);
  const back = canComeBack(ways);
  const arrived = back === 'not-known' ? beganAs(walletId, 'paired') : null;

  return (
    <div className="flex flex-col gap-4">
      {/* The switch, said out loud for a screen reader; the hero above says it
       * by changing name and colour. */}
      <div role="status" aria-live="polite" className="visually-hidden">
        {`Now showing ${name}`}
      </div>

      {sheetStale && (
        <StatusAlert tone="warning" title="Your printed sheet of pieces is now out of date">
          It was made before this name.{' '}
          <a className="text-primary underline-offset-4 hover:underline" href={hrefOf('secure')}>
            Reprint it from the securing screen.
          </a>{' '}
          The pieces themselves are untouched; only the names on the paper age.
        </StatusAlert>
      )}

      {/* What can cost everything comes first, above the actions and the money. */}
      {back === 'no' && <NoWayBackNotice walletId={walletId} ways={ways} />}

      <QuickActions owned={owned} walletId={walletId} />

      <HeroCard
        key={account}
        identity={identity}
        secret={secret}
        owned={owned}
        names={names}
        onRename={rename}
        onEstablished={() => setCheckpointsChanged((n) => n + 1)}
      />

      {/* A payment on its way shows under the balance, and nothing shows when there is none. */}
      <PendingSendsCard identity={identity} secret={secret} />

      {/* What waits in another place. It approves nothing, and it says so where nothing waits. */}
      <InboxCard />

      <RecentActivity />

      {ways.pieces !== null && enoughLeft(ways.pieces) && <SecuredCard setup={ways.pieces} />}
      {arrived !== null && <PairedUnknownCard at={arrived.at} />}

      <ThisDeviceCard secret={secret} />

      <SetUp walletId={walletId} ways={ways} isSaid={back === 'no'} />

      <AllWalletsCard identity={identity} secret={secret} names={names} changed={checkpointsChanged} />
    </div>
  );
}
