/** Until when the last fee a payer gave can land, kept in a file of its own, because the wallet is not always saved. */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';

/** Where the time is kept, beside the wallet's own state. */
const lastFeePath = (root: string, network: string, masterSeed: string): string =>
  join(root, '.wallet-state', `last-fee-${network}-${masterSeed.slice(0, 16)}.txt`);

/** Writes down that a fee was given whose transaction can land until `until`, epoch ms. */
export function writeLastFee(root: string, network: string, masterSeed: string, until: number): void {
  const file = lastFeePath(root, network, masterSeed);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, String(until));
}

/** Until when the last fee given can land, and when that was written, both epoch ms; null when none ever was. */
export function readLastFee(
  root: string,
  network: string,
  masterSeed: string
): { readonly until: number; readonly writtenAt: number } | null {
  const file = lastFeePath(root, network, masterSeed);
  const writtenAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  if (writtenAt === undefined) return null;
  const until = Number(readFileSync(file, 'utf8') || Number.NaN);
  /*
   * A file cut short by a crash still proves that a fee was given. No transaction lives longer than
   * `INTENT_LIFETIME_MS`, so that is taken as its end.
   */
  return { until: Number.isFinite(until) ? until : writtenAt + INTENT_LIFETIME_MS, writtenAt };
}
