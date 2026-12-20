import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';

import * as account from '../../../contracts/managed/contract/index.js';
import { provingKeysHere } from '../../../contracts/test/keys-on-disk.js';
import { FIRST_STEP_CIRCUITS, LATER_STEP_CIRCUITS } from '../../../src/midnight/deferral.js';
import { checkedAccountKeys } from './vault-worker-entry.js';

/* A verifying key is used only if its digest is the one this build's compiled account carries; any other is refused by name. */
const KEYS = join(import.meta.dirname, '../../../contracts/managed/keys');
const fileOf = async (c: string): Promise<Uint8Array> => new Uint8Array(readFileSync(join(KEYS, `${c}.verifier`)));
const expected = account.expectedVk;
/* The keys and their digests come from a full compile of the account; the general checks compile without them. */
const ON_DISK = provingKeysHere();

describe.skipIf(!ON_DISK)(
  "THE KEYS THE WORKER BUILDS A COMPANY'S ACCOUNT WITH [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it("ARE THIS BUILD'S OWN, HANDED BACK IN THE ORDER THEY WERE ASKED FOR", async () => {
      const keys = checkedAccountKeys(fileOf, expected, sha256);
      const got = await keys.getVerifierKeys([...LATER_STEP_CIRCUITS]);
      /* RED WHEN: the keys come back in another order than asked, or as other bytes than the files served. */
      expect(got.map(([c]) => c)).toEqual([...LATER_STEP_CIRCUITS]);
      for (const [c, k] of got) expect(k, c).toEqual(await fileOf(c));
    });

    it("REFUSE A SERVED KEY THAT IS NOT THIS BUILD'S, BY ITS CIRCUIT", async () => {
      const swapped = async (c: string) => (c === LATER_STEP_CIRCUITS[0] ? fileOf(LATER_STEP_CIRCUITS[1]!) : fileOf(c));
      const keys = checkedAccountKeys(swapped, expected, sha256);
      /* RED WHEN: a key is used without its digest being compared with the build's. */
      await expect(keys.getVerifierKeys([...LATER_STEP_CIRCUITS])).rejects.toThrow(
        `the verifying key served for the company account's ${LATER_STEP_CIRCUITS[0]} circuit is not this build's`
      );
      const flipped = async (c: string) => {
        const k = await fileOf(c);
        k[k.length - 1] = (k[k.length - 1] ?? 0) ^ 1;
        return k;
      };
      /* RED WHEN: the comparison reads less than the whole key. */
      await expect(
        checkedAccountKeys(flipped, expected, sha256).getVerifierKey(FIRST_STEP_CIRCUITS[0]!)
      ).rejects.toThrow("is not this build's");
    });

    it('REFUSE A CIRCUIT THIS BUILD HAS NO KEY FOR, BEFORE ANYTHING IS FETCHED', async () => {
      const fetched: string[] = [];
      const keys = checkedAccountKeys(
        async (c) => {
          fetched.push(c);
          return fileOf(c);
        },
        expected,
        sha256
      );
      /* RED WHEN: a circuit missing from the build's digests is fetched and used anyway. */
      await expect(keys.getVerifierKey('notACircuit')).rejects.toThrow(
        'has no circuit called notACircuit in this build'
      );
      expect(fetched).toEqual([]);
    });
  }
);
