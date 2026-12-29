/** The screen for a wallet that nobody can open. */
import type { StorageFailure } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useText } from 'vaults-ui';

import { piecesOf, type SecuredSetup } from '../accounts/pieces.js';
import { PieceMap } from '../components/piece-map.js';
import { ErrorNote, Moon } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { WalletsHere } from './wallets-here.js';

/** A wallet here that nobody can open, which no retry changes: what was found, where its pieces are, and the ways
 * out. */
export function Broken({ walletId, code }: { readonly walletId: string; readonly code: StorageFailure }): ReactNode {
  const setup = piecesOf(walletId);
  const say = useText();
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>This wallet can&rsquo;t be opened here any&nbsp;more.</h1>
      </div>
      <ErrorNote message={say(`store.${code}.says`)} />
      <p className="muted" style={{ marginTop: '1rem' }}>
        Nothing here can open this copy, and trying again will not help. Your money is still on the network. To reach
        it, use your recovery pieces or another device that has this wallet.
      </p>

      {/* One damaged wallet never hides the others that are here. */}
      <WalletsHere />

      {setup && <PieceMap setup={setup} />}

      <section className="card">
        <h2>
          <a href={hrefOf('recover')}>Recover from your pieces</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {setup
            ? 'Enough of the pieces above put this wallet back, on this machine or any other.'
            : 'If you placed recovery pieces from another machine, they put this wallet back, here or there.'}
        </p>
      </section>

      <section className="card">
        <h2>
          <a href={hrefOf('add-device')}>Bring it over from another device</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          If another device still opens this wallet, you can copy it back here. You compare a two digit number on both
          screens.
        </p>
      </section>

      <StartOver setup={setup} />
    </>
  );
}

/** This may erase the only note of where the pieces are, so where there is one the button comes after a copy of it
 * was taken. */
function StartOver({ setup }: { readonly setup: SecuredSetup | null }): ReactNode {
  const { startOver } = useSession();
  const [tookTheMap, setTookTheMap] = useState(setup === null);
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="card">
      <h2>Start over</h2>
      <p className="muted small">
        Removes this copy of the wallet, with its passkeys and its record of where your pieces are. Other wallets in
        this browser stay.
      </p>
      {setup !== null && !tookTheMap && (
        <>
          <p className="warn-text small">
            Copy or download the piece list above first. This browser is the only place it is written, and starting over
            erases it.
          </p>
          <button type="button" onClick={() => setTookTheMap(true)}>
            I have taken a copy of the list
          </button>
        </>
      )}
      {tookTheMap && !confirming && (
        <button type="button" onClick={() => setConfirming(true)}>
          Start over…
        </button>
      )}
      {tookTheMap && confirming && (
        <>
          <p className="warn-text small">
            Do this only if you have recovery pieces or another device that opens this wallet. Without one of them the
            money is lost for good.
          </p>
          <button type="button" className="danger" onClick={startOver}>
            Forget this wallet
          </button>{' '}
          <button type="button" className="quiet" onClick={() => setConfirming(false)}>
            Keep it
          </button>
        </>
      )}
    </section>
  );
}
