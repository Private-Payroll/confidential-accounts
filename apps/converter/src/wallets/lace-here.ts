/** Tells whether Lace may be offered here without loading Lace's code, and is the one place that loads that code. */
import type { InitialAPI } from '@midnightntwrk/dapp-connector-api';

import type { PageWallet } from './wallet.js';

/** Written by the build, from the network it is for. */
declare const __LACE_OFFERED__: boolean | undefined;

/**
 * The name Lace gives itself. The browser lists its wallets under random keys, so the key does not say which one is
 * Lace.
 */
const LACE = 'io.lace.wallet';
/** The name an older Lace, which this page cannot use, put itself under. */
const LACE_BEFORE = 'mnLace';
/** The connector this page speaks to, by the first part of its version. */
const CONNECTOR = '4';

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const isConnector = (value: unknown): value is InitialAPI =>
  isObject(value) &&
  value['rdns'] === LACE &&
  String(value['apiVersion']).split('.')[0] === CONNECTOR &&
  typeof value['connect'] === 'function';

/** The connector Lace put in the page, or null; `isOld` where there is only one this page cannot speak to. */
export function laceIn(page: object = globalThis): { readonly lace: InitialAPI | null; readonly isOld: boolean } {
  const wallets: unknown = Reflect.get(page, 'midnight');
  if (!isObject(wallets)) return { lace: null, isOld: false };
  const all = Object.values(wallets);
  const lace = all.find(isConnector) ?? null;
  const isAnyLace = LACE_BEFORE in wallets || all.some((one) => isObject(one) && one['rdns'] === LACE);
  return { lace, isOld: lace === null && isAnyLace };
}

/** `cannot` is a Lace too old to convert; `not-offered` a build for a network where money is real, or with no converter. */
export type LacePresence = 'here' | 'absent' | 'cannot' | 'not-offered';

/** Asked each time it is shown: Lace may put itself in the page after the page has loaded. */
export function lacePresence(page: object = globalThis): LacePresence {
  if (typeof __LACE_OFFERED__ === 'undefined' || !__LACE_OFFERED__) return 'not-offered';
  const { lace, isOld } = laceIn(page);
  if (lace !== null) return 'here';
  return isOld ? 'cannot' : 'absent';
}

/** Lace as this page drives it, loaded when it is first wanted; null in a build that does not offer it. */
export async function laceHere(): Promise<PageWallet | null> {
  if (typeof __LACE_OFFERED__ === 'undefined' || !__LACE_OFFERED__) return null;
  const { laceWallet } = await import('./lace.js');
  return laceWallet();
}
