// The cover over an open wallet whose data was taken from this browser: this tab may hold the last copy.
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { Button, Section, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { ErrorNote, Moon, StatusNote } from '../components/ui.js';
import { FRAMING } from '../framing.js';
import { ORIGIN } from '../page-origin.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';

/** Nothing is offered until one of the wallet's passkeys is proved, so nobody who clears the data can keep the wallet. */
export function WalletGone({ proved }: { readonly proved: boolean }): ReactNode {
  const say = useText();
  const { phase, proveItIsYou, keepHereAgain, busy, error } = useSession();
  const hasPasskey = phase.name === 'gone' && walletStore().passkeysOf(walletIdOf(phase.secret)).length > 0;
  const wontOpen = phase.name === 'gone' && phase.wontOpen === true;
  return (
    <>
      <div className="hero" data-wallet-gone={proved ? 'proved' : ''}>
        <Moon large />
        <h1>{say(wontOpen ? 'gone.title-wont-open' : 'gone.title')}</h1>
        <p className="lede">{say(wontOpen ? 'gone.wont-open' : 'gone.what-happened')}</p>
        <p>{say(proved ? 'gone.proved' : hasPasskey ? 'gone.prove-first' : 'gone.no-passkey')}</p>
        <div className="actions">
          {!proved && hasPasskey && (
            <Button type="button" size="lg" onClick={() => void proveItIsYou()} disabled={busy !== null}>
              {say('gone.use-passkey')}
            </Button>
          )}
          {proved && (
            <>
              <Button type="button" size="lg" onClick={() => void keepHereAgain()} disabled={busy !== null}>
                {say('gone.keep')}
              </Button>
              {/* A frame draws an approval alone, so the link would take the cover, and the last copy with it, away. */}
              {error !== null && FRAMING.of !== 'framed' && (
                <p className="m-0">
                  {say('gone.not-kept')} <a href={hrefOf('secure')}>{say('gone.cut-pieces')}</a>
                </p>
              )}
            </>
          )}
          <StatusNote message={busy} />
          <ErrorNote message={error} />
        </div>
      </div>
      {!proved && (
        <Section list={false} box={false} title={say('gone.bring-back')} description={say('gone.bring-back-how')}>
          <p className="m-0">
            <a href={`${ORIGIN}/${hrefOf('recover')}`} target="_blank" rel="noopener noreferrer">
              {say('gone.from-pieces')}
            </a>
          </p>
          <p className="m-0">
            <a href={`${ORIGIN}/${hrefOf('add-device')}`} target="_blank" rel="noopener noreferrer">
              {say('gone.from-device')}
            </a>
          </p>
        </Section>
      )}
    </>
  );
}
