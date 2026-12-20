/** A change whose link to the pay key it replaces is not a field element is not believed, and no device throws on it. */
import { describe, expect, it, vi } from 'vitest';

import type { Hex } from '../../../src/core/crypto.js';
import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import type * as Shape from '../../../src/midnight/directory-change-shape.js';
import { ADA, aRotation, aWorld, BO, CY, DEE, deviceOn } from './company-key-here.test-support.js';

/* The shape gate as a directory filed before it checked the field: any 64 hex characters pass as the link. */
vi.mock('../../../src/midnight/directory-change-shape.js', async (real) => {
  const actual = await real<typeof Shape>();
  return {
    ...actual,
    rotateShaped: (c: Parameters<typeof actual.rotateShaped>[0]) =>
      actual.rotateShaped({
        ...c,
        previousPayKey: actual.HEX64.test(c.previousPayKey) ? ('00'.repeat(32) as Hex) : c.previousPayKey
      })
  };
});

describe('A LINK OUTSIDE THE FIELD', () => {
  it('leaves the change not believed on every seat that opens it, which still holds every key below it', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = await deviceOn(w, ADA).key();
    w.retire(DEE);
    await aRotation(w, BO, { key: newNonceSecret(), previous: k1.payKey!, link: 'ff'.repeat(32) as Hex });
    /* RED WHEN: a link the account's circuits cannot open throws on every seat's device instead of being not believed. */
    const ada = await deviceOn(w, ADA).key();
    expect([ada.epoch, ada.newest, ada.key]).toEqual([1, 2, k1.key]);
    expect(() => ada.sealing()).toThrow(/not one the account can open/u);
  });
});
