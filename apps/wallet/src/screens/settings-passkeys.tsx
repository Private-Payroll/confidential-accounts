/** The settings section about passkeys. None can be removed here: removing the last one locks its owner out. */
import type { Passkey } from 'midnight-identity/passkey/verify';
import { WalletKinds } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Card, CardContent, Section, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { PasskeyNotUsed } from '../components/passkey-not-used.js';
import { RowItem, RowItems } from '../components/rows.js';
import { StatusAlert } from '../components/status.js';
import { ErrorNote, StatusNote } from '../components/ui.js';
import { GLYPH, Glyph } from '../glyphs.js';
import { whyIn } from '../lib/storage-words.js';
import { useSession } from '../session.js';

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
      aria-label={say('settings.passkeys.title')}
      title={say('settings.passkeys.title')}
      description={say('settings.passkeys.what')}
    >
      {damaged > 0 && (
        <StatusAlert tone="danger" title={say('settings.passkeys.unread', { count: damaged })}>
          {say('settings.passkeys.unread-why')}
        </StatusAlert>
      )}
      <Card>
        <CardContent className="flex flex-col gap-4">
          <RowItems>
            {passkeys.map((passkey) => (
              <PasskeyRow key={passkey.credentialId} passkey={passkey} />
            ))}
          </RowItems>
          <AnotherPasskey walletId={walletId} />
          <p className="m-0 text-sm text-muted-foreground">{say('settings.passkeys.another-why')}</p>
        </CardContent>
      </Card>
    </Section>
  );
}

const shortId = (id: string): string => (id.length > 16 ? `${id.slice(0, 7)}…${id.slice(-6)}` : id);

/** Where a passkey is, by what its authenticator said when it was made. */
function placeOf({ transports }: Passkey): 'here' | 'elsewhere' | 'unsaid' {
  if (transports.length === 0) return 'unsaid';
  return transports.includes('internal') ? 'here' : 'elsewhere';
}
const cloudOf = ({ syncsToACloud, backedUpNow }: Passkey): 'none' | 'not-yet' | 'copied' => {
  if (!syncsToACloud) return 'none';
  return backedUpNow ? 'copied' : 'not-yet';
};

function PasskeyRow({ passkey }: { readonly passkey: Passkey }): ReactNode {
  const say = useText();
  return (
    <RowItem
      leading={<Glyph icon={GLYPH.passkey} className="size-5 text-muted-foreground" />}
      title={say(`settings.passkeys.place.${placeOf(passkey)}`)}
      subtitle={
        <>
          <span className="block font-mono">{shortId(passkey.credentialId)}</span>
          {say(passkey.provenBySignIn ? 'settings.passkeys.has-opened' : 'settings.passkeys.not-yet')}
        </>
      }
      trailing={say(`settings.passkeys.cloud.${cloudOf(passkey)}`)}
    />
  );
}

function AnotherPasskey({ walletId }: { readonly walletId: string }): ReactNode {
  const say = useText();
  const { allowAnotherPasskey, dropAnotherPasskey, makeAnotherPasskey, mayMakeAnother, busy, error } = useSession();
  const [ended, setEnded] = useState<'not-used' | 'made' | 'failed' | null>(null);
  const [why, setWhy] = useState<string | null>(null);

  // Whoever comes back to this page is asked for the wallet's passkey again.
  useEffect(() => dropAnotherPasskey, [dropAnotherPasskey]);

  const ask = async (): Promise<void> => {
    setEnded(null);
    setWhy(null);
    try {
      if (!(await allowAnotherPasskey())) setEnded('not-used');
    } catch (cause) {
      setWhy(whyIn(say, cause));
    }
  };
  const make = async (): Promise<void> => {
    setEnded((await makeAnotherPasskey()) ? 'made' : 'failed');
  };
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0" role="status">
        {mayMakeAnother ? say('settings.passkeys.now-new') : null}
      </p>
      <div>
        {mayMakeAnother ? (
          <Button type="button" onClick={() => void make()}>
            {say('settings.passkeys.make-now')}
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void ask()}>
            {say('settings.passkeys.another')}
          </Button>
        )}
      </div>
      <StatusNote message={busy} />
      {ended === 'not-used' && <PasskeyNotUsed nothingWas="made" walletId={walletId} />}
      {ended === 'made' && <StatusAlert tone="success" role="status" title={say('settings.passkeys.made')} />}
      <ErrorNote message={why ?? (ended === 'failed' ? error : null)} />
    </div>
  );
}
