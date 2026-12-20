import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { describe, expect, it } from 'vitest';

import accountInfo from '../../contracts/managed/compiler/contract-info.json';
import vaultInfo from '../../contracts/managed-vault/compiler/contract-info.json';
import { fromHex, toHex, utf8 } from '../core/crypto.js';
import {
  bytesOfCells,
  cellsOf,
  cellsOfCarried,
  ChainCellsRefused,
  copyCarried,
  SEAL_FORMAT,
  SEALED_KEY_BYTES,
  sealedLengthOf,
  sealedPayKeyFrom,
  SEALING_KEY_BYTES,
  sealingKeyFrom,
  sealingKeyPairOf,
  sealSecretCopy,
  sealTo,
  SECRET_COPY_CELLS
} from './on-chain-seal.js';
import { openSealed, openSecretCopy, SealUnopened } from './on-chain-seal-opened.js';

const VAULT = 'ab'.repeat(32);
const SECRET = '5e'.repeat(32);
const SEAT_A = '0a'.repeat(32);
const SEAT_B = '0b'.repeat(32);
const A = sealingKeyPairOf(new Uint8Array(32).fill(1));
const B = sealingKeyPairOf(new Uint8Array(32).fill(2));
const copyFor = (reader: string, key: Uint8Array): Uint8Array[] =>
  sealSecretCopy({ vault: VAULT, secret: SECRET, reader, sealingKey: key });

describe('the on-chain seal', () => {
  it("is X25519 with ML-KEM-768, opened with noble's own decapsulation and AES-GCM", () => {
    const context = utf8('a place');
    const sealed = sealTo({ publicKey: A.publicKey, plaintext: utf8('a secret'), context });
    const shared = ml_kem768_x25519.decapsulate(sealed.subarray(1, 1121), A.secretKey);
    const key = hkdf(sha256, shared, utf8('confidential-accounts/on-chain-seal/key/v1'), context, 32);
    /* RED WHEN: the seal is not the hybrid KEM's ciphertext followed by AES-GCM under a key from its shared secret. */
    expect(gcm(key, new Uint8Array(12), context).decrypt(sealed.subarray(1121))).toEqual(utf8('a secret'));
    expect(A.publicKey.length).toBe(1216);
  });

  it('starts with its format tag and opens back to what was sealed, to that key and place only', () => {
    const sealed = sealTo({ publicKey: A.publicKey, plaintext: utf8('a secret'), context: utf8('here') });
    /* RED WHEN: the format tag is missing, so a device cannot tell this form from a later one before opening it. */
    expect(sealed[0]).toBe(SEAL_FORMAT);
    expect(sealed.length).toBe(sealedLengthOf(8));
    const open = (secretKey: Uint8Array, context: string): Uint8Array =>
      openSealed({ sealed, secretKey, context: utf8(context), plaintextBytes: 8 });
    expect(open(A.secretKey, 'here')).toEqual(utf8('a secret'));
    /* RED WHEN: another key, or the same key for another place, opens it. */
    expect(() => open(B.secretKey, 'here')).toThrow(SealUnopened);
    expect(() => open(A.secretKey, 'there')).toThrow(SealUnopened);
    const refused = ((): unknown => {
      try {
        return open(B.secretKey, 'here');
      } catch (e) {
        return e;
      }
    })();
    /* RED WHEN: the refusal drops what the key exchange or the cipher threw. */
    expect(refused instanceof SealUnopened && refused.cause instanceof Error).toBe(true);
  });

  it('never seals two values under one key and nonce, and seals one value at one place the same way every time', () => {
    const context = utf8('a place');
    const [a, b] = [utf8('the first secret'), utf8('the other secret')];
    const sealA = sealTo({ publicKey: A.publicKey, plaintext: a, context });
    const sealB = sealTo({ publicKey: A.publicKey, plaintext: b, context });
    const end = 1 + ml_kem768_x25519.lengths.cipherText!;
    const xor = (x: Uint8Array, y: Uint8Array) => toHex(x.map((v, i) => v ^ y[i]!));
    /* RED WHEN: two values sealed to one key at one place share an encapsulation, so the fixed nonce repeats under one key. */
    expect(toHex(sealA.subarray(1, end))).not.toBe(toHex(sealB.subarray(1, end)));
    expect(xor(sealA.subarray(end, end + a.length), sealB.subarray(end, end + b.length))).not.toBe(xor(a, b));
    /* RED WHEN: the same value at the same place seals differently, so a start run again cannot rebuild its copies. */
    expect(toHex(sealTo({ publicKey: A.publicKey, plaintext: a, context }))).toBe(toHex(sealA));
  });

  it('checks the length and the format tag before it opens anything', () => {
    const sealed = sealTo({ publicKey: A.publicKey, plaintext: utf8('a secret'), context: utf8('here') });
    const retagged = Uint8Array.from(sealed);
    retagged[0] = SEAL_FORMAT + 1;
    const open = (s: Uint8Array): Uint8Array =>
      openSealed({ sealed: s, secretKey: A.secretKey, context: utf8('here'), plaintextBytes: 8 });
    /* RED WHEN: a value in another form is opened as this one. */
    expect(() => open(retagged)).toThrow(/a form this device does not know/);
    /* RED WHEN: a value of the wrong length is opened. */
    expect(() => open(sealed.subarray(0, sealed.length - 1))).toThrow(/not the 1145 its form takes/);
  });
});

