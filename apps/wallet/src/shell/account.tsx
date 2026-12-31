import type { Identity, Secret } from 'midnight-identity';
import { shortPayee } from 'midnight-identity';
import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { Button, SidebarMenuButton, useSidebar } from 'vaults-ui';

import type { OwnedAddress } from '../accounts/owned-address.js';
import { ownedAddressFor } from '../accounts/owned-address.js';
import { NETWORK } from '../config.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { Mark } from './mark.js';
import { AddressEnds, endsOf, WalletSwitcher } from './switcher.js';
import { useWallets } from './wallets.js';

/**
 * The chip that names the open account on every place, and the switcher behind it. It only reads which wallet is
 * open, from the record every switch writes.
 */

/**
 * The mark, the name and the ends of the address. The chip that can be pressed and the one that cannot draw the
 * same face, so an account is never named two ways.
 */
function ChipFace({
  owned,
  wallet
}: {
  readonly owned: OwnedAddress;
  /** The name of the whole wallet, or null for one without a name. */
  readonly wallet: string | null;
}): ReactNode {
  return (
    <>
      <Mark address={owned.address.bech32} account={owned.account} size={24} />
      <span className="min-w-0">
        {wallet !== null && (
          <span className="block truncate text-xs text-muted-foreground" data-whole-wallet="">
            {wallet}
          </span>
        )}

        <span className="block truncate text-sm font-semibold text-foreground">{owned.name}</span>
        {/* The name gives way first: the end of an address is the half worth comparing, so it is never cut. */}
        <span className="block">
          <AddressEnds short={shortPayee(owned.address)} />
        </span>
      </span>
    </>
  );
}

const CHIP_BOX = 'flex min-w-0 items-center gap-2 rounded-lg border bg-card px-2 py-1 text-start text-sm';

/**
 * The chip during a flow: it says which account the flow is about. It is no control and takes no focus, because a
 * change of wallet half way would finish the flow on another account.
 */
export function FlowAccountChip({
  identity,
  secret
}: {
  readonly identity: Identity;
  readonly secret: Secret;
}): ReactNode {
  const { names, account, wallet } = useWallets(secret);
  const owned = useMemo(() => ownedAddressFor(identity, account, names, NETWORK), [identity, account, names]);
  return (
    <div
      data-account={account}
      data-tappable="false"
      /* Named for a screen reader, which otherwise meets a mark, a name and
       * eight characters of address with nothing saying what they are. */
      aria-label={
        `This is about ${owned.owner}, ${endsOf(shortPayee(owned.address))}` + (wallet !== null ? `, in ${wallet}` : '')
      }
      className={CHIP_BOX}
    >
      <ChipFace owned={owned} wallet={wallet} />
    </div>
  );
}

/**
 * The chip with the switcher behind it: in the sidebar's footer, where it folds with the other rows, and in the
 * page's header on a phone, which has no sidebar.
 */
export function AccountChip({
  identity,
  secret,
  variant
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly variant: 'bar' | 'sidebar';
}): ReactNode {
  const { names, account, wallet } = useWallets(secret);
  const { state } = useSidebar();
  const collapsed = variant === 'sidebar' && state === 'collapsed';
  const owned = useMemo(() => ownedAddressFor(identity, account, names, NETWORK), [identity, account, names]);

  const label =
    `${owned.owner}, ${endsOf(shortPayee(owned.address))}` +
    (wallet !== null ? `, in ${wallet}` : '') +
    ' - change wallet';

  const trigger =
    variant === 'sidebar' ? (
      <SidebarMenuButton
        size="lg"
        data-account={account}
        aria-label={label}
        className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
      >
        <Mark address={owned.address.bech32} account={owned.account} size={28} />
        {!collapsed && (
          <>
            <span className="grid min-w-0 flex-1 text-start">
              {wallet !== null && (
                <span className="truncate text-xs text-muted-foreground" data-whole-wallet="">
                  {wallet}
                </span>
              )}
              <span className="truncate text-sm font-semibold text-foreground">{owned.name}</span>
              <span className="truncate">
                <AddressEnds short={shortPayee(owned.address)} />
              </span>
            </span>
            <Glyph icon={GLYPH.switcher} className="ms-auto size-3.5 text-muted-foreground" />
          </>
        )}
      </SidebarMenuButton>
    ) : (
      <Button
        type="button"
        variant="outline"
        data-account={account}
        aria-label={label}
        className="h-auto min-w-0 flex-1 justify-start gap-2 px-2 py-1 text-start font-normal"
      >
        <ChipFace owned={owned} wallet={wallet} />
        <Glyph icon={GLYPH.switcher} className="size-3.5 text-muted-foreground" />
      </Button>
    );

  return (
    <WalletSwitcher identity={identity} secret={secret}>
      {trigger}
    </WalletSwitcher>
  );
}
