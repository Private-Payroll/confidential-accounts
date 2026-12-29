// The settings section about passkeys.
import type { Passkey } from 'midnight-identity/passkey/verify';
import { WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useSyncExternalStore } from 'react';
import { Card, CardContent, Section, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert, StatusBadge } from '../components/status.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { useSession } from '../session.js';

const shortCredential = (id: string): string => (id.length > 16 ? `${id.slice(0, 7)}…${id.slice(-6)}` : id);

interface CloudState {
  readonly words: string;
  readonly tone: 'sent' | 'warning' | 'failed';
}

/** Whether a passkey could be copied to a cloud account, and whether it has been. */
export function cloudStateOf(passkey: Passkey): CloudState {
  if (!passkey.syncsToACloud) return { words: 'this device only', tone: 'failed' };
  if (!passkey.backedUpNow) return { words: 'no cloud copy yet', tone: 'warning' };
  return { words: 'copied to your cloud account', tone: 'sent' };
}

/** The passkeys of the open wallet. None can be removed here: removing the last one locks it out. */
export function Passkeys(): ReactNode {
  const say = useText();
  const { walletId } = useSession();
  const store = walletStore();
  useSyncExternalStore(store.subscribe, () => store.of(walletId).drawn(WalletKinds.passkeyUse));
  const passkeys = store.passkeysOf(walletId);
  const damaged = store.wallets().find((wallet) => wallet.id === walletId)?.passkeysDamaged ?? 0;

  return (
    <Section
      list={false}
      box={false}
      aria-label="Passkeys"
      title="Passkeys"
      description="What opens this wallet on this device, and what happens to each one if the device disappears."
    >
      {damaged > 0 && (
        <StatusAlert tone="danger" title={say('settings.passkeys.unread', { count: damaged })}>
          {say('settings.passkeys.unread-why')}
        </StatusAlert>
      )}
      {damaged === 0 && passkeys.length === 0 && (
        <Card>
          <CardContent>
            <p className="m-0 text-sm text-muted-foreground">No passkeys are recorded in this browser.</p>
          </CardContent>
        </Card>
      )}

      {passkeys.length > 0 && <PasskeyList passkeys={passkeys} />}

      <PasskeyWarnings passkeys={passkeys} />

      <p className="m-0 text-xs text-muted-foreground">
        There is deliberately no way to remove a passkey here yet. Removing the last one locks this account out of this
        browser, and that guard is worth designing rather than passing.
      </p>
    </Section>
  );
}

function PasskeyList({ passkeys }: { readonly passkeys: readonly Passkey[] }): ReactNode {
  return (
    <Card>
      <CardContent>
        <RowItems>
          {passkeys.map((passkey) => {
            const cloud = cloudStateOf(passkey);
            return (
              <RowItem
                // Keyed on `credentialId`, so a row keeps its identity if a control is added beside it.
                key={passkey.credentialId}
                leading={<Glyph icon={GLYPH.passkey} className="size-5 text-muted-foreground" />}
                title={<span className="font-mono">{shortCredential(passkey.credentialId)}</span>}
                subtitle={`Bound to ${passkey.rpId}`}
                trailing={<StatusBadge tone={cloud.tone}>{cloud.words}</StatusBadge>}
                meta={
                  passkey.provenBySignIn
                    ? // Zero means the authenticator does not count, not that nothing has signed in.
                      passkey.signCount > 0
                      ? `has signed in · counter at ${passkey.signCount}`
                      : 'has signed in'
                    : 'never signed in'
                }
              />
            );
          })}
        </RowItems>
        <p className="mt-4 mb-0 text-sm text-muted-foreground">
          The name your password manager shows for each of these was fixed when the credential was made — a browser
          writes it then, and nothing in this wallet can change it afterwards. Some carry this wallet&rsquo;s name and
          some say only <span className="font-mono">Midnight wallet</span>, depending on when they were made.
        </p>
        <p className="mt-2 mb-0 text-sm text-muted-foreground">
          What makes this wallet survive losing one of them is not its name.{' '}
          <strong>Cutting recovery pieces is what does that</strong> — pieces put this wallet back on another machine
          whatever becomes of the credentials above.
        </p>
      </CardContent>
    </Card>
  );
}

function PasskeyWarnings({ passkeys }: { readonly passkeys: readonly Passkey[] }): ReactNode {
  const strandable = passkeys.filter((passkey) => !passkey.syncsToACloud);
  const unproven = passkeys.filter((passkey) => !passkey.provenBySignIn);
  return (
    <>
      {strandable.length > 0 && (
        <StatusAlert
          tone="warning"
          role={null}
          title={
            strandable.length === passkeys.length
              ? 'If this device disappears, nothing above comes back with it.'
              : 'If this device disappears, one of these does not come back with it.'
          }
        >
          <p className="m-0">
            A passkey marked <strong>this device only</strong> lives in this machine and nowhere else — it is not the
            kind that can be copied into an Apple or Google account. A new phone signed into the same account will not
            find it, because there is nothing there to find.
          </p>
          <p className="mt-2 mb-0">
            That is not a reason to worry if your account is secured: pieces put the account back on any machine, and a
            new passkey is made there. It <em>is</em> the reason the pieces matter.
          </p>
        </StatusAlert>
      )}

      {unproven.length > 0 && (
        <StatusAlert tone="info" role={null} title="“Never signed in” means something specific.">
          Making a passkey proves nothing about it. Nothing is signed at registration, so a credential recorded wrongly
          registers perfectly happily and then can never open anything again. A passkey that has signed in once has
          demonstrated that somebody holds its private half; one that has not, has not.
        </StatusAlert>
      )}
    </>
  );
}
