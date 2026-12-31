/** Which fields of a call's record are one signer's own, asserted exactly against a record a device really holds. */
import { privateStateFor } from 'vaults-contracts/test/simulator';
import { SIGNER_ONLY_FIELDS } from 'vaults-core/midnight/what-a-device-may-persist.js';
import { describe, expect, it } from 'vitest';

describe("the fields that are one signer's own", () => {
  // RED WHEN: a field of the signer's own drops off the list, or another field joins it.
  it("are exactly the four that are one person's", () => {
    expect(Object.keys(SIGNER_ONLY_FIELDS).sort()).toEqual(['blinding', 'rights', 'scope', 'secretKey']);
  });

  // RED WHEN: the record a device holds gains or loses a field and nobody has said which half it belongs to.
  it('leave exactly the rest of a real record, so a field added to it is placed by hand', () => {
    const rest = Object.keys(privateStateFor(1)).filter((name) => !Object.hasOwn(SIGNER_ONLY_FIELDS, name));
    expect(rest.sort(), "say whether the new field is the signer's own or the account's").toEqual([
      'assetBlinding',
      'assetId',
      'changeAmount',
      'changeBatchDigest',
      'payKeys',
      'pinAnyLeaf',
      'pinnedPath',
      'proposalSalt'
    ]);
  });
});
