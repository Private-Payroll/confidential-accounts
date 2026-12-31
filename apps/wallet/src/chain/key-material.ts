import { type ZKConfigRegistry, zkConfigToProvingKeyMaterial } from '@midnightntwrk/midnight-js-types';
import { WasmProver } from '@midnightntwrk/wallet-sdk/prover-client/effect';
import type { KeyMaterialProvider } from '@midnightntwrk/zkir-v2';

import { keysServedHere } from '../config.js';

/**
 * What the wallet's proving threads read, from its own address: the network's circuits and the public parameters from the
 * wallet SDK's provider, which checks them, and a contract's from `contracts` when given. Any other location is refused.
 */
export const walletKeyMaterial = (at?: string, contracts?: ZKConfigRegistry): KeyMaterialProvider => {
  /* One provider an ask: it keeps what it read, and each answer is moved to the thread that asked, which empties it here.
     The address is read then too: a worker makes this as it loads, where no page may be looked for. */
  const network = (): KeyMaterialProvider => WasmProver.makeV9KeyMaterialProvider({ source: at ?? keysServedHere() });
  return {
    lookupKey: async (keyLocation) => {
      const contract = await contracts?.resolveKeyLocation(keyLocation);
      const found =
        contract === undefined ? await network().lookupKey(keyLocation) : zkConfigToProvingKeyMaterial(contract);
      if (found === undefined)
        throw new Error(`this wallet knows no circuit at "${keyLocation}", so it proved nothing.`);
      return found;
    },
    getParams: async (k) => network().getParams(k)
  };
};
