/** The first screen of a browser that holds no wallet. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { useText } from 'vaults-ui';

import { AlreadyHaveAWallet } from '../components/bring-a-wallet.js';
import { ErrorNote, Moon, StatusNote, WalletNameField } from '../components/ui.js';
import { useSession } from '../session.js';

export function Welcome(): ReactNode {
  const say = useText();
  const { createAccount, busy, error } = useSession();
  // Asked before the button: the name goes on the passkey, which can never be renamed.
  const [walletName, setWalletName] = useState('');
  return (
    <>
      <div className="hero">
        <Moon large />
        <h1>{say('welcome.title')}</h1>
        <p className="lede">{say('welcome.how')}</p>
        <WalletNameField label={say('welcome.name')} value={walletName} onChange={setWalletName} />
        <div className="actions">
          <button
            type="button"
            className="primary big"
            onClick={() => void createAccount(walletName)}
            disabled={busy !== null}
          >
            {say('welcome.create')}
          </button>
          <StatusNote message={busy} />
          <ErrorNote message={error} />
        </div>
      </div>
      <AlreadyHaveAWallet />
    </>
  );
}
