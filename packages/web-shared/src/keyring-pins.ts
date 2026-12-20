/** The account each company is pinned to in the person's saved keys, sealed with the seats so a service holding the copy
 * can neither read nor change it: a label alone does not name an account, since anyone can deploy one carrying it. */
import { isCompanyLabel } from 'midnight-identity/profile/company-label';
import { z } from 'zod';

import { HEX64 } from '../../../src/core/crypto.js';
import type { Keyring } from './keyring-blob.js';

/** How the account was learned: off the deploy this wallet signed, confirmed by the joining person, or from the registry. */
const PIN_FROM = ['created', 'invited', 'restored'] as const;
export type PinFrom = (typeof PIN_FROM)[number];

export const keptPin = z.object({ account: z.string().regex(HEX64), from: z.enum(PIN_FROM), at: z.string() });

/** One company's account as this wallet pinned it, and when. */
export type KeptPin = z.infer<typeof keptPin>;

/** The pin kept for `label`, or null when none is. */
export function pinIn(k: Keyring, label: string): KeptPin | null {
  return Object.prototype.hasOwnProperty.call(k.pins ?? {}, label) ? (k.pins?.[label] ?? null) : null;
}

/** Pins `account` as the company `label`'s, once: keys already pinning the label, to any account, are returned as they
 * are, so a write never moves a pin. @throws Error when `label` or `account` is not one. */
export function withPin(k: Keyring, label: string, account: string, from: PinFrom, at: string): Keyring {
  const lower = account.toLowerCase();
  if (!isCompanyLabel(label) || !HEX64.test(lower))
    throw new Error("that is not a company's label and account, so nothing was pinned. Nothing was changed.");
  if (pinIn(k, label) !== null) return k;
  return { ...k, pins: { ...(k.pins ?? {}), [label]: { account: lower, from, at } } };
}