describe("a seat's sealed copy of a vault's secret", () => {
  it('is 37 cells of 32 bytes, zero past the seal, and opens back to the secret with that seat key', () => {
    const parts = copyFor(SEAT_A, A.publicKey);
    expect(parts.map((p) => p.length)).toEqual(Array.from({ length: SECRET_COPY_CELLS }, () => 32));
    const whole = Uint8Array.from(parts.flatMap((p) => [...p]));
    /* RED WHEN: the copy does not fit the vault's 37 cells, or leaves anything but zeros past the seal. */
    expect([...whole.subarray(sealedLengthOf(32))].every((b) => b === 0)).toBe(true);
    /* RED WHEN: the copy does not round-trip, so the seat's own key opens nothing. */
    expect(openSecretCopy({ vault: VAULT, parts, reader: SEAT_A, sealingSecret: A.secretKey })).toBe(SECRET);
  });

  it("takes as many cells as the vault's own write of a copy takes", () => {
    const write = vaultInfo.circuits.find((c) => c.name === 'writeSecretCopy');
    const parts = write?.arguments.find((a) => a.name === 'parts')?.type;
    /* RED WHEN: the cells a copy is cut into are not the length the compiled vault takes for one. */
    expect(parts !== undefined && 'length' in parts ? parts.length : null).toBe(SECRET_COPY_CELLS);
  });

  it('is the same cells every time for one secret, seat and vault, and different for another seat', () => {
    /* RED WHEN: sealing is random, so a start run again could not rebuild the tree its signers approved. */
    expect(copyFor(SEAT_A, A.publicKey).map(toHex)).toEqual(copyFor(SEAT_A, A.publicKey).map(toHex));
    expect(copyFor(SEAT_B, B.publicKey).map(toHex)).not.toEqual(copyFor(SEAT_A, A.publicKey).map(toHex));
  });

  it('opens only with its own seat key, for its own seat and vault, and not once tampered with', () => {
    const parts = copyFor(SEAT_A, A.publicKey);
    const open = (o: { vault?: string; reader?: string; key?: Uint8Array; parts?: Uint8Array[] }): string =>
      openSecretCopy({
        vault: o.vault ?? VAULT,
        parts: o.parts ?? parts,
        reader: o.reader ?? SEAT_A,
        sealingSecret: o.key ?? A.secretKey
      });
    /* RED WHEN: another seat's key, another seat's name or another vault opens the copy. */
    expect(() => open({ key: B.secretKey })).toThrow(SealUnopened);
    expect(() => open({ reader: SEAT_B })).toThrow(SealUnopened);
    expect(() => open({ vault: 'cd'.repeat(32) })).toThrow(SealUnopened);
    const flipped = parts.map((p) => Uint8Array.from(p));
    flipped[20]![0]! ^= 1;
    expect(() => open({ parts: flipped })).toThrow(SealUnopened);
    const padded = parts.map((p) => Uint8Array.from(p));
    padded[36]![31] = 1;
    /* RED WHEN: bytes past the seal are ignored, so two different cell sets open to the same secret. */
    expect(() => open({ parts: padded })).toThrow(SealUnopened);
    expect(() => open({ parts: padded })).toThrow(/zero past the seal/);
    expect(() => open({ parts: parts.slice(1) })).toThrow(/37 cells of 32 bytes/);
  });
});

