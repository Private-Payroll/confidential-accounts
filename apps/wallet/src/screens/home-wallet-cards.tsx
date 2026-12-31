/** Home's cards beside the balance: recent activity, and every wallet's last known money. */
import type { Identity, Secret } from 'midnight-identity';
import type { CSSProperties, ReactNode } from 'react';
import { Button, Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from 'vaults-ui';

import { displayNameOf, hueOf, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { RowItem, RowItems } from '../components/rows.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';
import { holdsMoney } from '../shell/money-walk.js';
import { WalletSwitcher } from '../shell/switcher.js';
import { anyNeverChecked, rowFor, useWalletBalances, WalletBalanceCell } from '../shell/wallet-balances.js';

/* --------------------------------------------------------- recent activity */

/** What this wallet paid and was paid. Nothing reads the history yet, so it says that and never that there were no payments. */
export function RecentActivity(): ReactNode {
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Recent activity
        </CardTitle>
        <CardAction>
          <Button asChild variant="ghost" size="icon">
            <a href={hrefOf('activity')} aria-label="View all activity" title="View all activity">
              <Glyph icon={GLYPH.next} className="size-5" />
            </a>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <EmptyState icon={GLYPH.inbox} title="Payment history is not read on this screen yet">
          The wallet SDK already answers for it: this is a screen to build, not a capability to invent. Nothing above is
          a statement that no payments exist.
        </EmptyState>
      </CardContent>
    </Card>
  );
}

/* --------------------------------------------------------- every wallet */

/** How many wallets the preview lists at least. */
const PREVIEWED = 3;

const hueStyleOf = (account: number): CSSProperties & Record<'--wallet-hue', string> => ({
  '--wallet-hue': String(hueOf(account))
});

/** A preview of every wallet's last known balance and its age. Each one known to hold money is listed however many there are, so
 * that no money is behind a press, and the list is filled up to `PREVIEWED` from the rest. */
export function AllWalletsCard({
  identity,
  secret,
  names,
  changed
}: {
  readonly identity: Identity;
  readonly secret: Secret;
  readonly names: Readonly<Record<string, string>>;
  readonly changed: number;
}): ReactNode {
  const { rows } = useWalletBalances({ identity, secret }, changed);

  const funded = WALLET_ACCOUNTS.filter((account) => holdsMoney(rowFor(rows, account)));
  const rest = WALLET_ACCOUNTS.filter((account) => !holdsMoney(rowFor(rows, account)));
  const shown = [...funded, ...rest.slice(0, Math.max(0, PREVIEWED - funded.length))].sort((a, b) => a - b);
  const hidden = WALLET_ACCOUNTS.length - shown.length;

  return (
    <Card aria-label="Every wallet's last known balance">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Every wallet
        </CardTitle>
        <CardDescription>
          Live checking follows the wallet that is open. The others show the last time anyone looked, and how long ago
          that was.
        </CardDescription>
        <CardAction>
          <WalletSwitcher identity={identity} secret={secret}>
            <Button type="button" variant="ghost" size="icon" aria-label="See every wallet" title="See every wallet">
              <Glyph icon={GLYPH.next} className="size-5" />
            </Button>
          </WalletSwitcher>
        </CardAction>
      </CardHeader>
      <CardContent>
        <RowItems>
          {shown.map((account) => (
            <div key={account} data-wallet-preview-row="" data-account={account} style={hueStyleOf(account)}>
              <RowItem
                leading={<span className="wallet-swatch small" aria-hidden="true" />}
                title={displayNameOf(account, names)}
                trailing={<WalletBalanceCell row={rowFor(rows, account)} />}
              />
            </div>
          ))}
        </RowItems>
        {hidden > 0 && (
          <p className="m-0 mt-3 text-xs text-muted-foreground">
            {hidden === 1 ? 'One more slot is not shown here.' : `${hidden} more slots are not shown here.`} Every slot
            this wallet has, and the control that checks them all, is behind the arrow above.
          </p>
        )}
        {anyNeverChecked(rows) && (
          <p className="m-0 mt-3 text-sm text-warn-text">
            A wallet never checked can be holding money nobody was told about: its address exists whether or not anyone
            looks.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
