/** Money as text, exact: no figure here is rounded. */
import { assets, figureOf, NIGHT } from 'vaults-core/core/assets.js';

/** 1 DUST is 10^15 SPECKs, as the ledger's spec/dust.md has it. DUST is no asset, so it has no row to read this from. */
const DUST_DECIMALS = 15;

/** A count of the smallest unit, its thousands marked by a comma, which the amount box refuses. */
const counted = (atomic: bigint): string => atomic.toLocaleString('en');

/** STARs as NIGHT, exact: 1234567 is "1.234567" and 2500000 is "2.5". */
export function nightFromStars(stars: bigint): string {
  return figureOf(stars, assets.require(NIGHT).decimals);
}

/** The exact count of STARs, shown beside every NIGHT figure. */
export function exactStars(stars: bigint): string {
  return `${counted(stars)} STARs`;
}

/** SPECKs as DUST, exact to fifteen decimals. */
export const dustFromSpecks = (specks: bigint): string => figureOf(specks, DUST_DECIMALS);

/** The exact count of SPECKs, shown beside every DUST figure. */
export function exactSpecks(specks: bigint): string {
  return `${counted(specks)} SPECKs`;
}
