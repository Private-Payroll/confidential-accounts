import { describe, expect, it } from 'vitest';

import type { Hex, Sealed } from './crypto.js';
import {
  bigintJsonReplacer,
  BLINDING_BYTES,
  canonical,
  commit,
  fromHex,
  newBlinding,
  newProposalSalt,
  newSigningKeypair,
  newSymmetricKey,
  newWrappingKeypair,
  parseCanonical,
  proofKeypairFor,
  PROPOSAL_SALT_BYTES,
  reviveBigints,
  seal,
  sign,
  signingPublicKeyOf,
  toHex,
  unseal,
  unwrapKey,
  utf8,
  verify,
  wrapKey
} from './crypto.js';

/**
 * Known-answer vectors for `src/core/crypto.ts`: every expected value comes from RFC 7748, RFC 8032 or OpenSSL, never from a round trip,
 * which passes for any self-consistent change to a pair that opens what it sealed.
 */

/* ── THE VECTORS, ALL OF THEM, IN ONE PLACE ──────────────────────────────── */

/** RFC 7748 §6.1. Alice's and Bob's X25519 secrets, verbatim from the RFC. */
const ALICE_SECRET: Hex = '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a';
const BOB_SECRET: Hex = '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb';
/** RFC 7748 §6.1's published public keys; OpenSSL derived the same two. */
const ALICE_PUBLIC: Hex = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
const BOB_PUBLIC: Hex = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
/** RFC 7748 §6.1's published shared secret K; OpenSSL's `diffieHellman` agreed. */
const RFC7748_K: Hex = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';
/** `sha256(K)` — what `wrapKey:253` calls the KEK. OpenSSL's SHA-256 of the line above. */
const KEK_OVER_K: Hex = 'dead45a1d43d6902aa9240b43c0d75a0b5fc750660590d6d45461cbfc4010684';

/** RFC 8032 §7.1 TEST 2: the 32-byte seed, its public key, message `r`, its signature. */
const ED_SEED: Hex = '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';
const ED_PUBLIC: Hex = '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c';
const ED_MESSAGE = 'r';
const ED_SIGNATURE: Hex =
  '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da' +
  '085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00';

/** An approval-shaped message and its Ed25519 signature, made by OpenSSL from the fixed seed below; a vector longer than one byte for `verify`. */
const APPROVAL_SEED: Hex = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
const APPROVAL_PUBLIC: Hex = '79b5562e8fe654f94078b112e8a98ba7901f853ae695bed7e0e3910bad049664';
const APPROVAL_MESSAGE = 'approve:proposal-7f3a:acct-9';
const APPROVAL_SIGNATURE: Hex =
  '8051eb8dca27d99bd62b66aaa4c7fbc8dc73916fe42664d41ed5032b7b811ec7' +
  '5e997a16ddc06b042efd3be049a347a59ad081182df6fc6847aa4ce7b3d7ef01';
/** A different signer's public key for the wrong-signer case: OpenSSL's Ed25519 public key of the seed `'20'.repeat(32)`. */
const OTHER_PUBLIC: Hex = '4ed32f63bf35f0eeefcb25f28a2e1fbdc873ae2835671b0c9460f5f12e4556a8';

