import type { ThisBuildsAccountKeys } from 'midnight-identity/profile/creation-sign';
import { first, later, missing, verifiers } from 'virtual:this-builds-account-keys';

/** The company account's key digests this wallet was built with, by circuit (`apps/wallet/this-builds-account-keys.ts`),
 * or why there are none. */
export type BuiltAccountKeys =
  { readonly of: 'built'; readonly keys: ThisBuildsAccountKeys } | { readonly of: 'missing'; readonly why: string };

const bytes = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../gu) ?? [], (x) => Number.parseInt(x, 16));

export function builtAccountKeys(): BuiltAccountKeys {
  if (missing !== null || first.length === 0 || later.length === 0) {
    return { of: 'missing', why: missing ?? "this wallet was built without the company account's compiled keys" };
  }
  return {
    of: 'built',
    keys: {
      first: new Map(first.map(([c, h]) => [c, bytes(h)] as [string, Uint8Array])),
      later: new Map(later.map(([c, h]) => [c, bytes(h)] as [string, Uint8Array]))
    }
  };
}

/** The verifier keys this wallet was built with, every step's, which it builds a company's creation with so it never
 * takes them from a page; null when it was built without. */
export function builtVerifierKeys(): ReadonlyMap<string, Uint8Array> | null {
  if (missing !== null || verifiers.length === 0) return null;
  return new Map(verifiers.map(([c, h]) => [c, bytes(h)] as [string, Uint8Array]));
}
