/**
 * A stored signer leaf that disagrees with the leaf the owning device computes is refused, in its own sentence.
 * The expected values never come through the code under test: the curve directly, an independent leaf construction, hand-built stored values.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';

import { SimulatedCommitments } from './ledger.js';
import { redactSecrets } from './redact-secrets.js';
import { ownLeafReading, requireOwnLeaf, seatOnThisDevice } from './signer-leaf.js';

/* Fixed device material. Deterministic on purpose: a random keypair would make
 * a failure impossible to reproduce from the output alone. */
const SIGNING_SECRET = '11'.repeat(32);
const BLINDING = '22'.repeat(32);
const STRANGER_SECRET = '33'.repeat(32);
const OTHER_BLINDING = '44'.repeat(32);

/* A stored value no derivation produced, and not a repeating one, so the sixteen characters a refusal prints identify it. */
const HAND_BUILT = '0123456789abcdef' + 'fedcba9876543210' + '00112233445566778899aabbccddeeff';

/** ed25519 straight from the curve, a negative control: the leaf over it is not the one `requireSigner()` looks for. */
const publicKeyOf = (secretHex: string): string => bytesToHex(ed25519.getPublicKey(hexToBytes(secretHex)));

/** The default scope, written out rather than read off the scheme. */
const ALL_VAULTS = bytesToHex(sha256(new TextEncoder().encode('midnight-accounts:scope:all')));

/** A second implementation of `SimulatedCommitments.signerPublicKey` from its description: hmac(sha256, sk, "simulated-signer-pk"). */
const independentPk = (secretHex: string): string =>
  bytesToHex(hmac(sha256, hexToBytes(secretHex), new TextEncoder().encode('simulated-signer-pk')));

/**
 * A second implementation of `SimulatedCommitments.signerLeaf` from its description: hmac(sha256, blinding, "signer-leaf:<pk>:<scope>"),
 * the default scope sha256("midnight-accounts:scope:all"). If this and the scheme stop agreeing, one of them moved.
 */
const independentLeaf = (publicKey: string, blinding: string, scope = ALL_VAULTS): string =>
  bytesToHex(hmac(sha256, hexToBytes(blinding), new TextEncoder().encode('signer-leaf:' + publicKey + ':' + scope)));

/** The whole derivation, independently, from a secret. */
const independentFrom = (secretHex: string, blinding: string, scope = ALL_VAULTS): string =>
  independentLeaf(independentPk(secretHex), blinding, scope);

const device = { signingSecret: SIGNING_SECRET, blinding: BLINDING };
const seatWith = (leaf: string | null) => ({ id: 'sgn_abcdefghij', leafCommitment: leaf });

