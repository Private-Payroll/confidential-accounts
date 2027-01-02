/** What the page's own address may ask of it: a public token to start with, and which way. */
import { HEX64 } from 'vaults-core/core/crypto.js';

import type { Way } from './wallets/wallet.js';

/**
 * Reads a token's id, in lower case, the one spelling the page compares. Null for text that is not an id. Wallets write
 * ids in either case.
 */
export const tokenIn = (text: string): string | null => {
  const id = text.trim().toLowerCase();
  return HEX64.test(id) ? id : null;
};

/**
 * What a link to this page may choose. Never an amount, a receiver or a payment: whoever wrote the link would be
 * choosing them.
 */
export interface AskedFor {
  readonly token: string | null;
  readonly way: Way;
}

/**
 * Reads the query part of the page's address. Any other field is ignored, and an address that names two tokens chooses
 * neither.
 */
export function askedFor(search: string): AskedFor {
  const query = new URLSearchParams(search);
  const [token, another] = query.getAll('token');
  return {
    token: token === undefined || another !== undefined ? null : tokenIn(token),
    way: query.get('way') === 'back' ? 'back' : 'in'
  };
}
