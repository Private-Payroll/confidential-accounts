/** A wallet kept in a test's browser, and which saved balance is each account's. */
import { identityFromSecret, newSecret, type Secret } from 'midnight-identity/keys/derivation';

import type { CheckpointOf } from '../accounts/saved-balances.js';
import { coinPublicKeyOf } from '../chain/balance.js';
import { aWalletHere } from './wallets-here.js';

/** A wallet kept here and open, with where each of its accounts' saved balances is kept. */
export async function aWalletWithBalances(): Promise<{
  readonly secret: Secret;
  readonly walletId: string;
  readonly of: (account: number) => CheckpointOf;
}> {
  const secret = newSecret();
  const walletId = await aWalletHere({ secret });
  const identity = identityFromSecret(secret);
  const of = (account: number): CheckpointOf => ({
    identity,
    walletId,
    account,
    coinPublicKey: coinPublicKeyOf(identity, account)
  });
  return { secret, walletId, of };
}
