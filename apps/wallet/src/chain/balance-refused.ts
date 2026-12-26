/** Why this wallet refused to pay for a deposit. */

export class BalanceRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BalanceRefused';
  }
}

/** The wallet could not read the chain, so it balanced nothing. */
export class ChainUnread extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'ChainUnread';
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
