/** One signer's half of a call's private state: each value read off its own field, and refused by name when it cannot be read. */
import { toHex } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

import { signerHalfOf, type SignerMaterial } from './private-state.js';

/** Deterministic thirty-two bytes, so a failure fails the same way twice. */
const bytes32 = (seed: number): string => {
  let out = '';
  for (let i = 0; i < 32; i++) out += ((seed * 31 + i * 7) % 256).toString(16).padStart(2, '0');
  return out;
};

const ADA: SignerMaterial = {
  signingSecret: bytes32(1),
  blinding: bytes32(2),
  scope: bytes32(3)
};

describe('what a keyring entry becomes when a circuit asks for it', () => {
  /* RED WHEN any of the three is read off another field: a value of the right width, and "not a signer" from a sound device. */
  it('reads each of the three off the field it is named for', () => {
    const half = signerHalfOf(ADA);
    expect([toHex(half.secretKey), toHex(half.blinding), toHex(half.scope)]).toEqual([
      ADA.signingSecret,
      ADA.blinding,
      ADA.scope
    ]);
  });

  /* A scope filled in makes a leaf the account does not hold, and nothing says so.
     RED WHEN the absence is defaulted to anything at all, so the call returns a half rather than throwing. */
  it('REFUSES material written before vault scopes were recorded', () => {
    const { scope: _dropped, ...before } = ADA;
    expect(() => signerHalfOf(before)).toThrow(/vault scopes were recorded/);
  });

  /* RED WHEN the refusal tests the value's truthiness rather than the empty string and the absence by name. */
  it('REFUSES a scope that is present and empty, not only one that is absent', () => {
    expect(() => signerHalfOf({ ...ADA, scope: '' })).toThrow(/vault scopes were recorded/);
  });

  /* RED WHEN the width check is removed: the circuit's refusal for a short key names the signer, not the key. */
  it('REFUSES a signing key that is not thirty-two bytes, naming the width', () => {
    expect(() => signerHalfOf({ ...ADA, signingSecret: 'aabbcc' })).toThrow(/3 bytes and a signer's is thirty-two/);
  });
});

describe('the rights a seat was given reach every run it proves', () => {
  it("a seat's rights record is handed to the circuit, and one its scope does not commit to is refused", async () => {
    const { rightsOfRole, rightsScopeOf } = await import('vaults-core/core/seat-rights.js');
    const { signerMaterialOf } = await import('./private-state.js');
    const record = rightsOfRole('approver', ['9a'.repeat(32)]);
    const seat = {
      signingSecret: ADA.signingSecret,
      blinding: ADA.blinding,
      scope: rightsScopeOf(record),
      rights: record
    };
    /* RED WHEN: a seat seated with its role's rights proves runs with no record, and every approval it gives fails inside the proof. */
    const half = signerHalfOf(signerMaterialOf(seat));
    expect(half.rights).toMatchObject({ mayRaise: false, mayApprove: true, mayHold: true, everyVault: false });
    expect(toHex(half.rights!.vaults[0]!)).toBe('9a'.repeat(32));
    /* RED WHEN: a record the seat's leaf does not commit to is proved with, and the seat seems to hold rights it does not. */
    expect(() => signerHalfOf(signerMaterialOf({ ...seat, rights: rightsOfRole('admin', ['9a'.repeat(32)]) }))).toThrow(
      /not the ones this seat's leaf commits to/u
    );
    /* A seat on every vault holds no record. */
    expect(signerHalfOf(ADA).rights).toBeNull();
  });
});
