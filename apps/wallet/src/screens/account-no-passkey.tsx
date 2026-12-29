/** The screen for a wallet that no kept passkey can open. */
import type { ReactNode } from 'react';
import { useText } from 'vaults-ui';

import { ErrorNote, Moon, StatusNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';

/** A wallet with no passkey that can be used, for none is kept or its entry is damaged. A new one is made beside
 * what is there. */
export function AccountNoPasskey({ recordDamaged }: { readonly recordDamaged: boolean }): ReactNode {
  const say = useText();
  const { adoptPasskey, busy, error } = useSession();
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>
          {recordDamaged
            ? 'Your wallet is here. Its passkey record is damaged.'
            : 'Your wallet is here. It has no passkey yet.'}
        </h1>
        <p className="lede">
          {recordDamaged
            ? 'The sealed account in this browser is readable, but the record matching ' +
              'a passkey to it cannot be read any more. The record holds only public ' +
              'data, so nothing of value is in it. ' +
              say('no-passkey.damaged')
            : 'Make a passkey to open it. Your wallet and money do not change.'}
        </p>
        <div className="actions">
          <button
            type="button"
            className="primary big"
            onClick={() => {
              void adoptPasskey();
            }}
            disabled={busy !== null}
          >
            Make a new passkey for this wallet
          </button>
          <StatusNote message={busy} />
          <ErrorNote message={error} />
        </div>
        <p className="faint small" style={{ marginTop: '2.5rem' }}>
          The passkey guards this screen and does not lock the wallet itself, so a new one can be made here.
        </p>
      </div>

      <section className="card">
        <h2>
          <a href={hrefOf('recover')}>Prefer to recover from your pieces?</a>
        </h2>
        <p className="muted small" style={{ marginBottom: 0 }}>
          If you made recovery pieces, enough of them also put this wallet back, here or on any other machine.
        </p>
      </section>
    </>
  );
}
