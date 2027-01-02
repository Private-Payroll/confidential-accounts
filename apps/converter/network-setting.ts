/**
 * What the page's screens say of the network this build is for: whether it is real or a test, its name, and where its
 * token list is served.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { isNetworkId, networkIsReal, networkRecord } from 'vaults-core/core/networks.js';

export interface ShownNetwork {
  readonly test: boolean;
  readonly label: string;
  /** Where the page serves the network's token list, or null where none is kept. */
  readonly listPath: string | null;
}

/** The file of a network's token list, or null where this product keeps none. */
export function listFileOf(networkId: string): string | null {
  if (!isNetworkId(networkId)) return null;
  /* Every network's list is in one folder, so the folder is found through the one list that is always there. */
  const kept = dirname(createRequire(import.meta.url).resolve('vaults-core/core/converter-tokens.preprod.json'));
  const file = join(kept, `converter-tokens.${networkId}.json`);
  return existsSync(file) ? file : null;
}

export const shownNetwork = (networkId: string): ShownNetwork => ({
  test: !networkIsReal(networkId),
  label: networkRecord(networkId).label,
  listPath: listFileOf(networkId) === null ? null : `/tokens/${networkId}.json`
});
