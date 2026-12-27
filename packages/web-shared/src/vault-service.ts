import type { Hex } from 'vaults-core/core/crypto.js';

/** The company vault route a device calls; everything a device reads of a vault it reads from the chain itself. */
export interface VaultService {
  /** Has the service record a vault of the company's, which it does only on what the chain shows. */
  made(vault: Hex): Promise<unknown>;
}
