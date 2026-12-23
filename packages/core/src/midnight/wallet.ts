/** The company's wallet: it balances its own shielded and unshielded legs, never DUST, which the fee payer adds. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk/facade';

import type { CustomerWallet, Serializable } from './providers.js';

/**
 * What the company balances: its own shielded and unshielded legs, never DUST. The company's wallet holds no
 * NIGHT registered for DUST, so it has none to offer.
 */
export const CUSTOMER_TOKEN_KINDS = ['shielded', 'unshielded'] as const;

/**
 * What the fee payer balances: DUST only. Adding a kind the company already balanced would spend it twice, and
 * the node refuses the transaction; adding a kind the company did not balance would spend the fee payer's own.
 */
export const SPONSOR_TOKEN_KINDS = ['dust'] as const;

/** The part of the wallet SDK's facade a balancing wallet uses, typed by the facade's own signatures. */
export type BalancingWallet = Pick<
  WalletFacade,
  'adoptTransaction' | 'balanceUnboundTransaction' | 'signRecipe' | 'finalizeRecipe' | 'revert'
>;

/** What a balance booked, as the wallet SDK releases it: the recipe, or the transaction it became. */
export type Booking = Parameters<WalletFacade['revert']>[0];

/** Signs the company's unshielded segment: its keystore. */
export type SegmentSigner = Parameters<WalletFacade['signRecipe']>[1];

/**
 * A company's wallet that balances only what it owns. Its answer is the wallet SDK's sealed, finalised handle,
 * which the fee payer adds DUST to; the company never holds or spends DUST itself.
 */
export class SponsoredCustomerWallet implements CustomerWallet {
  constructor(
    private wallet: BalancingWallet,
    private sign: SegmentSigner,
    private keys: { coinPublicKey: string; encryptionPublicKey: string }
  ) {}

  coinPublicKey(): string {
    return this.keys.coinPublicKey;
  }

  encryptionPublicKey(): string {
    return this.keys.encryptionPublicKey;
  }

  /**
   * Balances, signs and finalises the company's legs of `tx`, answering the sealed handle the fee payer adds DUST to.
   * A signing that fails releases the booking here; a finalising that fails is released by the wallet SDK itself.
   */
  async balanceOwnLegs(tx: Serializable, ttl: Date): Promise<Serializable> {
    const handle = this.wallet.adoptTransaction(tx.serialize(), 'Unbound');
    const recipe = await this.wallet.balanceUnboundTransaction(handle, {
      ttl,
      tokenKindsToBalance: [...CUSTOMER_TOKEN_KINDS]
    });
    let signed: Awaited<ReturnType<BalancingWallet['signRecipe']>>;
    try {
      signed = await this.wallet.signRecipe(recipe, this.sign);
    } catch (e) {
      try {
        await this.wallet.revert(recipe);
      } catch {
        /* the signing failure is the one passed on */
      }
      throw e;
    }
    return this.wallet.finalizeRecipe(signed);
  }

  /**
   * Releases a booking this wallet made, for the layer that abandons an attempt between the company's phase and the
   * fee payer's. Raises its own failure; callers with an earlier failure to protect swallow it.
   */
  async release(booking: Booking): Promise<void> {
    await this.wallet.revert(booking);
  }
}
