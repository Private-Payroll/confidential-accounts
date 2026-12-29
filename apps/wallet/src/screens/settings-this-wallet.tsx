// The settings section about this wallet and this device.
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, Card, CardContent, Section, useText } from 'vaults-ui';

import { nameWallet } from '../accounts/wallet-names.js';
import { beganAs } from '../accounts/wallets-held.js';
import { day } from '../components/piece-map.js';
import { RenameForm } from '../components/rename-form.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert } from '../components/status.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { hrefOf } from '../routes.js';
import { useKeptByTheBrowser } from '../session/kept-by-the-browser.js';
import { ThemePicker, useTheme } from '../shell/theme.js';

/** What is open here and how it got here. There is no device list: nothing can remove a device. */
export function ThisWallet({
  secret,
  name,
  wallet
}: {
  readonly secret: Secret;
  readonly name: string;
  /** The whole wallet's name; `name` is the open account's. */
  readonly wallet: string | null;
}): ReactNode {
  // A recovery records neither, so this browser says nothing rather than call it a creation.
  const made = beganAs(walletIdOf(secret), 'made');
  const linked = beganAs(walletIdOf(secret), 'paired');
  const { theme, choice, setChoice } = useTheme();
  const say = useText();
  const kept = useKeptByTheBrowser();
  return (
    <Section
      list={false}
      box={false}
      aria-label="This wallet, this device"
      title="This wallet, this device"
      description="What is open here, how it got here, and how this browser looks."
    >
      <Card>
        <CardContent>
          <RowItems>
            <WalletNameRow secret={secret} wallet={wallet} />
            <RowItem
              leading={<Glyph icon={GLYPH.wallet} className="size-5 text-muted-foreground" />}
              title="Account open"
              subtitle="Switch accounts from the account menu"
              trailing={<span className="font-medium">{name}</span>}
            />
            <RowItem
              leading={<Glyph icon={GLYPH.home} className="size-5 text-muted-foreground" />}
              title="This browser"
              trailing={
                <span className="font-normal text-muted-foreground">
                  {made
                    ? `Created here on ${day(made.at)}`
                    : linked
                      ? `Linked on ${day(linked.at)}`
                      : 'No record of when it arrived'}
                </span>
              }
            />
            <RowItem
              leading={<Glyph icon={GLYPH.secured} className="size-5 text-muted-foreground" />}
              title={say('settings.kept.title')}
              trailing={
                <span className="font-normal text-muted-foreground" data-kept-by-the-browser={String(kept)}>
                  {say(kept === null ? 'settings.kept.unknown' : kept ? 'settings.kept.yes' : 'settings.kept.no')}
                </span>
              }
            />
            <RowItem
              leading={<Glyph icon={GLYPH.themeSystem} className="size-5 text-muted-foreground" />}
              title="Theme"
              subtitle="The same control that is in the sidebar"
              trailing={<ThemePicker choice={choice} theme={theme} onChoose={setChoice} />}
            />
          </RowItems>
        </CardContent>
      </Card>

      <StatusAlert tone="info" role={null} title="There is no way to throw a device off.">
        <p className="m-0">
          A device that has this account keeps it. Pairing hands the account to another machine and the two are then
          strangers — there is no register of them, no channel between them, and nothing in this wallet can take an
          account back off a machine that already holds it.
        </p>
        <p className="mt-2 mb-0">
          So the answer to a lost or stolen device is not to revoke it. It is to{' '}
          <a className="text-primary underline-offset-4 hover:underline" href={hrefOf('send')}>
            move the money
          </a>{' '}
          to a wallet that machine does not have.
        </p>
      </StatusAlert>
    </Section>
  );
}

// Renaming does not reach the passkey, whose label is fixed when it is made, and the form says so.
function WalletNameRow({ secret, wallet }: { readonly secret: Secret; readonly wallet: string | null }): ReactNode {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <RowItem
        leading={<Glyph icon={GLYPH.rename} className="size-5 text-muted-foreground" />}
        title="This wallet's name"
        subtitle="Covers every account in the switcher, not just the open one"
        trailing={
          <span className="flex items-center gap-2">
            <span className="font-medium" data-whole-wallet="">
              {wallet ?? 'Not named'}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              // Not "Rename this wallet": that label is Home's, and renames the open account.
              aria-label={wallet === null ? 'Give this wallet a name' : "Change this wallet's name"}
              aria-expanded={editing}
              onClick={() => {
                setEditing((now) => !now);
              }}
            >
              <Glyph icon={GLYPH.rename} className="size-4" />
            </Button>
          </span>
        }
      />
      {editing && (
        <RenameForm
          id="whole-wallet-rename"
          label="A name for this wallet"
          before={wallet ?? ''}
          placeholder="e.g. “Rent money”, “Company”"
          save={(name) => nameWallet(walletIdOf(secret), name)}
          onDone={() => {
            setEditing(false);
          }}
        >
          This changes the name inside the wallet only.{' '}
          <strong>Your browser&rsquo;s passkey list keeps the name it already has</strong> — a passkey&rsquo;s label is
          fixed when it is made and nothing here can change it; only your browser or password manager can rename a saved
          passkey. A name given to a passkey made from now on will be this one. Leave it empty to have no name.
        </RenameForm>
      )}
    </>
  );
}
