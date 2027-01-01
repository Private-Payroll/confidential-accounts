/** What the page's own address may ask of it: a public token to start with, and which way. */
import { HEX64 } from 'vaults-core/core/crypto.js';

import type { Way } from './wallets/wallet.js';

/** A token's id in the one spelling the page compares, or null for text that is not one. Wallets write it in either case. */
export const tokenIn = (text: string): string | null => {
  const id = text.trim().toLowerCase();
  return HEX64.test(id) ? id : null;
};

/** What a link to this page may set. Never an amount, a receiver or a payment: a link's writer would choose them. */
export interface AskedFor {
  readonly token: string | null;
  readonly way: Way;
}

/** Reads the query of the page's address. Any other field is ignored, and a token named twice is none. */
export function askedFor(search: string): AskedFor {
  const query = new URLSearchParams(search);
  const [token, another] = query.getAll('token');
  return {
    token: token === undefined || another !== undefined ? null : tokenIn(token),
    way: query.get('way') === 'back' ? 'back' : 'in'
  };
}
