/** The screen for a wallet that nobody can open here, which no retry changes. */
import type { SecuredSetup, StorageFailure } from 'midnight-identity/store';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useText } from 'vaults-ui';

import { piecesOf } from '../accounts/pieces.js';
import { PieceMap, TakeTheMap } from '../components/piece-map.js';
import { ErrorNote, Moon } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { WalletsHere } from './wallets-here.js';

export function Broken({ walletId, code }: { readonly walletId: string; readonly code: StorageFailure }): ReactNode {
  const setup = piecesOf(walletId);
  const say = useText();
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>{say('broken.title')}</h1>
      </div>
      <ErrorNote message={say(`store.${code}.says`)} />
      <p className="muted" style={{ marginTop: '1rem' }}>
        {say('broken.what-now')}
      </p>

      {/* One damaged wallet never hides the others that are here. */}
      <WalletsHere />

      {setup && (
        <PieceMap setup={setup}>
          <TakeTheMap setup={setup} />
        </PieceMap>
      )}

      <section className="card">
        <h2>
          <a href={hrefOf('recover')}>{say('bring.back')}</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {say(setup === null ? 'bring.back-with' : 'broken.with-these')}
        </p>
      </section>

      <section className="card">
        <h2>
          <a href={hrefOf('add-device')}>{say('bring.device')}</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          {say('broken.device-how')}
        </p>
      </section>

      <StartOver setup={setup} />
    </>
  );
}

/** This may erase the only note of where the pieces are, so where there is one the button comes after a copy of it
 * was taken. */
function StartOver({ setup }: { readonly setup: SecuredSetup | null }): ReactNode {
  const say = useText();
  const { startOver } = useSession();
  const [tookTheMap, setTookTheMap] = useState(setup === null);
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="card">
      <h2>{say('broken.over')}</h2>
      <p className="muted small">{say('broken.over-what')}</p>
      {!tookTheMap && (
        <>
          <p className="warn-text small">{say('broken.copy-first')}</p>
          <button type="button" onClick={() => setTookTheMap(true)}>
            {say('broken.copied')}
          </button>
        </>
      )}
      {tookTheMap && !confirming && (
        <button type="button" onClick={() => setConfirming(true)}>
          {say('broken.over-start')}
        </button>
      )}
      {tookTheMap && confirming && (
        <>
          <p className="warn-text small">{say('broken.over-only-if')}</p>
          <button type="button" className="danger" onClick={startOver}>
            {say('broken.forget')}
          </button>{' '}
          <button type="button" className="quiet" onClick={() => setConfirming(false)}>
            {say('broken.keep')}
          </button>
        </>
      )}
    </section>
  );
}
