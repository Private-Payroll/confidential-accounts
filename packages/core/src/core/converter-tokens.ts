/**
 * The tokens the converter's page and the wallet can name on each network, from one list file for each network, and
 * which of them are verified.
 */
import { type ListedToken, readTokenList } from 'native-token-converter';
import { z } from 'zod';

import { NIGHT } from './assets.js';
import preprod from './converter-tokens.preprod.json' with { type: 'json' };

/** The sentence that stands beside the mark. */
export const VERIFIED_SAYS =
  'Verified means we confirmed who issues the token. It does not mean the token is safe, or that it will keep its value.';

const filledIn = z.string().refine((text) => text.trim() !== '');

/** Who issues the token, how that was confirmed, and the day it was. */
const MARK = z.strictObject({ issuer: filledIn, how: filledIn, on: z.iso.date() });

export type VerifiedMark = z.infer<typeof MARK>;

/** A token on a list; one with no `verified` is shown as unverified. */
export type ConverterToken = ListedToken & { readonly verified?: VerifiedMark };

const LISTS: Readonly<Record<string, unknown>> = { preprod };

/** Two names or symbols that differ only in these ways look alike to a person. */
const asRead = (text: string): string => text.trim().toLowerCase();

/**
 * Reads a token list for one network: the library's reading, then what this product refuses besides.
 *
 * @throws naming the entry: for NIGHT, a field it does not know, a mark that is not whole, or a name or symbol an earlier entry has
 */
export function readConverterTokens(list: unknown, networkId: string): readonly ConverterToken[] {
  const names = new Set<string>();
  const symbols = new Set<string>();
  return readTokenList(list, networkId).tokens.map((token: ListedToken & { readonly verified?: unknown }, at) => {
    const refuse = (why: string): never => {
      throw new Error(`entry ${at + 1} of the token list for ${networkId} (${JSON.stringify(token.symbol)}) ${why}`);
    };
    const { verified, token: id, name, symbol, decimals, ...unknown } = token;
    const listed = { token: id, name, symbol, decimals };
    const [other] = Object.keys(unknown);
    if (other !== undefined) refuse(`has the field ${JSON.stringify(other)}, which this product does not know`);
    if (listed.token === NIGHT) refuse('is NIGHT, which the converter does not offer');
    if (names.has(asRead(listed.name))) refuse('has the name of an entry before it');
    if (symbols.has(asRead(listed.symbol))) refuse('has the symbol of an entry before it');
    names.add(asRead(listed.name));
    symbols.add(asRead(listed.symbol));
    if (verified === undefined) return listed;
    const mark = MARK.safeParse(verified);
    if (!mark.success) {
      return refuse(
        'has a verified mark that is not an issuer and a how, each as text, and on, a real date as YYYY-MM-DD'
      );
    }
    return { ...listed, verified: mark.data };
  });
}

/** The tokens listed for a network. A network with no list file is not an error: its list is empty. */
export const tokensListedOn = (networkId: string): readonly ConverterToken[] =>
  Object.hasOwn(LISTS, networkId) ? readConverterTokens(LISTS[networkId], networkId) : [];
