/** Which kinds of token our fee payer balances, and what a balance sets aside. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk/facade';

/**
 * What the fee payer balances: DUST only. Adding a kind the company already balanced would spend it twice, and
 * the node refuses the transaction; adding a kind the company did not balance would spend the fee payer's own.
 */
export const SPONSOR_TOKEN_KINDS = ['dust'] as const;

/** What a balance booked, as the wallet SDK releases it: the recipe, or the transaction it became. */
export type Booking = Parameters<WalletFacade['revert']>[0];
