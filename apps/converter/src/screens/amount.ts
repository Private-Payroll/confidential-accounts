/** What a person typed for an amount, and an amount written out for them. */
import { AmountNotRead, figureOf, parseAmount } from 'vaults-core/core/assets.js';
import { formatTokenAmount, publicAmount } from 'vaults-ui/format/token-amount';

import type { TokenRow } from './tokens-view.js';

export type Typed =
  | { readonly of: 'empty' }
  | { readonly of: 'amount'; readonly units: bigint }
  | { readonly of: 'bad'; readonly why: 'not-a-number' | 'too-many-decimals' | 'whole-only' };

export const decimalsOf = (row: TokenRow | undefined): number => row?.listed?.decimals ?? 0;

export function typedAmount(text: string, row: TokenRow | undefined): Typed {
  if (text.trim() === '') return { of: 'empty' };
  const as = { symbol: row?.listed?.symbol ?? '', decimals: decimalsOf(row) };
  try {
    const units = parseAmount(text, as);
    return units === 0n ? { of: 'empty' } : { of: 'amount', units };
  } catch (e) {
    if (!(e instanceof AmountNotRead) || e.why === 'not-a-number') return { of: 'bad', why: 'not-a-number' };
    return { of: 'bad', why: as.decimals === 0 ? 'whole-only' : 'too-many-decimals' };
  }
}

/** An amount written out in the person's language, without its symbol. */
export const written = (units: bigint, decimals: number, language: string): string =>
  formatTokenAmount(publicAmount(units, decimals, 'units'), language);

/** The whole of what is held, as it would be typed. */
export const allOf = (row: TokenRow): string => figureOf(row.held, decimalsOf(row));
