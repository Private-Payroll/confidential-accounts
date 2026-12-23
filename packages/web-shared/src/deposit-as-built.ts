/** Whether the transaction a wallet handed back is the deposit this device built. */
import { bare, type Hex } from 'vaults-core/core/crypto.js';
import { isADepositIntoThisVault } from 'vaults-core/midnight/calls-a-vault-claims.js';

import type { TransactionRead } from './vault-builder.js';

/**
 * What a deposit this device built puts into the vault: a private deposit's coin, by the commitment the ledger records
 * for it, with the company account the vault's deposit calls, or a public deposit's token and amount.
 */
type DepositAsBuilt =
  | { readonly vault: Hex; readonly account: Hex; readonly coin: string }
  | { readonly vault: Hex; readonly token: Hex; readonly amount: bigint };

const callKey = (c: { address: string; entryPoint: string; segments: readonly number[] }): string =>
  `${bare(c.address)}|${c.entryPoint}|${[...c.segments].join(',')}`;
const sameList = (a: readonly string[], b: readonly string[]): boolean => {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((k, i) => k === y[i]);
};

/** Whether the claims cover every call the deposit makes, and each intent only deposits into the vault. */
const onlyDepositsIntoTheVault = (built: TransactionRead, vault: string, asBuilt: DepositAsBuilt): boolean =>
  built.claims.flat().length === built.calls.length &&
  built.claims.every((intent) => isADepositIntoThisVault(intent, vault, 'account' in asBuilt ? asBuilt.account : null));

/**
 * Why the transaction the wallet handed back is not the deposit this device built, or null when it is: both read from
 * their own bytes, the same calls, coin and public money required; whatever cannot be read is refused.
 */
export function whyNotTheDepositBuilt(
  finished: TransactionRead | null,
  built: TransactionRead | null,
  asBuilt: DepositAsBuilt
): string | null {
  if (finished === null || built === null) return 'it could not be read on this device.';
  const vault = bare(asBuilt.vault);
  if (!built.calls.some((c) => bare(c.address) === vault) || !onlyDepositsIntoTheVault(built, vault, asBuilt)) {
    return 'the deposit this device built could not be read as a call to this vault.';
  }
  if (!sameList(finished.calls.map(callKey), built.calls.map(callKey))) {
    return 'it does not make the calls to the vault this device built.';
  }
  const made = finished.coinsForContracts;
  const takes = finished.publicTakes;
  if (made === undefined || takes === undefined || takes === null) {
    return 'what it pays into the vault could not be read on this device.';
  }
  /* A coin made and spent inside the transaction is never held by its contract, so it can be no deposit's coin. */
  if (made.some((c) => c.madeAndSpent === true))
    return 'it makes a private coin for a contract and spends it again at once.';
  const coins = made;
  if ('coin' in asBuilt) {
    const own = bare(asBuilt.coin);
    if (coins.length !== 1 || coins[0]!.contract !== vault || bare(coins[0]!.commitment) !== own) {
      return 'it does not create the one coin this device built for this vault, exactly once.';
    }
    if (takes.length !== 0) return 'it takes public money into a contract, and this private deposit takes none.';
    return null;
  }
  if (coins.length !== 0) return 'it creates a private coin for a contract, and this public deposit creates none.';
  /* What the one public deposit call asks for is read by `readPublicDepositCall`; compared here with what was built. */
  const deposits = finished.publicDeposits;
  if (deposits === undefined) return 'what it pays into the vault could not be read on this device.';
  const deposit = deposits[0];
  if (deposits.length === 1 && deposit !== undefined && 'refused' in deposit && deposit.refused === 'split') {
    return 'its call is split across two parts of the transaction, so the chain could apply one part and refuse the other.';
  }
  if (
    takes.length !== 1 ||
    deposits.length !== 1 ||
    deposit === undefined ||
    'refused' in deposit ||
    bare(deposit.vault) !== vault ||
    bare(deposit.colour) !== bare(asBuilt.token) ||
    deposit.amount !== asBuilt.amount.toString()
  ) {
    return "it does not put exactly this token and amount into this vault's public deposit, once.";
  }
  return null;
}
