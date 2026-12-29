/** The open account and every name, as one reading that each surface shares, so two of them never name different wallets. */
import type { Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';
import { useMemo, useSyncExternalStore } from 'react';

import { useDrawn } from '../accounts/drawn.js';
import { namesIn, onTurned, openAccountOf } from '../accounts/wallet-names.js';

export interface Wallets {
  readonly names: Readonly<Record<string, string>>;
  /** Always an account this wallet offers. */
  readonly account: number;
  /** The name of the wallet that holds the accounts, never one of `names`; null when it has none. */
  readonly wallet: string | null;
}

export function useWallets(secret: Secret): Wallets {
  const walletId = useMemo(() => walletIdOf(secret), [secret]);
  const rows = useDrawn(walletId, 'names');
  const account = useSyncExternalStore(onTurned, () => openAccountOf(walletId));
  return useMemo(() => {
    const { accounts, wallet } = namesIn(rows);
    return { names: accounts, account, wallet };
  }, [rows, account]);
}
