/** Why this wallet refused to pay for a deposit. */
import { Predicate } from 'effect';
import { causesOf } from 'vaults-core/midnight/wallet-sdk-failure.js';

import { fieldOf } from './fields-read-off-unknown-values.js';

export class BalanceRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BalanceRefused';
  }
}

/** The wallet holds enough of a public token and no one coin of it covers the deposit, which the chain takes from one coin only. */
export class NoOneCoinCovers extends BalanceRefused {
  constructor(
    readonly token: string,
    readonly amount: bigint
  ) {
    super(
      `no single coin of your public balance covers this deposit, and the network takes one from one coin only. Send ` +
        'that much to your own public address first, which makes one coin, then try again. Nothing has been paid.'
    );
    this.name = 'NoOneCoinCovers';
  }
}

/** What the wallet SDK said is short, at any depth: its tagged error, or the balancer's own, which names no amount. */
export const shortOf = (e: unknown): { readonly token: string; readonly amount: string } | null => {
  const thrown: unknown[] = e instanceof AggregateError ? e.errors : [e];
  const said = thrown
    .flatMap((each) => [...causesOf(each)])
    .find(
      (c) =>
        Predicate.isTagged(c, 'Wallet.InsufficientFunds') ||
        (c instanceof Error && typeof fieldOf(c, 'tokenType') === 'string')
    );
  if (said === undefined) return null;
  const type = fieldOf(said, 'tokenType');
  return { token: String(fieldOf(type, 'raw') ?? type ?? ''), amount: String(fieldOf(said, 'amount') ?? '') };
};

/** True when the wallet SDK said the wallet does not hold enough. */
export const saysNotEnough = (e: unknown): boolean => shortOf(e) !== null;
