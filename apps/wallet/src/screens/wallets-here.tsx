/** The wallets this browser holds, offered while none is open, and the ways to add one more. */
import type { ReactNode } from 'react';
import { useState } from 'react';
import { Button, useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { ErrorNote, StatusNote, WalletNameField } from '../components/ui.js';
import { hrefOf } from '../routes.js';
import { useSession } from '../session.js';

/** One press turns to a wallet and asks for its passkey; the passkey that answers still decides which one opens. */
export function WalletsHere(): ReactNode {
  const say = useText();
  const { wallets, switchTo, unlock, busy } = useSession();
  if (wallets.length < 2) return null;
  const open = (walletId: string): void => {
    // A wallet with no passkey has a screen of its own, and a prompt for it could only be answered by another's.
    if (switchTo(walletId).name !== 'locked' || walletStore().passkeysOf(walletId).length === 0) return;
    void unlock({ onlyTheOpenWallet: true });
  };
  return (
    <section className="card" data-wallets-here="">
      <h2>{say('wallets.title')}</h2>
      <p className="muted small">{say('wallets.how', { count: wallets.length })}</p>
      <ul className="plain">
        {wallets.map(({ id, name, current }, index) => {
          const label = name ?? say('ask.wallet.unnamed', { n: index + 1 });
          return (
            <li key={id}>
              <button
                type="button"
                className="quiet"
                disabled={busy !== null}
                onClick={() => open(id)}
                data-current-wallet={current ? '' : undefined}
              >
                {current ? <strong>{label}</strong> : label}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Says before anything is made that what is here stays, and stays folded, since this screen is for opening a wallet. */
export function AddAnotherWallet(): ReactNode {
  const say = useText();
  const { createAccount, wallets, busy, error } = useSession();
  const [open, setOpen] = useState(false);
  const [walletName, setWalletName] = useState('');
  if (!open) {
    return (
      <div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          {say('wallets.add-to-browser')}
        </Button>
      </div>
    );
  }
  return (
    <section className="card" data-add-wallet="">
      <h2>{say('wallets.add')}</h2>
      <p className="small">{say('wallets.add-beside', { count: wallets.length })}</p>
      <WalletNameField label={say('wallets.add-name')} value={walletName} onChange={setWalletName} />
      <div className="actions">
        <Button type="button" disabled={busy !== null} onClick={() => void createAccount(walletName)}>
          {say('wallets.create')}
        </Button>
        <StatusNote message={busy} />
        <ErrorNote message={error} />
      </div>
      <p className="muted small">
        {say('wallets.elsewhere')} <a href={hrefOf('recover')}>{say('wallets.get-back')}</a>{' '}
        <a href={hrefOf('add-device')}>{say('locked.other-device')}</a>
      </p>
      <p className="faint small">
        <button type="button" className="quiet" onClick={() => setOpen(false)}>
          {say('wallets.not-now')}
        </button>
      </p>
    </section>
  );
}
