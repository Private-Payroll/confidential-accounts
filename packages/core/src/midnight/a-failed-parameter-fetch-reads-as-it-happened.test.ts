/** The prover passes on what its source said of a missing file, and adds no advice that fits only one source. */
import { describe, expect, it } from 'vitest';

import { provingProviderFor } from '../testing/proving-from-files.js';
import type { KeyMaterialSource } from './wasm-proving.js';

describe('A PARAMETER FILE THAT DID NOT ARRIVE', () => {
  it('READS AS THE SOURCE SAID IT, WITH THE SIZE, AND WITH NOTHING ADDED', async () => {
    /* RED WHEN: the prover adds its own advice, and tells a browser's user to copy files onto a disk it never reads. */
    const why = 'the public parameters are not available (k=15). bls_midnight_2p15: 404 for /p/bls_midnight_2p15';
    let handed: KeyMaterialSource | null = null;
    const prover = provingProviderFor(
      {
        lookupKey: async () => undefined,
        getParams: async () => {
          throw new Error(why);
        }
      },
      {
        contract: async () => ({
          provingProvider: (km) => {
            handed = km;
            return { check: async () => [], prove: async () => new Uint8Array() };
          },
          Zkir: { deserialize: () => ({ getK: () => 15 }) }
        }),
        network: async () => {
          throw new Error('a contract circuit never loads the network prover');
        }
      }
    );
    await prover.check(new Uint8Array(), `contract:${'ab'.repeat(32)}/payout?vk=${'cd'.repeat(32)}`);
    const said = await handed!.getParams(15).then(
      () => '',
      (e: Error) => e.message
    );
    expect(said).toBe(`could not load the SRS for k=15: ${why}`);
  });
});