describe('the stored signer leaf, against the device that has to reproduce it', () => {
  // The one that must fail when the two disagree.

  it('REFUSES a stored leaf this device does not compute', () => {
    /* Hand-built. Sixty-four hex characters that no derivation in this
     * repository produced, which is what makes this side independent. */
    const stored = HAND_BUILT;
    expect(stored).toHaveLength(64);

    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);

    expect(reading.verdict).toBe('disagrees');
    expect(reading.stored).toBe(stored);
    /* Asserted against the independent construction, not merely "not the stored one", which excludes one value of all of them. */
    expect(reading.derived).toBe(independentFrom(SIGNING_SECRET, BLINDING));
    expect(() => requireOwnLeaf(reading)).toThrow(/COMPUTES A DIFFERENT LEAF/);
  });

  it('refuses a leaf that agrees for 62 of its 64 characters', () => {
    /* A comparison that reads one character passes every fixture that differs
     * everywhere. This one differs in the last two. */
    const real = independentFrom(SIGNING_SECRET, BLINDING);
    const nearly = real.slice(0, 62) + (real.endsWith('00') ? '11' : '00');
    expect(nearly).not.toBe(real);
    expect(nearly.slice(0, 62)).toBe(real.slice(0, 62));

    expect(ownLeafReading(seatWith(nearly), device, SimulatedCommitments).verdict).toBe('disagrees');
  });

  it('REFUSES when the blinding on this device is not the one the leaf was built from', () => {
    /* The realistic case: the record is right and the device's blinding is not (a wrong backup), and the seat is dead either way. */
    const stored = independentFrom(SIGNING_SECRET, BLINDING);
    const restoredWrong = { signingSecret: SIGNING_SECRET, blinding: OTHER_BLINDING };

    const reading = ownLeafReading(seatWith(stored), restoredWrong, SimulatedCommitments);

    expect(reading.verdict).toBe('disagrees');
    expect(reading.derived).toBe(independentFrom(SIGNING_SECRET, OTHER_BLINDING));
    expect(() => requireOwnLeaf(reading)).toThrow(/COMPUTES A DIFFERENT LEAF/);
  });

  it('REFUSES when the signing secret on this device is not the one the leaf was built from', () => {
    /* The mirror of the case above, and the reason the derivation may not
     * ignore either half of the material. */
    const stored = independentFrom(SIGNING_SECRET, BLINDING);
    const wrongKey = { signingSecret: STRANGER_SECRET, blinding: BLINDING };

    const reading = ownLeafReading(seatWith(stored), wrongKey, SimulatedCommitments);

    expect(reading.verdict).toBe('disagrees');
    expect(reading.derived).toBe(independentFrom(STRANGER_SECRET, BLINDING));
    expect(() => requireOwnLeaf(reading)).toThrow(/COMPUTES A DIFFERENT LEAF/);
  });

  it('refuses a roster substituted whole, because the key is DERIVED and not read', () => {
    /* The stored leaf is a stranger's real leaf over this device's blinding: only a check deriving the public key from this device's secret tells. */
    const strangers = independentFrom(STRANGER_SECRET, BLINDING);

    expect(ownLeafReading(seatWith(strangers), device, SimulatedCommitments).verdict).toBe('disagrees');
  });

  // And the three states that are not that one.

  it('agrees on a seat this device really owns', () => {
    const stored = independentFrom(SIGNING_SECRET, BLINDING);

    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);

    expect(reading.verdict).toBe('agrees');
    expect(reading.derived).toBe(stored);
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('agrees on a stored leaf recorded in UPPER case', () => {
    /* A stored leaf in capitals is the same leaf; reporting it as a mismatch would be a lockout invented by this check. */
    const stored = independentFrom(SIGNING_SECRET, BLINDING).toUpperCase();
    expect(stored).not.toBe(independentFrom(SIGNING_SECRET, BLINDING));

    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);

    expect(reading.verdict).toBe('agrees');
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('says no-stored-leaf for a signer created before leaves were recorded, and does not refuse', () => {
    const reading = ownLeafReading(seatWith(null), device, SimulatedCommitments);

    expect(reading.verdict).toBe('no-stored-leaf');
    expect(reading.stored).toBeNull();
    /* A null leaf still reads its own company: the chain's signer check refuses when they try to act. */
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('says no-seat when the roster holds no signer with this id, and does not refuse', () => {
    /* A seat not found by id is no-seat, not no-stored-leaf: the remedies differ, and the chain's signer check says "not a signer on this account". */
    const reading = ownLeafReading(undefined, device, SimulatedCommitments);

    expect(reading.verdict).toBe('no-seat');
    /* Both fields asserted to a value. `not.toBeNull()` passes for every string
     * there is, and `signerId` had a fallback nothing read. */
    expect(reading.signerId).toBe('(no seat)');
    expect(reading.derived).toBe(independentFrom(SIGNING_SECRET, BLINDING));
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('says no-device-key when no material was offered at all, and does not refuse', () => {
    const reading = ownLeafReading(seatWith(HAND_BUILT), null, SimulatedCommitments);

    expect(reading.verdict).toBe('no-device-key');
    expect(reading.derived).toBeNull();
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('REFUSES key material that is here and is not usable, which is not the same state', () => {
    /* A device entry that cannot produce a leaf holds a seat it can never prove: `disagrees` by the other door, refused. */
    for (const held of [
      { signingSecret: '', blinding: BLINDING },
      { signingSecret: SIGNING_SECRET, blinding: 'not-hex' },
      { signingSecret: SIGNING_SECRET.slice(0, 62), blinding: BLINDING },
      /* Anchored: an entry that contains 64 hex characters is not one that is 64 hex characters. */
      { signingSecret: '0x' + SIGNING_SECRET, blinding: BLINDING },
      { signingSecret: SIGNING_SECRET + SIGNING_SECRET, blinding: BLINDING }
    ]) {
      const reading = ownLeafReading(seatWith(HAND_BUILT), held, SimulatedCommitments);
      expect(reading.verdict).toBe('device-key-unusable');
      expect(reading.derived).toBeNull();
      expect(() => requireOwnLeaf(reading)).toThrow(/NOT A SIGNING SECRET AND A BLINDING/);
    }
  });

  it('keeps the unusable-material refusal distinguishable from its two neighbours', () => {
    const reading = ownLeafReading(
      seatWith(HAND_BUILT),
      { signingSecret: '', blinding: BLINDING },
      SimulatedCommitments
    );
    let message = '';
    try {
      requireOwnLeaf(reading);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }

    expect(message).toContain('NOT the case of no keys being saved for this company');
    expect(message).toContain('nothing can be derived from what is here to mismatch with');
    expect(message).not.toContain('COMPUTES A DIFFERENT LEAF');
  });

  // The refusal tells a person which case they are in.

  it('names the seat and both values, and denies the two cases it is not', () => {
    const stored = HAND_BUILT;
    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);

    let message = '';
    try {
      requireOwnLeaf(reading);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }

    expect(message).toContain('sgn_abcdefghij');
    /* Each value under its own label: the two remedies invert with the labels, so a message that swaps them is the defect. */
    expect(message).toMatch(new RegExp('roster records\\s+' + stored.slice(0, 16)));
    expect(message).toMatch(new RegExp('device computes\\s+' + reading.derived!.slice(0, 16)));
    /* It denies them rather than being silent about them, because a refusal
     * which could be mistaken for its neighbour is the defect. */
    expect(message).toContain('NOT the case of no keys being saved for this company');
    expect(message).toContain('this seat has no leaf');
    /* And it does not promise a door that does not exist. */
    expect(message).toMatch(/NO DOOR THAT REPAIRS A RECORDED LEAF IN PLACE/);
    /* It names a door that resolves it, and says plainly when neither door
     * applies rather than sending somebody to one that cannot work. */
    expect(message).toMatch(/restoring the key bundle/);
    expect(message).toMatch(/IF EVERY DEVICE ON THIS ACCOUNT REPORTS THIS/);
    expect(message).toMatch(/NOTHING WAS PROVED, NOTHING WAS SUBMITTED AND NOTHING WAS WRITTEN/);
  });

  it('survives the redaction every shown error goes through', () => {
    /* Sixteen characters, because `shownError` redacts any run of 32 or more hex characters before a person sees it. */
    const stored = HAND_BUILT;
    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);
    let message = '';
    try {
      requireOwnLeaf(reading);
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }

    const shown = redactSecrets(message);
    expect(shown).not.toContain('<redacted:hex>');
    expect(shown).toContain(stored.slice(0, 16));
    expect(shown).toContain(reading.derived!.slice(0, 16));
  });

  // The call site: a type, not a pin.

  it('seatOnThisDevice REFUSES a mismatch and returns no token to build on', () => {
    /* `Session.seat` is a `SeatOnThisDevice` whose brand `signer-leaf.ts` does not export, so this function is its only source; this proves it refuses. */
    expect(() => seatOnThisDevice(seatWith(HAND_BUILT), device, SimulatedCommitments)).toThrow(
      /COMPUTES A DIFFERENT LEAF/
    );
    expect(() =>
      seatOnThisDevice(seatWith(HAND_BUILT), { signingSecret: '', blinding: BLINDING }, SimulatedCommitments)
    ).toThrow(/NOT A SIGNING SECRET AND A BLINDING/);
  });

  it('seatOnThisDevice carries the verdict for the four states that are allowed to pass', () => {
    /* Not a claim the seat can act: the chain's signer check refuses at the moment of acting. The token says which of the four a person is in. */
    const owned = independentFrom(SIGNING_SECRET, BLINDING);
    expect(seatOnThisDevice(seatWith(owned), device, SimulatedCommitments).verdict).toBe('agrees');
    expect(seatOnThisDevice(seatWith(null), device, SimulatedCommitments).verdict).toBe('no-stored-leaf');
    expect(seatOnThisDevice(undefined, device, SimulatedCommitments).verdict).toBe('no-seat');
    expect(seatOnThisDevice(seatWith(owned), null, SimulatedCommitments).verdict).toBe('no-device-key');
    expect(seatOnThisDevice(seatWith(owned), device, SimulatedCommitments).signerId).toBe('sgn_abcdefghij');
  });

  // The public half is the scheme's, not the curve's.

  it('does NOT compute the leaf the old writers wrote', () => {
    /* A seat written over `ed25519.getPublicKey(sk)` is not one `requireSigner()` can prove, so it must read as a mismatch on its own device. */
    const theOldWay = independentLeaf(publicKeyOf(SIGNING_SECRET), BLINDING);
    const theNewWay = independentFrom(SIGNING_SECRET, BLINDING);
    expect(theOldWay).not.toBe(theNewWay);

    const reading = ownLeafReading(seatWith(theOldWay), device, SimulatedCommitments);
    expect(reading.verdict).toBe('disagrees');
    expect(reading.derived).toBe(theNewWay);
  });

  it('derives the public half from the SECRET, so a stranger holding the ed25519 key is out', () => {
    /* The roster's public key is readable by anyone on the account; the leaf is built over material that never leaves the device. */
    expect(SimulatedCommitments.signerPublicKey(SIGNING_SECRET)).toBe(independentPk(SIGNING_SECRET));
    expect(SimulatedCommitments.signerPublicKey(SIGNING_SECRET)).not.toBe(publicKeyOf(SIGNING_SECRET));
    expect(SimulatedCommitments.signerPublicKey(SIGNING_SECRET)).not.toBe(
      SimulatedCommitments.signerPublicKey(STRANGER_SECRET)
    );
  });

  // The scope travels with the seat.

  it('a leaf stored under a NON-DEFAULT scope is not reported as a mismatch', () => {
    /* A seat stored under a per-vault scope is reproduced from the device's own material, not reported as a mismatch. */
    const PER_VAULT = 'a1'.repeat(32);
    expect(PER_VAULT).not.toBe(ALL_VAULTS);

    const stored = independentFrom(SIGNING_SECRET, BLINDING, PER_VAULT);
    /* A different leaf, or this would pass for a derivation that dropped the scope. */
    expect(stored).not.toBe(independentFrom(SIGNING_SECRET, BLINDING));

    const scoped = { signingSecret: SIGNING_SECRET, blinding: BLINDING, scope: PER_VAULT };
    const reading = ownLeafReading(seatWith(stored), scoped, SimulatedCommitments);
    expect(reading.verdict).toBe('agrees');
    expect(reading.derived).toBe(stored);
    expect(() => requireOwnLeaf(reading)).not.toThrow();
  });

  it('a device carrying the WRONG scope is a mismatch, and says so', () => {
    /* The mirror, and the reason the fallback may not be "whatever agrees". */
    const PER_VAULT = 'a1'.repeat(32);
    const stored = independentFrom(SIGNING_SECRET, BLINDING, PER_VAULT);

    const reading = ownLeafReading(seatWith(stored), device, SimulatedCommitments);
    expect(reading.verdict).toBe('disagrees');
    expect(() => requireOwnLeaf(reading)).toThrow(/COMPUTES A DIFFERENT LEAF/);
  });

  it('an absent scope means allVaults(), which is what every seat before the scope existed was made under', () => {
    /* A bundle sealed before the scope existed has none, and is read under the scheme's default rather than reported as a mismatch. */
    const stored = independentFrom(SIGNING_SECRET, BLINDING, ALL_VAULTS);
    expect(ownLeafReading(seatWith(stored), device, SimulatedCommitments).verdict).toBe('agrees');
    expect(
      ownLeafReading(seatWith(stored), { ...device, scope: SimulatedCommitments.allVaults() }, SimulatedCommitments)
        .verdict
    ).toBe('agrees');
  });

  // The scheme itself.

  it('derives what SimulatedCommitments derives, by a route that does not call it', () => {
    /* The scheme against a reimplementation of its documented construction: a derivation that moves turns this red.
     * The contract's `signerLeaf` needs the live circuit (`contracts/test/commitments.test.ts`) and is not pinned here. */
    const pk = SimulatedCommitments.signerPublicKey(SIGNING_SECRET);
    expect(SimulatedCommitments.signerLeaf(pk, BLINDING)).toBe(independentLeaf(pk, BLINDING));
    /* With the third argument passed, as the writers do: defaulted and explicit must be the same value. */
    expect(SimulatedCommitments.signerLeaf(pk, BLINDING, SimulatedCommitments.allVaults())).toBe(
      independentLeaf(pk, BLINDING)
    );
  });
});
