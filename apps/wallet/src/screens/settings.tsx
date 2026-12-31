// The settings page.
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import type { ReactNode } from 'react';

import { displayNameOf, MAIN_ACCOUNT } from '../accounts/subwallets.js';
import { useWallets } from '../shell/wallets.js';
import { IfYouLoseIt } from './settings-backup.js';
import { DangerSection } from './settings-danger.js';
import { AddressBookRow, AgentRow, YourDetailsRow } from './settings-doors.js';
import { NetworkAndHosts } from './settings-network.js';
import { Passkeys } from './settings-passkeys.js';
import { ThisWallet } from './settings-this-wallet.js';

/** Facts and controls that already exist, in one column. It reads no balance and shows no address. */
export function Settings({ secret }: { readonly secret: Secret }): ReactNode {
  const { names, account, wallet } = useWallets(secret);
  const name = displayNameOf(account, names);
  const mainName = displayNameOf(MAIN_ACCOUNT, names);

  return (
    <div className="flex flex-col gap-8">
      <h1 className="m-0">Settings</h1>

      <ThisWallet secret={secret} name={name} wallet={wallet} />
      <IfYouLoseIt walletId={walletIdOf(secret)} />
      <Passkeys />
      <NetworkAndHosts />
      <AddressBookRow />
      <YourDetailsRow />
      <AgentRow />

      {/* Last in the document, so it is also the last thing the Tab key reaches. */}
      <DangerSection secret={secret} account={mainName} />
    </div>
  );
}
