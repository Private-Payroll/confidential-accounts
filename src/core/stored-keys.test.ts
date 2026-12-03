/** The two derivations rows are kept by, pinned to known answers. */
import { describe, expect, it } from 'vitest';

import { accountDeployDigest, inviteKeyOf } from './stored-keys.js';

describe('the keys and digests the store keeps rows by', () => {
  it('DERIVES AN INVITATION KEY AND A DEPLOY DIGEST AS THEY HAVE ALWAYS BEEN DERIVED', () => {
    // RED WHEN: either derivation changes, which would orphan every kept invitation or deploy digest.
    expect(inviteKeyOf('tok-1')).toBe('65dcf16ea3dfa49069628089eb4a75483070f5584b2a21ee64912b5f621f12da');
    expect(accountDeployDigest('ZA==')).toBe('f882ad8408ccb9dc8a01300e3c46eb848059da61f43c658b9cf8fcd69237597f');
  });
});
