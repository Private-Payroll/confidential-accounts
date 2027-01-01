/** A long part of a pairing as a run of codes: cut into numbered pieces that each say which whole they are of, and gathered. */
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes } from '@noble/hashes/utils.js';
import { sameBytes } from 'midnight-identity/passkey/bytes';

/** How much of the whole one code carries. With what goes before it, it is the most that is read small, blurred and tilted. */
export const BYTES_IN_A_CODE = 300;
/** More than this many is too long to hold a device still for. */
export const MOST_CODES = 12;
/** How long each code stays. Fewer than three changes a second is safe for people whom flashing makes ill. */
export const EACH_SHOWN_MS = 400;

/* No text form begins with these, so a code of a run is told from a short part, which is one code of text. */
const MARK = Uint8Array.of(0xc0, 0xde);
/** The start of the whole's hash: it names the run, so that two never mix, and it is held against what was gathered. */
const HASH_BYTES = 16;
const HEAD_BYTES = MARK.length + 2 + HASH_BYTES;
const hashOf = (whole: Uint8Array): Uint8Array => sha256(whole).slice(0, HASH_BYTES);

/** How many codes this many bytes take. */
export const codesFor = (length: number): number => Math.max(1, Math.ceil(length / BYTES_IN_A_CODE));

/** The codes of a whole, in order. */
export function runOf(whole: Uint8Array): readonly Uint8Array[] {
  const of = codesFor(whole.length);
  if (of > 255) throw new TypeError('no run is that long');
  const hash = hashOf(whole);
  return Array.from({ length: of }, (_, i) =>
    concatBytes(MARK, Uint8Array.of(i, of), hash, whole.slice(i * BYTES_IN_A_CODE, (i + 1) * BYTES_IN_A_CODE))
  );
}

/** Whether what a code holds is a piece of a run, whole or not. */
export const isOfARun = (code: Uint8Array): boolean => sameBytes(code.slice(0, MARK.length), MARK);

/** How far a run is gathered. */
export interface Gathered {
  readonly have: number;
  readonly of: number;
  /** All of it, once every code was read and the whole is what its codes said. */
  readonly whole: Uint8Array | null;
}

/** Gathers the codes of a run in any order. One that is damaged, was read before or is of another run changes nothing. */
export class RunGathered {
  readonly #runs = new Map<string, Map<number, Uint8Array>>();

  add(code: Uint8Array): Gathered | null {
    const [at, of] = [code[MARK.length], code[MARK.length + 1]];
    if (!isOfARun(code) || at === undefined || of === undefined || at >= of || code.length <= HEAD_BYTES) return null;
    const piece = code.slice(HEAD_BYTES);
    if (at < of - 1 ? piece.length !== BYTES_IN_A_CODE : piece.length > BYTES_IN_A_CODE) return null;
    const hash = code.slice(MARK.length + 2, HEAD_BYTES);
    const name = `${of} ${hash.join()}`;
    const pieces = this.#runs.get(name) ?? new Map<number, Uint8Array>();
    this.#runs.set(name, pieces.set(at, pieces.get(at) ?? piece));
    if (pieces.size < of) return { have: pieces.size, of, whole: null };
    const whole = concatBytes(...Array.from({ length: of }, (_, i) => pieces.get(i) ?? new Uint8Array()));
    if (sameBytes(hashOf(whole), hash)) return { have: of, of, whole };
    // A piece was misread, and nothing says which: the run is read again.
    this.#runs.delete(name);
    return { have: 0, of, whole: null };
  }
}
