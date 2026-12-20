import { describe, expect, it } from 'vitest';

import * as account from '../../../../contracts/managed/contract/index.js';
import { provingKeysHere } from '../../../../contracts/test/keys-on-disk.js';
import { FIRST_STEP_CIRCUITS, LATER_STEP_CIRCUITS } from '../../../../src/midnight/deferral.js';
import { builtAccountKeys } from './this-builds-account-keys.js';

/* The digests are taken from this build's key files, which only a full compile of the account produces. */
const ON_DISK = provingKeysHere();

/* The wallet's digests, from the key files at build time, equal the compiled account's own, circuit for circuit and in step order. */
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe.skipIf(!ON_DISK)(
  "THE COMPANY ACCOUNT'S KEYS THIS WALLET IS BUILT WITH [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    it("ARE THE COMPILER'S OWN DIGESTS OF THIS BUILD'S KEYS, STEP BY STEP AND IN ORDER", () => {
      const built = builtAccountKeys();
      if (built.of !== 'built') throw new Error(built.why);
      /* RED WHEN the digests are taken from anything but this build's key files, or a step's list or order drifts. */
      expect([...built.keys.first.keys()]).toEqual([...FIRST_STEP_CIRCUITS]);
      expect([...built.keys.later.keys()]).toEqual([...LATER_STEP_CIRCUITS]);
      for (const [c, d] of [...built.keys.first, ...built.keys.later]) expect(hex(d), c).toBe(account.expectedVk[c]);
    });
  }
);
