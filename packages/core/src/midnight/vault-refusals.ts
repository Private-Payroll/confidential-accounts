/** The refusals a vault's payment or deposit stops with, each saying what resolves it; a vault's address is in none of their words. */

/* A plain send to a vault's address is money nobody can spend again, so no message shows the address: it is carried as the
 * `vaultAddress` property. Whatever prints a whole error object redacts that property. */
const WHICH_VAULT =
  ' (the vault is not named here: its address is the one value that destroys money when ' +
  'somebody pastes it into a wallet, and an error message is a screen. The caller ' +
  "holds it as this error's `vaultAddress` property, and an instrument names the vault by " +
  'the NAME it was deployed under.)';

/** The chain could not be read, which is retried; it is never the chain disagreeing, which is investigated before anything is paid. */
export class VaultChainUnreadable extends Error {
  constructor(
    readonly vaultAddress: string,
    why: string,
    // Which balance was not read changes only the sentence: a caller acts the same on both.
    about: 'note-pool' | 'public-balance' = 'note-pool'
  ) {
    super(
      `this vault's balance cannot be confirmed, because the chain could not be read: ${why}. ` +
        (about === 'note-pool'
          ? '**No local number is returned, deliberately** — the pool alone is our bookkeeping ' +
            'and not the money, and a balance nothing has reconciled is the thing this refusal ' +
            'exists to stop being shown. '
          : '**There is no local number to fall back to, and that is the design rather than a ' +
            "gap** — a contract's unshielded balance is the LEDGER's own figure, per contract " +
            'per colour, and this client keeps no second copy of it. ') +
        'This is NOT the chain disagreeing; it is us not knowing. Retry, ' +
        'and if it persists look at the indexer rather than the pool.' +
        WHICH_VAULT
    );
    this.name = 'VaultChainUnreadable';
  }
}

/** The vault's note pool and the chain hold different notes, so its balance is unknown until they are reconciled. */
export class VaultPoolDisagreesWithChain extends Error {
  constructor(
    readonly vaultAddress: string,
    detail: string
  ) {
    super(
      `this vault's pool disagrees with the chain, so it has no balance to report: ${detail}. ` +
        'Rebuild the pool from the chain before spending — see replayVault in ' +
        'packages/core/src/midnight/vault-recovery.ts.' +
        WHICH_VAULT
    );
    this.name = 'VaultPoolDisagreesWithChain';
  }
}

/** A run this vault cannot pay. One type for every reason, because none of them makes it safe to start paying. */
export class VaultCannotAfford extends Error {
  constructor(
    readonly vaultAddress: string,
    readonly why:
      | 'chain-unreadable'
      | 'pool-disagrees'
      | 'notes-do-not-cover'
      // The public side has no local record to disagree with the chain, so its one shortfall is a sum.
      | 'public-balance-short',
    detail: string,
    options?: { cause?: unknown }
  ) {
    super(
      `this run cannot be paid out of this vault (${why}): ${detail} — so nothing is submitted. ` +
        '**A run started against a pool nothing has reconciled pays until it stops**, and it ' +
        'stops mid-run: the payees before the shortfall are paid, the ones after are not, and ' +
        'the split is arbitrary.' +
        WHICH_VAULT,
      options
    );
    this.name = 'VaultCannotAfford';
  }
}

/** This vault already holds notes on the chain, so an empty pool written for it would say its money does not exist. */
export class VaultAlreadyHoldsNotes extends Error {
  constructor(
    readonly vaultAddress: string,
    holds: bigint
  ) {
    super(
      `refusing to start an EMPTY note pool for a vault whose on-chain set holds ${holds} ` +
        'note(s). An empty pool is a claim that this vault has no money, and writing one here ' +
        'would make that claim about a treasury that exists: balance would report zero and every ' +
        'commitment on chain would read as unexplained. **This is not a new vault** — it is a ' +
        'vault whose pool record is missing, which is what replayVault ' +
        '(packages/core/src/midnight/vault-recovery.ts) rebuilds, from the chain and the payment history. ' +
        WHICH_VAULT
    );
    this.name = 'VaultAlreadyHoldsNotes';
  }
}
