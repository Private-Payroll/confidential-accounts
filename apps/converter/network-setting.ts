/** Which network a build of this page is for, as its screens say it: real or test, its name, and its token list if one is kept. */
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

/** The kept list of a network's tokens, or null. */
export function listFileOf(networkId: string): string | null {
  if (!isNetworkId(networkId)) return null;
  /* The lists lie beside one another, so the folder is found by one that is there. */
  const kept = dirname(createRequire(import.meta.url).resolve('vaults-core/core/converter-tokens.preprod.json'));
  const file = join(kept, `converter-tokens.${networkId}.json`);
  return existsSync(file) ? file : null;
}

export const shownNetwork = (networkId: string): ShownNetwork => ({
  test: !networkIsReal(networkId),
  label: networkRecord(networkId).label,
  listPath: listFileOf(networkId) === null ? null : `/tokens/${networkId}.json`
});
