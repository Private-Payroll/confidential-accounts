/** Why the wallet refused to pay for what a page asked. */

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

/** What the wallet was about to add was not what the person approved, so it signed nothing. */
export class NotAsApproved extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'NotAsApproved';
  }
}

/**
 * The payment was finished and the page had already been answered, so it was
 * not handed over and what it set aside was let go.
 */
export class NotHandedOver extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'NotHandedOver';
  }
}
