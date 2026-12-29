/** The screen that opens a kept wallet with its passkey. */
import type { ReactNode } from 'react';
import { Button } from 'vaults-ui';

import { walletNameOf } from '../accounts/wallet-names.js';
import { ErrorNote, Moon, StatusNote } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';
import { AddAnotherWallet, WalletsHere } from './wallets-here.js';

/** A wallet is kept here and a passkey opens it. The other door is for a person whose passkey was deleted from
 * their password manager. */
export function Unlock(): ReactNode {
  const { unlock, adoptPasskey, busy, error, wallets, walletId } = useSession();
  const wallet = walletNameOf(walletId);
  const several = wallets.length > 1;
  return (
    <div className="hero">
      <Moon large />
      <h1>Welcome back.</h1>
      {wallet !== null && (
        <p className="muted" data-whole-wallet="" style={{ marginTop: '-0.5rem' }}>
          <strong>{wallet}</strong>
        </p>
      )}
      <p className="lede">
        This wallet is locked. Its keys are sealed in this browser and stay that way until you unlock.
        {several && <> This browser holds {wallets.length} wallets — your passkey says which one opens.</>}
      </p>
      <div className="actions">
        <Button
          type="button"
          size="lg"
          onClick={() => {
            void unlock();
          }}
          disabled={busy !== null}
        >
          Unlock with your passkey
        </Button>
        <StatusNote message={busy} />
        <ErrorNote message={error} />
      </div>
      {/* Right under the button: a person with several wallets has to see that the others are here. */}
      <WalletsHere />
      <p className="faint small" style={{ marginTop: '2.5rem' }}>
        Passkey deleted or not offered any more?{' '}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void adoptPasskey();
          }}
          disabled={busy !== null}
        >
          Make a new passkey for this wallet
        </Button>
      </p>
      <p className="faint small">
        <a href={hrefOf('recover')}>Recovery from your placed pieces</a> also gets you back in.
      </p>
      <AddAnotherWallet />
    </div>
  );
}
