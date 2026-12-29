/** The wallet switcher: every wallet, its address and what is known of its money, and the way to open another. */
import type { Identity, Secret } from 'midnight-identity';
import { shortPayee } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from 'vaults-ui';
import { Item } from 'vaults-ui/components/item';

import type { OwnedAddress } from '../accounts/owned-address.js';
import { ownedAddressFor } from '../accounts/owned-address.js';
import { splitShortAddress } from '../accounts/short-address.js';
import { MAIN_ACCOUNT, OFFERED_UP_FRONT, SUBWALLET_ACCOUNTS, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { openAccount } from '../accounts/wallet-names.js';
import { NETWORK } from '../config.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { Mark } from './mark.js';
import { rowFor, useWalletBalances, WalletBalanceCell } from './wallet-balances.js';
import { useWallets } from './wallets.js';

/** The two ends of a shortened address, without the network prefix every address on the chain shares. */
export function AddressEnds({ short }: { readonly short: string }): ReactNode {
  const parts = splitShortAddress(short);
  return (
    <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">
      {parts.head}
      {parts.tail !== null && (
        <>
          <span className="text-muted-foreground">…</span>
          {parts.tail}
        </>
      )}
    </span>
  );
}

/** The same fragment as a sentence, for a control's accessible name. */
export const endsOf = (short: string): string => {
  const parts = splitShortAddress(short);
  return parts.tail === null ? parts.head : `${parts.head}…${parts.tail}`;
};

function WalletRow({
  owned,
  current,
  balance,
  onChoose
}: {
  readonly owned: OwnedAddress;
  readonly current: boolean;
  /** What is known about this slot's money, or nothing at all. */
  readonly balance?: ReactNode;
  readonly onChoose: () => void;
}): ReactNode {
  return (
    <Item
      asChild
      size="sm"
      variant={current ? 'outline' : 'default'}
      className={current ? 'flex-nowrap overflow-hidden bg-muted' : 'flex-nowrap overflow-hidden hover:bg-muted'}
    >
      <button
        type="button"
        data-account={owned.account}
        data-wallet-balance-row=""
        data-wallet-row=""
        aria-current={current ? 'true' : undefined}
        onClick={onChoose}
      >
        <Mark address={owned.address.bech32} account={owned.account} size={30} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-foreground">{owned.name}</span>
          <span className="block truncate">
            <AddressEnds short={shortPayee(owned.address)} />
          </span>
        </span>
        {/* A fixed width, so the dialog neither grows a scrollbar nor jumps when the balances arrive after it has opened. */}
        <span className="w-28 shrink-0 text-right md:w-32">
          <span className="block truncate text-xs text-muted-foreground">{owned.slot}</span>
          {balance !== undefined && <span className="block">{balance}</span>}
        </span>
        {current ? (
          <Glyph icon={GLYPH.chosen} className="size-4 text-primary" />
        ) : (
          <span className="size-4 shrink-0" aria-hidden="true" />
        )}
      </button>
    </Item>
  );
}

/** The list, mounted only while the dialog is open: it derives every address and opens every saved balance. Opening it asks the
 * network nothing; checking every wallet is a press of its own. */
function WalletList({
  identity,
  names,
  account,
  onSwitch
}: {
  readonly identity: Identity;
  readonly names: Readonly<Record<string, string>>;
  readonly account: number;
  readonly onSwitch: (next: number) => void;
}): ReactNode {
  const { rows, sweeping, sweep } = useWalletBalances(identity);
  const [showAll, setShowAll] = useState(
    () => !SUBWALLET_ACCOUNTS.slice(0, OFFERED_UP_FRONT).concat(MAIN_ACCOUNT).includes(account)
  );
  const owned = useMemo(
    () =>
      (showAll ? WALLET_ACCOUNTS : [MAIN_ACCOUNT, ...SUBWALLET_ACCOUNTS.slice(0, OFFERED_UP_FRONT)]).map((a) =>
        ownedAddressFor(identity, a, names, NETWORK)
      ),
    [identity, names, showAll]
  );
  return (
    /* Without `min-w-0` one wide row widens the whole dialog. */
    <div className="flex min-w-0 flex-col gap-1">
      {owned.map((one) => (
        <WalletRow
          key={one.account}
          owned={one}
          current={one.account === account}
          balance={<WalletBalanceCell row={rowFor(rows, one.account)} />}
          onChoose={() => onSwitch(one.account)}
        />
      ))}
      {!showAll && (
        <Button type="button" variant="link" className="justify-start px-3" onClick={() => setShowAll(true)}>
          Show every slot
        </Button>
      )}

      <p className="m-0 mt-3 text-xs text-muted-foreground">
        Checking asks the indexer about each wallet in turn, one at a time — nothing syncs in the background unasked.
        These rows read the SHIELDED balance only; the open wallet&rsquo;s card reads both kinds. A sweep that reads
        unshielded NIGHT too is coming soon — said here rather than implied.
      </p>
      <Button
        type="button"
        variant="outline"
        className="mt-2 self-start"
        disabled={sweeping}
        onClick={() => {
          setShowAll(true);
          sweep();
        }}
      >
        {sweeping ? 'Checking every wallet…' : `Check all ${WALLET_ACCOUNTS.length} wallets`}
      </Button>
    </div>
  );
}

/** The wallet switcher, opened by whatever trigger the caller hands it as `children`. The one list for every place that opens it. */
export function WalletSwitcher({
  identity,
  secret,
  children
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly children: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const { names, account, wallet } = useWallets(secret);

  const switchTo = (next: number): void => {
    setOpen(false);
    if (next === account) return;
    openAccount(walletIdOf(secret), next);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent aria-label="Your wallets" className="max-h-[calc(100svh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Which wallet</DialogTitle>
          {/* The wallet that holds the accounts below, never one of them. */}
          {wallet !== null && (
            <p className="m-0 text-sm font-semibold text-foreground" data-whole-wallet="">
              {wallet}
            </p>
          )}
          <DialogDescription>
            {wallet !== null && `These are the accounts in ${wallet}. `}
            Every slot exists whether or not it has been used, and each one has its own address and its own money.
          </DialogDescription>
        </DialogHeader>
        <WalletList identity={identity} names={names} account={account} onSwitch={switchTo} />
      </DialogContent>
    </Dialog>
  );
}
