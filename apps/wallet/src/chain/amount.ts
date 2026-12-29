/** Money as text, exact: no figure here is rounded. */
import { assets, formatAmount, NIGHT } from 'vaults-core/core/assets.js';

/** 1 DUST is 10^15 SPECKs, as the ledger's spec/dust.md has it. DUST is no asset, so it has no row to read this from. */
const DUST_DECIMALS = 15;

/** The one spelling the amount box takes: a dot, no mark between thousands, and no zeros at the end. */
const withoutEndZeros = (figure: string): string => figure.replace(/\.?0+$/u, '');

/** A count of the smallest unit, its thousands marked by a comma, which the amount box refuses. */
const counted = (atomic: bigint): string => atomic.toLocaleString('en');

/** STARs as NIGHT, exact: 1234567 is "1.234567" and 2500000 is "2.5". */
export function nightFromStars(stars: bigint): string {
  return withoutEndZeros(formatAmount(stars, assets.require(NIGHT)));
}

/** The exact count of STARs, shown beside every NIGHT figure. */
export function exactStars(stars: bigint): string {
  return `${counted(stars)} STARs`;
}

/** SPECKs as DUST, exact to fifteen decimals. */
export function dustFromSpecks(specks: bigint): string {
  const digits = String(specks).padStart(DUST_DECIMALS + 1, '0');
  return withoutEndZeros(`${digits.slice(0, -DUST_DECIMALS)}.${digits.slice(-DUST_DECIMALS)}`);
}

/** The exact count of SPECKs, shown beside every DUST figure. */
export function exactSpecks(specks: bigint): string {
  return `${counted(specks)} SPECKs`;
}
