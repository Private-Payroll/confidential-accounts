/** The tokens a wallet holds, as the page lists them: what each is called, and which public token a private one stands for. */
import { NETWORK } from 'midnight-identity/network';
import { tokenBehind } from 'native-token-converter';
import { NIGHT } from 'vaults-core/core/assets.js';
import { type ConverterToken, tokensListedOn } from 'vaults-core/core/converter-tokens.js';

import { tokenIn } from './address.js';
import { type Holdings, sideOf, type Way } from './wallets/wallet.js';

/**
 * What the list says of a token. A token that is not on the list has no name on the page, and its amounts are shown in
 * its smallest unit.
 */
export interface TokenNamed {
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly verified: boolean;
}

/** One token the wallet holds on the side it is converted from. */
export interface TokenRow {
  /** The public token's id, in both directions. */
  readonly token: string;
  /** Its id on the side it is held on. */
  readonly heldAs: string;
  /** In its smallest unit. */
  readonly held: bigint;
  readonly listed: TokenNamed | null;
}

export interface TokenRows {
  /** False where that side of the wallet could not be read. Having no rows then does not mean that nothing is held. */
  readonly read: boolean;
  /** The list's tokens first, in its order. */
  readonly rows: readonly TokenRow[];
  /** Whether there is public NIGHT, which this page does not offer to make private. */
  readonly nightHeld: boolean;
}

/** What an id the person pasted is to them. */
export type Pasted =
  | { readonly of: 'row'; readonly row: TokenRow }
  | { readonly of: 'night' }
  | { readonly of: 'not-an-id' }
  | { readonly of: 'not-held' }
  /** That side of the wallet could not be read, so whether it is held is not known. */
  | { readonly of: 'not-read' };

const LISTED = tokensListedOn(NETWORK);

/** What the list says of a public token, or null. */
export function namedOnTheList(token: string, listed: readonly ConverterToken[] = LISTED): TokenNamed | null {
  const found = listed.find((one) => one.token === token);
  if (found === undefined) return null;
  const { name, symbol, decimals, verified } = found;
  return { name, symbol, decimals, verified: verified !== undefined };
}

/**
 * The tokens a wallet can put in. A private token is here only where the public one behind it is known.
 *
 * @param converted - The public ids this browser converted before, which name private tokens that are not on the list.
 */
export function rowsOf(
  holdings: Holdings,
  way: Way,
  converted: readonly string[] = [],
  listed: readonly ConverterToken[] = LISTED
): TokenRows {
  const night = holdings.public.of === 'read' && holdings.public.tokens.some((t) => t.id === NIGHT && t.amount > 0n);
  const side = sideOf(holdings, way);
  if (side.of !== 'read') return { read: false, rows: [], nightHeld: night };
  const known = [...listed.map(({ token }) => token), ...converted].map((token) => ({ token }));
  const rows = side.tokens.flatMap(({ id, amount }): readonly TokenRow[] => {
    const token = way === 'in' ? id : tokenBehind(id, known)?.entry.token;
    if (token === undefined || token === NIGHT || amount <= 0n) return [];
    return [{ token, heldAs: id, held: amount, listed: namedOnTheList(token, listed) }];
  });
  const placeOf = ({ token }: TokenRow): number => {
    const at = listed.findIndex((one) => one.token === token);
    return at < 0 ? listed.length : at;
  };
  rows.sort((a, b) => placeOf(a) - placeOf(b) || (a.token < b.token ? -1 : 1));
  return { read: true, rows, nightHeld: night };
}

/**
 * Reads a pasted id, which is the public token's id in both directions. When turning back, it counts only if this
 * wallet holds that token's private form, private NIGHT included, because turning back is its only way out.
 */
export function pasted(text: string, holdings: Holdings, way: Way, listed: readonly ConverterToken[] = LISTED): Pasted {
  const token = tokenIn(text);
  if (token === null) return { of: 'not-an-id' };
  if (token === NIGHT && way === 'in') return { of: 'night' };
  const side = sideOf(holdings, way);
  if (side.of !== 'read') return { of: 'not-read' };
  const held = side.tokens.find(
    ({ id, amount }) => amount > 0n && (way === 'in' ? id === token : tokenBehind(id, [{ token }]) !== undefined)
  );
  if (held === undefined) return { of: 'not-held' };
  return { of: 'row', row: { token, heldAs: held.id, held: held.amount, listed: namedOnTheList(token, listed) } };
}