describe('crypto.ts: fixed vectors, because a round trip agrees with itself', () => {
  // `commit`: the hash the chain publishes instead of the data.

  it('commit is sha256(nonce + ":" + plaintext), and REVERSING the two reddens this', () => {
    /* `commit` hashes nonce then plaintext: OpenSSL's sha256('a1b2c3d4:the payload'), with the reversed order beside it.
     * Swapping the operands keeps every round trip agreeing; this does not. */
    expect(commit('the payload', 'a1b2c3d4')).toBe('efdc6da247724b62da9af081743ff7bd4644f5b753308f66b7dca4abef7a0869');
    expect(commit('the payload', 'a1b2c3d4')).not.toBe(
      'eb406521193bc07b562c73be7582e396dd17079ae10aa9deb5d935752efcfa28'
    );
    expect(commit('a1b2c3d4', 'the payload')).toBe('eb406521193bc07b562c73be7582e396dd17079ae10aa9deb5d935752efcfa28');
  });

  it('MEASURED AND FILED: the nonce/plaintext separator is ambiguous off the hex path', () => {
    /* Pinned as it is, not as it should be: `nonce + ':' + plaintext` is unambiguous only while the nonce is hex, which `Hex`
     * does not enforce. Every caller passes `''` or a hex salt today. */
    expect(commit('b', 'a:c')).toBe(commit('c:b', 'a'));
  });

  // `wrapKey` / `unwrapKey`: the ECDH that carries a viewing key.

  it("unwrapKey opens a blob OpenSSL sealed — so DROPPING wrapKey's sha256 reddens this", () => {
    /* Both halves take sha256 of the raw X25519 output as the AES key: the body was made outside this repository under sha256(K).
     * Sources: RFC 7748 §6.1 for the keypairs and K, OpenSSL for the KEK and the AES-256-GCM body. */
    const wrapped: { ephemeral: Hex } & Sealed = {
      ephemeral: ALICE_PUBLIC,
      iv: '000102030405060708090a0b',
      tag: '',
      body: '7386a060b400eafa95b67a80e6f4a1f573309699fab87b58491feaa7e83687'
    };
    expect(unwrapKey(wrapped, BOB_SECRET)).toBe('the viewing key');
  });

  it('the KEK is sha256(K) and NOT K — the two halves are named separately', () => {
    /* The same OpenSSL blob opened by `unseal` under the KEK (the AES half alone) and by `unwrapKey` (ECDH plus the hash):
     * if the sha256 were dropped the first passes and the second fails, which says which half moved. */
    const body = '7386a060b400eafa95b67a80e6f4a1f573309699fab87b58491feaa7e83687';
    const iv = '000102030405060708090a0b';

    expect(unseal({ iv, tag: '', body }, KEK_OVER_K)).toBe('the viewing key');
    /* And NOT under the raw shared secret — which is the whole of the
     * `sha256` this test exists to keep. */
    expect(() => unseal({ iv, tag: '', body }, RFC7748_K)).toThrow();
    expect(unwrapKey({ ephemeral: ALICE_PUBLIC, iv, tag: '', body }, BOB_SECRET)).toBe('the viewing key');
  });

  it("wrapKey's EPHEMERAL IS FRESH PER CALL — freezing it is worse than freezing an IV", () => {
    /* `wrapKey` draws a fresh X25519 secret per wrap; a constant would share one KEK per recipient with the secret in the source.
     * Sixteen draws, as the IV test. */
    const ephemerals = new Set<string>();
    const bodies = new Set<string>();
    for (let i = 0; i < 16; i++) {
      const w = wrapKey('the same viewing key, every time', BOB_PUBLIC);
      expect(w.ephemeral).toMatch(/^[0-9a-f]{64}$/);
      ephemerals.add(w.ephemeral);
      bodies.add(w.body);
      expect(unwrapKey(w, BOB_SECRET)).toBe('the same viewing key, every time');
    }
    expect(ephemerals.size).toBe(16);
    expect(bodies.size).toBe(16);
  });

  it('the wrong recipient secret does not open a wrapped key — it throws, it does not return', () => {
    /* A failure to open must be loud. GCM's tag check is what makes it so, and
     * a silent empty string here would be a viewing key that looks delivered. */
    const wrapped = wrapKey('the viewing key', BOB_PUBLIC);
    expect(() => unwrapKey(wrapped, ALICE_SECRET)).toThrow();
  });

  // `seal` / `unseal`: AES-256-GCM.

  it('unseal opens an OpenSSL ciphertext, tag inside body, exactly as seal lays it out', () => {
    /* OpenSSL's AES-256-GCM under the fixed key and IV, ciphertext and tag concatenated; the plaintext is a canonical amount,
     * so the sealing layer is pinned byte-transparent to the `{"$n":…}` tag. */
    const sealed: Sealed = {
      iv: '0b0a090807060504030201f0',
      tag: '',
      body: '7f493ad055c5cf7c5f03ebaaf9c0521c3d6c18c9fa82f4f7b8e970830e8fed7c6c65d6abb76970a3dc7a'
    };
    const key: Hex = '4041424344454647404142434445464740414243444546474041424344454647';
    expect(unseal(sealed, key)).toBe('{"amount":{"$n":"500000"}}');
    expect(parseCanonical<{ amount: bigint }>(unseal(sealed, key)).amount).toBe(500000n);
  });

  it('a tampered body does not decrypt, and neither does a tampered IV', () => {
    const key: Hex = '4041424344454647404142434445464740414243444546474041424344454647';
    const good: Sealed = {
      iv: '0b0a090807060504030201f0',
      tag: '',
      body: '7f493ad055c5cf7c5f03ebaaf9c0521c3d6c18c9fa82f4f7b8e970830e8fed7c6c65d6abb76970a3dc7a'
    };
    expect(() => unseal({ ...good, body: good.body.replace(/^7f/, '7e') }, key)).toThrow();
    expect(() => unseal({ ...good, iv: '0b0a090807060504030201f1' }, key)).toThrow();
  });

  it("seal's IV IS FRESH PER CALL AND TWELVE BYTES — freezing it reddens this", () => {
    /* `seal` draws a fresh 12-byte IV: a repeated (key, IV) under AES-GCM leaks the XOR of the plaintexts and the authentication key.
     * A property, asserted over sixteen draws. */
    const key = newSymmetricKey();
    const ivs = new Set<string>();
    const bodies = new Set<string>();
    for (let i = 0; i < 16; i++) {
      const s = seal('the same plaintext, every time', key);
      expect(s.iv).toMatch(/^[0-9a-f]{24}$/);
      expect(s.tag).toBe('');
      ivs.add(s.iv);
      bodies.add(s.body);
    }
    expect(ivs.size).toBe(16);
    expect(bodies.size).toBe(16);
  });

  // `sign` / `verify`: the approval-signature gate.

  it('sign reproduces RFC 8032 §7.1 TEST 2 exactly, and signingPublicKeyOf its public key', () => {
    /* RFC 8032 §7.1 TEST 2 verbatim (seed, public key, the one-byte message `r`, signature), reproduced by OpenSSL. */
    expect(signingPublicKeyOf(ED_SEED)).toBe(ED_PUBLIC);
    expect(sign(ED_MESSAGE, ED_SEED)).toBe(ED_SIGNATURE);
    expect(verify(ED_MESSAGE, ED_SIGNATURE, ED_PUBLIC)).toBe(true);
  });

  it('verify refuses the wrong signer, a tampered message and a mangled signature', () => {
    /* SOURCE: the approval vector — OpenSSL, from the fixed seed above. */
    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE, APPROVAL_PUBLIC)).toBe(true);
    expect(sign(APPROVAL_MESSAGE, APPROVAL_SEED)).toBe(APPROVAL_SIGNATURE);
    expect(signingPublicKeyOf(APPROVAL_SEED)).toBe(APPROVAL_PUBLIC);

    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE, OTHER_PUBLIC)).toBe(false);
    expect(verify(APPROVAL_MESSAGE + '!', APPROVAL_SIGNATURE, APPROVAL_PUBLIC)).toBe(false);
    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE.replace(/^80/, '81'), APPROVAL_PUBLIC)).toBe(false);
  });

  it('verify SWALLOWS a malformed input and answers false — pinned because it is a catch', () => {
    /* `verify` catches everything and answers `false`: right for a gate, and the shape that hides a caller passing the wrong argument. */
    expect(verify(APPROVAL_MESSAGE, 'not hex at all', APPROVAL_PUBLIC)).toBe(false);
    expect(verify(APPROVAL_MESSAGE, '', APPROVAL_PUBLIC)).toBe(false);
    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE, 'zz')).toBe(false);
    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE, '')).toBe(false);
    /* And a signature of the right shape over the wrong key length. */
    expect(verify(APPROVAL_MESSAGE, APPROVAL_SIGNATURE, APPROVAL_PUBLIC.slice(0, 62))).toBe(false);
  });

  it('proofKeypairFor is domain-separated, and the label is pinned to a fixed value', () => {
    /* `proofKeypairFor` derives from sha256('midnight-bundle-proof:' + key), the label the whole of its domain separation.
     * Source: OpenSSL's sha256 of that string and its Ed25519 public key. */
    const symmetric: Hex = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0';
    expect(proofKeypairFor(symmetric)).toEqual({
      secret: '4466b7da0fae765a4caee2865cfc932ced3cc0abfab338486b6a208275fc8e0c',
      publicKey: 'baa2e4998102154b377ad273d510d70128b059d4492234923272c5b8fbc76172'
    });
    /* A different bundle key gives a different pair, and the public half is
     * the ed25519 public key of the secret half rather than a second draw. */
    expect(proofKeypairFor('00'.repeat(32)).secret).not.toBe(proofKeypairFor(symmetric).secret);
    expect(signingPublicKeyOf(proofKeypairFor(symmetric).secret)).toBe(proofKeypairFor(symmetric).publicKey);
  });

  // `canonical`: the serialisation every signature and commitment is over.

  it('canonical SORTS KEYS — deleting the sort reddens this', () => {
    /* `canonical` sorts keys: two objects with the same fields in another order serialise identically, since one digest is checked
     * against the other. The literal is the rule, not a measurement. */
    expect(canonical({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonical({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
    expect(canonical({ z: { y: 1, x: 2 }, a: 3 })).toBe('{"a":3,"z":{"x":2,"y":1}}');
  });

  it('canonical DROPS an absent key and writes null inside an array', () => {
    /* An unset optional field must not serialise to the bare text `undefined`, or a sealed record fails to open naming encryption.
     * The rule is "as `JSON.stringify` does", so that is asserted alongside. */
    expect(canonical({ a: 1, blockedReason: undefined })).toBe('{"a":1}');
    expect(canonical({ a: 1, blockedReason: undefined })).toBe(JSON.stringify({ a: 1, blockedReason: undefined }));
    expect(canonical([1, undefined, 2])).toBe('[1,null,2]');
    expect(canonical([1, undefined, 2])).toBe(JSON.stringify([1, undefined, 2]));
    expect(canonical(undefined)).toBe('null');
    expect(canonical(null)).toBe('null');
    expect(canonical({ a: 1 })).not.toContain('undefined');
    expect(canonical([undefined])).not.toContain('undefined');
  });

  it('a bigint is TAGGED, so 500000n and "500000" do not produce the same digest', () => {
    /* A bigint is tagged, or a commitment over a payload would agree with one over a subtly different payload. */
    expect(canonical(500000n)).toBe('{"$n":"500000"}');
    expect(canonical({ amount: 500000n })).toBe('{"amount":{"$n":"500000"}}');
    expect(canonical({ amount: '500000' })).toBe('{"amount":"500000"}');
    expect(canonical({ amount: 500000n })).not.toBe(canonical({ amount: '500000' }));
    expect(commit(canonical({ amount: 500000n }), '')).not.toBe(commit(canonical({ amount: '500000' }), ''));
    expect(canonical(-1n)).toBe('{"$n":"-1"}');
    expect(canonical(0n)).toBe('{"$n":"0"}');
  });

  it('parseCanonical revives a tagged amount from a string it never wrote', () => {
    /* The input is a literal, not `canonical`'s output: a reviver checked against its own encoder proves only that the two agree. */
    expect(parseCanonical('{"amount":{"$n":"500000"}}')).toEqual({ amount: 500000n });
    expect(parseCanonical('[{"$n":"1"},{"$n":"-2"}]')).toEqual([1n, -2n]);
    expect(parseCanonical('{"a":{"b":{"$n":"7"}}}')).toEqual({ a: { b: 7n } });
  });

  it('the reviver is narrow: a second key, or a non-integer, is left alone', () => {
    /* `reviveBigints` requires exactly one key and `/^-?\d+$/`; wider, and a digit-string field becomes an amount. */
    expect(parseCanonical('{"$n":"5","x":1}')).toEqual({ $n: '5', x: 1 });
    expect(parseCanonical('{"$n":"5x"}')).toEqual({ $n: '5x' });
    expect(parseCanonical('{"$n":5}')).toEqual({ $n: 5 });
    expect(parseCanonical('{"$n":"1.5"}')).toEqual({ $n: '1.5' });
    expect(reviveBigints('500000')).toBe('500000');
  });

  it('bigintJsonReplacer emits the SAME tag canonical does, from the same constant', () => {
    /* The client revives the tag `canonical` emits, from the same constant: one place decides what the tag looks like. */
    expect(JSON.stringify({ amount: 500000n }, bigintJsonReplacer)).toBe('{"amount":{"$n":"500000"}}');
    expect(JSON.stringify({ amount: 500000n }, bigintJsonReplacer)).toBe(canonical({ amount: 500000n }));
    expect(parseCanonical(JSON.stringify({ amount: 7n }, bigintJsonReplacer))).toEqual({ amount: 7n });
  });

  // `toHex` / `fromHex` / `utf8`.

  it('utf8 is UTF-8 and not Latin-1, and toHex is lowercase', () => {
    /* OpenSSL's hex of the UTF-8 bytes: a byte-per-character encoder is green on ASCII and wrong the first time a payee is called Müller. */
    expect(toHex(utf8('a £ and an é'))).toBe('6120c2a320616e6420616e20c3a9');
    expect(toHex(utf8('abc'))).toBe('616263');
    expect(toHex(fromHex('DEADBEEF'))).toBe('deadbeef');
    expect(Array.from(fromHex('00ff'))).toEqual([0, 255]);
    expect(fromHex('')).toHaveLength(0);

    /* And the decode half, through the seal, its only door: a byte-per-character decoder returns `MÃ¼ller` for `Müller`. */
    const k = newSymmetricKey();
    expect(unseal(seal('a £ and an é', k), k)).toBe('a £ and an é');
  });

  // The generators: the width nothing on the payout path checks.

  it('THE PAYOUT SEED IS THIRTY-TWO BYTES, ASSERTED HERE BECAUSE NOTHING ELSE ASSERTS IT', () => {
    /* `newBlinding()` is the account's payout seed, which HKDF expands to 32 bytes at any width, so nothing downstream would notice
     * a narrow seed: this test is the whole of the width check. */
    expect(BLINDING_BYTES).toBe(32);
    for (let i = 0; i < 8; i++) {
      const seed = newBlinding();
      expect(seed).toMatch(/^[0-9a-f]{64}$/);
      expect(fromHex(seed)).toHaveLength(32);
    }
    const draws = new Set(Array.from({ length: 32 }, () => newBlinding()));
    expect(draws.size).toBe(32);
    expect(newBlinding()).not.toBe('00'.repeat(32));
    /* A zero-padded narrowing is 32 bytes wide: this shape check catches padding at either end, and nothing subtler. */
    for (let i = 0; i < 8; i++) {
      const seed = newBlinding();
      expect(seed.slice(32)).not.toBe('0'.repeat(32));
      expect(seed.slice(0, 32)).not.toBe('0'.repeat(32));
    }
  });

  it('the proposal salt is thirty-two bytes and its own constant says so', () => {
    /* A sixteen-byte salt against two `Bytes<32>` arguments: `newProposalSalt` refuses it, and this pins the constant it reads. */
    expect(PROPOSAL_SALT_BYTES).toBe(32);
    for (let i = 0; i < 8; i++) {
      expect(newProposalSalt()).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(new Set(Array.from({ length: 16 }, () => newProposalSalt())).size).toBe(16);
  });

  it('the symmetric key is thirty-two bytes, and AES would refuse it if it were not', () => {
    /* AES-GCM refuses a bad key width on its own; asserted anyway in one line so the reason is not in another file. */
    const key = newSymmetricKey();
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(unseal(seal('x', key), key)).toBe('x');
    expect(() => seal('x', '00'.repeat(31))).toThrow();
  });

  it('the two keypair generators produce distinct, well-formed, matched pairs', () => {
    const s = newSigningKeypair();
    expect(s.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(s.publicKey).toMatch(/^[0-9a-f]{64}$/);
    expect(signingPublicKeyOf(s.secret)).toBe(s.publicKey);
    expect(verify('m', sign('m', s.secret), s.publicKey)).toBe(true);

    const w = newWrappingKeypair();
    expect(w.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(w.publicKey).toMatch(/^[0-9a-f]{64}$/);
    /* An x25519 keypair is not an ed25519 one, and the two must never be
     * swapped: that confusion has happened one type over. */
    expect(w.publicKey).not.toBe(signingPublicKeyOf(w.secret));
    /* The wrapping pair is a matched pair: a public half from a different secret satisfies `not.toBe`, so it is checked here. */
    expect(unwrapKey(wrapKey('x', w.publicKey), w.secret)).toBe('x');
    expect(newSigningKeypair().secret).not.toBe(newSigningKeypair().secret);
    expect(newWrappingKeypair().secret).not.toBe(newWrappingKeypair().secret);
  });
});
