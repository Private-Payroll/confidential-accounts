/** An offer of vault keys a device is served is read as the company keeps one, or refused by name. */
import { describe, expect, it } from 'vitest';

import { servedOfferOf } from './vault-keys.js';

const SEALED = { iv: '0a0b', tag: '0c0d', body: '0e0f' };
const served = {
  person: 'bo',
  seat: 'AB'.repeat(32),
  signingKey: 'cd'.repeat(32),
  recordsKey: 'ef'.repeat(32),
  sealed: SEALED
};

describe('AN OFFER OF VAULT KEYS, AS SERVED', () => {
  it('IS READ AS THE COMPANY KEEPS IT: ITS KEYS FOLDED, NOTHING BUT THE KEPT FIELDS CARRIED', () => {
    /* RED WHEN: a served offer is handed on as served, its case unfolded or a field the company does not keep carried. */
    expect(servedOfferOf({ ...served, note: 'more' })).toEqual({ ...served, seat: 'ab'.repeat(32) });
  });

  it('IS REFUSED BY NAME WHEN A KEY IS NOT 64 HEX CHARACTERS, ITS SEALED PARTS ARE NOT HEX, OR IT NAMES NO PERSON', () => {
    /* RED WHEN: an offer is read by the shape of its fields alone. */
    for (const bad of [
      { ...served, signingKey: 'not a key' },
      { ...served, sealed: { ...SEALED, body: 'zz' } },
      { ...served, person: undefined }
    ])
      expect(() => servedOfferOf(bad)).toThrow(expect.objectContaining({ name: 'ServedOfferNotKept' }));
  });
});
