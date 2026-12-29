/** Home's cards beside the balance: recent activity, every wallet's last known money, and payments still being confirmed. */
import type { Identity, Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { CSSProperties, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  EmptyState,
  useText
} from 'vaults-ui';

import { useDrawn } from '../accounts/drawn.js';
import { displayNameOf, hueOf, WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { nightFromStars } from '../chain/amount.js';
import {
  letGoOfUnread,
  type PendingOutcome,
  type PendingSend,
  type ResolutionDoors,
  resolvePendingSends,
  sendsIn,
  understoodSend,
  type UnreadSend
} from '../chain/pending.js';
import { RowItem, RowItems } from '../components/rows.js';
import { ErrorNote } from '../components/ui.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';
import { WalletSwitcher } from '../shell/switcher.js';
import {
  anyNeverChecked,
  earnsAPreviewPlace,
  rowFor,
  useWalletBalances,
  WalletBalanceCell
} from '../shell/wallet-balances.js';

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
          The wallet SDK already answers for it — this is a screen to build, not a capability to invent. Nothing above
          is a statement that no payments exist.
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
  const { rows } = useWalletBalances(identity, changed);

  const funded = WALLET_ACCOUNTS.filter((account) => earnsAPreviewPlace(rowFor(rows, account)));
  const rest = WALLET_ACCOUNTS.filter((account) => !earnsAPreviewPlace(rowFor(rows, account)));
  const shown = [...funded, ...rest.slice(0, Math.max(0, PREVIEWED - funded.length))].sort((a, b) => a - b);
  const hidden = WALLET_ACCOUNTS.length - shown.length;

  return (
    <Card aria-label="Every wallet's last known balance">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Every wallet
        </CardTitle>
        <CardDescription>
          Live checking follows the wallet that is open. The others show the last time anyone looked — and how long ago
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
            A wallet never checked can be holding money nobody was told about — its address exists whether or not anyone
            looks.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/* --------------------------------------------------- the carried question */

const paidIn = ({ stars, recipientBech32 }: PendingSend): string =>
  `${nightFromStars(BigInt(stars))} tNIGHT to ${recipientBech32.slice(0, 20)}…${recipientBech32.slice(-8)}`;

/** One payment not settled yet, with what identifies it elsewhere. */
function StillConfirming({ sent }: { readonly sent: PendingSend }): ReactNode {
  return (
    <section className="warn-banner" role="status" aria-label="A payment is still confirming">
      <h2>A payment is still confirming.</h2>
      <p className="small">
        {paidIn(sent)}, handed to the network {new Date(sent.submittedAt).toLocaleString()}. Whether it went through is
        not known yet. This wallet is watching the chain while it is open, and shows the result here.{' '}
        <strong>Do not send this payment again</strong>; the send screen refuses it while this one is unresolved.
      </p>
      <details className="reveal">
        <summary>The identifier{sent.identifiers.length === 1 ? '' : 's'}, for checking elsewhere</summary>
        {sent.identifiers.map((id) => (
          <div className="address-full" key={id}>
            {id}
          </div>
        ))}
      </details>
    </section>
  );
}

/** One settled payment, shown until the person has seen how it ended. */
function Settled({
  sent,
  outcome,
  understood
}: {
  readonly sent: PendingSend;
  readonly outcome: Exclude<PendingOutcome, { name: 'unconfirmed' }>;
  readonly understood: ReactNode;
}): ReactNode {
  const when = new Date(sent.submittedAt).toLocaleString();
  return outcome.name === 'sent' ? (
    <Card role="status" aria-label="A payment went through">
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="flex items-center gap-2">
          <span className="ok" aria-hidden="true">
            ✓
          </span>{' '}
          That payment went through.
        </CardTitle>
        <CardDescription>
          {paidIn(sent)} — submitted {when}, confirmed on the chain by its identifier.
        </CardDescription>
      </CardHeader>
      {understood}
    </Card>
  ) : (
    <Card role="alert" aria-label="A payment did not go through">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          A payment did not go through.
        </CardTitle>
        <CardDescription>
          {paidIn(sent)} — submitted {when}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="error">{outcome.reason}</div>
      </CardContent>
      {understood}
    </Card>
  );
}

/** A payment the chain never showed: the person asks whether it arrived before it leaves the screen. */
function Unconfirmed({ sent, understood }: { readonly sent: PendingSend; readonly understood: ReactNode }): ReactNode {
  const say = useText();
  return (
    <Card role="alert" aria-label={say('send.unconfirmed.title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {say('send.unconfirmed.title')}
        </CardTitle>
        <CardDescription>
          {paidIn(sent)}. {say('send.unconfirmed.says')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {sent.identifiers.map((id) => (
          <div className="address-full" key={id}>
            {id}
          </div>
        ))}
      </CardContent>
      {understood}
    </Card>
  );
}

/** The press that lets a record leave the screen, and what is said when that could not be kept. */
function Understood({ press }: { readonly press: () => Promise<void> }): ReactNode {
  const say = useText();
  const [failed, setFailed] = useState(false);
  const pressed = (): void => {
    setFailed(false);
    press().catch((cause: unknown) => {
      console.warn('A payment record could not be changed.', cause);
      setFailed(true);
    });
  };
  return (
    <CardFooter className="flex-col items-start gap-2">
      <Button type="button" variant="outline" onClick={pressed}>
        {say('home.sends.understood')}
      </Button>
      <ErrorNote message={failed ? say('home.sends.let-go-failed') : null} />
    </CardFooter>
  );
}

/** A record that cannot be opened: it may be of a payment that landed, so the person looks before it is let go. */
function UnreadCard({ secret, unread }: { readonly secret: Secret; readonly unread: UnreadSend }): ReactNode {
  const say = useText();
  return (
    <Card role="alert" aria-label={say('home.sends.unread-title')}>
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          {say('home.sends.unread-title')}
        </CardTitle>
        <CardDescription>{say(unread.newer ? 'home.sends.newer' : 'home.sends.unread')}</CardDescription>
      </CardHeader>
      {!unread.newer && <Understood press={() => letGoOfUnread(secret, unread.stored)} />}
    </Card>
  );
}

/** Payments on their way, whichever tab sent them. Each is asked of the chain when this mounts and then on a timer, and its
 * answer stays until the person has seen it. */
export function PendingSendsCard({
  secret,
  resolution
}: {
  readonly secret: Secret;
  /** Injectable for tests; the app asks the real indexer by identifier. */
  readonly resolution?: ResolutionDoors;
}): ReactNode {
  const say = useText();
  const rows = useDrawn(walletIdOf(secret), 'sends');
  const kept = rows === null ? null : sendsIn(rows);
  const waiting = kept?.records.some((r) => r.outcome === null) ?? false;
  useEffect(() => {
    if (!waiting) return undefined;
    const resolve = (): void => {
      resolvePendingSends(secret, resolution).catch((cause: unknown) => {
        console.warn('Payments on their way could not be looked at. The next look tries again.', cause);
      });
    };
    resolve();
    const timer = setInterval(resolve, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, [secret, resolution, waiting]);
  if (kept === null) return <ErrorNote message={say('home.sends.not-read')} />;
  return (
    <>
      {kept.unread.map((unread) => (
        <UnreadCard key={unread.stored.join()} secret={secret} unread={unread} />
      ))}
      {kept.records
        .filter((sent) => !sent.understood)
        .map((sent) => {
          const { key, outcome } = sent;
          if (outcome === null) return <StillConfirming key={key} sent={sent} />;
          const understood = <Understood press={() => understoodSend(secret, key)} />;
          return outcome.name === 'unconfirmed' ? (
            <Unconfirmed key={key} sent={sent} understood={understood} />
          ) : (
            <Settled key={key} sent={sent} outcome={outcome} understood={understood} />
          );
        })}
    </>
  );
}