describe("a seat's published sealing key", () => {
  it('is read back from its hex whole, and anything but a key of the seal is refused', () => {
    /* RED WHEN: a key of another length, or text that is not lower-case hex, is handed to the circuit as a sealing key. */
    expect(sealingKeyFrom(toHex(A.publicKey))).toEqual(A.publicKey);
    expect(() => sealingKeyFrom(toHex(A.publicKey.subarray(1)))).toThrow(/not a seat's sealing key/u);
    expect(() => sealingKeyFrom(toHex(A.publicKey).toUpperCase())).toThrow(/not a seat's sealing key/u);
  });
});

describe('a sealed key read from its hex', () => {
  const sealed = toHex(
    sealTo({ publicKey: A.publicKey, plaintext: new Uint8Array(32).fill(7), context: utf8('here') })
  );
  const otherFormat = `0${SEAL_FORMAT + 1}${sealed.slice(2)}`;
  const shorter = sealed.slice(0, -2);

  it('is handed to the circuit whole, and one of another length or format is refused', () => {
    expect(sealedPayKeyFrom(sealed)).toHaveLength(SEALED_KEY_BYTES);
    /* RED WHEN: a sealed pay key of another length or format tag is handed to the circuit. */
    expect(() => sealedPayKeyFrom(shorter)).toThrow(/not a pay key sealed to a seat/u);
    expect(() => sealedPayKeyFrom(otherFormat)).toThrow(/not a pay key sealed to a seat/u);
  });

  it('is carried as its cells, and a carried copy of another length or format gives none', () => {
    const carried = copyCarried(cellsOf(fromHex(sealed), SEALED_KEY_BYTES));
    expect(cellsOfCarried(carried)).toHaveLength(SECRET_COPY_CELLS);
    /* RED WHEN: a carried copy of another length or format tag is handed to an opener as cells. */
    expect(cellsOfCarried({ ...carried, seal: shorter })).toEqual([]);
    expect(cellsOfCarried({ ...carried, seal: otherFormat })).toEqual([]);
  });
});

describe('a value of a fixed length kept as 32-byte cells on the chain', () => {
  const cellsIn = (circuit: string, argument: string): number => {
    const type = accountInfo.circuits.find((c) => c.name === circuit)?.arguments.find((a) => a.name === argument)?.type;
    return Number(/"type-name":"Vector","length":(\d+)/u.exec(JSON.stringify(type ?? null))?.[1]);
  };

  it("takes as many cells as the account's own sealing key and wrap take", () => {
    /* RED WHEN the cells a sealing key or a wrap is cut into are not the length the compiled account takes. */
    expect(cellsOf(A.publicKey, SEALING_KEY_BYTES)).toHaveLength(cellsIn('sealToSeat', 'sealingKey'));
    expect(cellsOf(A.publicKey, SEALING_KEY_BYTES)).toHaveLength(cellsIn('seatInvited', 'sealingKey'));
    expect(cellsOf(new Uint8Array(SEALED_KEY_BYTES), SEALED_KEY_BYTES)).toHaveLength(cellsIn('sealToSeat', 'wrap'));
  });

  it('reads back to the same bytes for both lengths, trailing zero bytes included', () => {
    /* RED WHEN a value ending in zero bytes is shortened, padded or changed on its way through the cells. */
    for (const length of [SEALING_KEY_BYTES, SEALED_KEY_BYTES]) {
      const value = Uint8Array.from({ length }, (_, i) => (i < length - 3 ? (i * 7 + 1) & 0xff : 0));
      const cells = cellsOf(value, length);
      expect(cells.every((c) => c.length === 32)).toBe(true);
      expect(bytesOfCells(cells, length)).toEqual(value);
      /* RED WHEN: the value read back is a view over the padded cells, so the padding stays reachable through it. */
      expect(bytesOfCells(cells, length).buffer.byteLength).toBe(length);
    }
  });

  it('refuses, by name, cells of another count or size and a value of another length', () => {
    /* RED WHEN a reader takes a cell vector of the wrong length, or a writer cuts a value of the wrong length. */
    const cells = cellsOf(A.publicKey, SEALING_KEY_BYTES);
    expect(() => bytesOfCells(cells.slice(1), SEALING_KEY_BYTES)).toThrow(ChainCellsRefused);
    expect(() => bytesOfCells([...cells, new Uint8Array(32)], SEALING_KEY_BYTES)).toThrow(ChainCellsRefused);
    expect(() => bytesOfCells([...cells.slice(1), new Uint8Array(31)], SEALING_KEY_BYTES)).toThrow(ChainCellsRefused);
    expect(() => bytesOfCells(cells, SEALED_KEY_BYTES)).toThrow(ChainCellsRefused);
    expect(() => cellsOf(A.publicKey.subarray(1), SEALING_KEY_BYTES)).toThrow(ChainCellsRefused);
  });

  it('refuses cells with anything but zeros past the value, so one value has one cell form', () => {
    const cells = cellsOf(new Uint8Array(SEALED_KEY_BYTES).fill(9), SEALED_KEY_BYTES);
    cells[cells.length - 1]![31] = 1;
    /* RED WHEN: two different cell vectors read back to the same value. */
    expect(() => bytesOfCells(cells, SEALED_KEY_BYTES)).toThrow(ChainCellsRefused);
  });
});
