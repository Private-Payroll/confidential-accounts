import { afterEach, describe, expect, it, vi } from 'vitest';

import { newSecret } from '../keys/derivation.js';
import type { Placement } from './pieces.js';

/* `splitSecret` rebuilds what it cut before handing it back; this file replaces the splitting library to watch it
 * refuse, and stands alone because replacing a module changes it for every test in a file. */

const THREE: readonly Placement[] = [
  { label: 'Your Google account', holder: 'google:person@example.com' },
  { label: 'Printed', holder: 'paper' },
  { label: 'My other laptop', holder: 'device:laptop-2' }
];

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('shamir-secret-sharing');
});

describe('splitSecret proves its own output', () => {
  it('REFUSES a set the scheme cannot rebuild, rather than handing it back', async () => {
    /* RED WHEN: a set whose shares combine into something else is handed to the person, who learns it at recovery. */
    vi.doMock('shamir-secret-sharing', () => ({
      split: async (_secret: Uint8Array, count: number) =>
        Array.from({ length: count }, (_, i) =>
          Uint8Array.from({ length: 33 }, (__, j) => (i * 31 + j * 7 + 1) & 0xff)
        ),
      combine: async () => new Uint8Array(32).fill(9)
    }));
    const { splitSecret, RecoveryError } = await import('./pieces.js');
    await expect(splitSecret(newSecret(), THREE, 2).then(() => 'split')).rejects.toThrow(RecoveryError);
  });

  it('returns the set when the scheme is the real one', async () => {
    const { splitSecret } = await import('./pieces.js');
    const set = await splitSecret(newSecret(), THREE, 2);
    expect(set.pieces.length).toBe(3);
    expect(set.threshold).toBe(2);
  });
});
