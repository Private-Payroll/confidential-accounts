/** What home says about whether the wallet is secured. */
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from 'vaults-ui';

import type { SecuredSetup } from '../accounts/pieces.js';
import { beganAs } from '../accounts/wallets-held.js';
import { day, PieceRows } from '../components/piece-map.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert, StatusBadge } from '../components/status.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';

/** It says what is at risk, has no way to be closed, and stays until a plan of pieces is kept for this wallet. */
export function UnsecuredNotice(): ReactNode {
  return (
    <StatusAlert tone="warning" role={null} title="If you lose this device, the money in this wallet is gone.">
      <p className="m-0">
        Your account exists only in this browser. Cut it into pieces and place them — your own cloud account, paper,
        people you trust — and a lost or broken machine becomes an errand instead of a loss.
      </p>
      <p className="mt-2 mb-0">
        One set of pieces covers every subwallet — securing once secures all of them, including subwallets you first use
        years from now.
      </p>
      <p className="mt-3 mb-0">
        {/* The alert underlines the links in its words; this one is a button. */}
        <Button asChild variant="default" className="no-underline!">
          <a href={hrefOf('secure')}>Secure your account</a>
        </Button>
      </p>
    </StatusAlert>
  );
}

/** This wallet came back from its pieces a moment ago, so it is not told that the money is gone; where the pieces
 * are is not known here. */
export function RecoveredUnknownCard(): ReactNode {
  return (
    <Card aria-label="Where this account's pieces are is not known here">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          This account was just put back from its pieces.
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="m-0 text-sm text-muted-foreground">
          The pieces you used exist — you fetched them yourself. This browser could not write its own note of where they
          are, so it does not know, and this screen cannot tell you whether the account is secured. It does not follow
          that anything is wrong.
        </p>
        <p className="m-0 mt-3 text-xs text-muted-foreground">
          Cutting a new set from{' '}
          <a className="text-primary underline-offset-4 hover:underline" href={hrefOf('secure')}>
            the securing screen
          </a>{' '}
          adds a way in — it never switches the pieces you already have off.
        </p>
      </CardContent>
    </Card>
  );
}

/** This wallet is on another device too. Whether it has pieces is written there, so neither a tick nor a warning
 * would be true. */
export function PairedUnknownCard({ at }: { readonly at: number }): ReactNode {
  return (
    <Card aria-label="Where this account's pieces are is not known here">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          This wallet arrived from another device on {day(at)}.
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="m-0 text-sm text-muted-foreground">
          Whether it is secured — where its pieces are, if it has any — is recorded on the machine it came from, not
          here. This browser cannot tell, and does not guess.
        </p>
        <p className="m-0 mt-3 text-xs text-muted-foreground">
          You can check on the other machine, or cut a set from{' '}
          <a className="text-primary underline-offset-4 hover:underline" href={hrefOf('secure')}>
            the securing screen
          </a>{' '}
          here — a new set adds a way in and never switches an old one off.
        </p>
      </CardContent>
    </Card>
  );
}

/** It says dated facts alone: a cut that was proved and read back, or a recovery from real pieces, which may not be
 * all of them. */
export function SecuredCard({ setup }: { readonly setup: SecuredSetup }): ReactNode {
  return (
    <Card aria-label="This account is secured">
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="flex items-center gap-2">
          <span className="ok" aria-hidden="true">
            ✓
          </span>{' '}
          Account secured
        </CardTitle>
        <CardDescription>
          {setup.partial
            ? `On ${day(setup.rebuiltAt)} this account was put back from ${setup.pieces.length} ` +
              'pieces fetched from where they were placed — the strongest check there is. ' +
              'These are the pieces you used; there may be others this browser does not ' +
              'know about.'
            : `On ${day(setup.rebuiltAt)} this account was cut into ${setup.pieces.length} pieces ` +
              `and proved rebuildable from any ${setup.threshold}. One piece was read back from ` +
              'its card; you said the rest are placed.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <PieceRows pieces={setup.pieces} />
        <p className="m-0 mt-3 text-xs text-muted-foreground">
          These pieces cover every subwallet too: all of them grow out of the one secret the pieces rebuild — including
          subwallets first used after the pieces were placed.
        </p>
        {setup.superseded.length > 0 && (
          <details className="reveal" style={{ marginTop: '0.75rem' }}>
            <summary>
              {setup.superseded.length === 1
                ? 'One earlier set was replaced — its pieces still work'
                : `${setup.superseded.length} earlier sets were replaced — their pieces still work`}
            </summary>
            <p className="warn-text small" style={{ margin: '0.5rem 0 0.25rem' }}>
              Replacing a plan adds a way in and never removes one: these pieces rebuild this account for as long as
              they exist, and nothing can switch them off.
            </p>
            {setup.superseded.map((old) => (
              <p className="faint small" key={old.supersededAt} style={{ margin: '0.25rem 0' }}>
                Replaced {day(old.supersededAt)} (any {old.threshold} of {old.pieces.length}):{' '}
                {old.pieces.map((p) => p.label).join('; ')}
              </p>
            ))}
          </details>
        )}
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

/** The doors that are no quick action: securing, pairing and the phrase. Pairing has no other door. */
export function SetUp({ state }: { readonly state: 'secured' | 'unsecured' | 'unknown' }): ReactNode {
  return (
    <Card aria-label="What to do next">
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Set up
        </CardTitle>
      </CardHeader>
      <CardContent>
        <RowItems>
          <RowItem
            href={hrefOf('secure')}
            leading={<Glyph icon={GLYPH.secured} className="size-5 text-muted-foreground" />}
            title="Secure your account"
            subtitle={
              state === 'secured'
                ? 'Done — revisit the pieces, re-verify them, or change the plan'
                : state === 'unsecured'
                  ? 'The one thing worth doing first'
                  : 'This browser does not know where this account’s pieces are'
            }
          />
          <RowItem
            href={hrefOf('add-device')}
            leading={<Glyph icon={GLYPH.wallet} className="size-5 text-muted-foreground" />}
            title="Add another device"
            /* One line each: a row cuts a longer subtitle, and the full sentence is on the screen behind it. */
            subtitle="Scan a code and compare two digits on both screens"
          />
          <RowItem
            href={hrefOf('advanced')}
            leading={<Glyph icon={GLYPH.settings} className="size-5 text-muted-foreground" />}
            title="Advanced"
            subtitle="The recovery phrase, and the key others lock pieces to"
            trailing={<StatusBadge>Coming soon</StatusBadge>}
          />
        </RowItems>
        <p className="m-0 mt-3 text-xs text-muted-foreground">
          To add another wallet from its recovery pieces, press Lock first. It is kept beside this one, and nothing here
          is replaced.
        </p>
      </CardContent>
    </Card>
  );
}
