import { gcm } from '@noble/ciphers/aes.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import { isHex64 } from './answer-reads.js';
import { isRecord, PERSON } from './ask-common.js';
import {
  type CopyHandedIn,
  type FoundingAsked,
  type KeyCheckHandedIn,
  type PayKeyCopyHandedIn,
  RequestError,
  type ServedHandedIn,
  SIGNER_ROLES,
  type TidyAsked,
  type WrappedKeyHandedIn
} from './ask-types.js';
import { type KeyringHandedIn, readKeyringHandedIn } from './unlock.js';

/** The most companies, and wrapped keys per company, a keyring ask may hand in. */
export const MOST_SERVED = 64;
/** The most creation changes a keyring ask may carry. */
export const MOST_TIDY = 16;

const SERVED_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const SERVED_HEX = (n: number) => new RegExp(`^[0-9a-f]{0,${n}}$`, 'u');
const HEX_64 = /^[0-9a-f]{64}$/u;
const WRAP_PART = SERVED_HEX(4096);
const aWrapPart = (h: unknown): h is string => typeof h === 'string' && WRAP_PART.test(h);

/** The most changes of a company's key whose checks an ask may hand in. */
export const MOST_KEY_CHECKS = 64;

/** The checks of a company's newer keys as handed in, read whole, or null for anything else. */
const readKeyChecks = (value: unknown): readonly KeyCheckHandedIn[] | null => {
  if (!Array.isArray(value) || value.length > MOST_KEY_CHECKS) return null;
  const out: KeyCheckHandedIn[] = [];
  for (const item of value) {
    if (!isRecord(item) || Object.keys(item).some((k) => k !== 'epoch' && k !== 'check')) return null;
    const { epoch, check } = item;
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) return null;
    if (typeof check !== 'string' || !HEX_64.test(check)) return null;
    out.push(Object.freeze({ epoch, check }));
  }
  return Object.freeze(out);
};

/** Served viewing keys as handed in, read whole, or null for anything else. */
export function readServedHandedIn(value: unknown): readonly ServedHandedIn[] | null {
  if (!Array.isArray(value) || value.length > MOST_SERVED) return null;
  const out: ServedHandedIn[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const v = item;
    if (Object.keys(v).some((k) => !['accountId', 'inboxPublicKey', 'wrappedKeys', 'keyChecks'].includes(k)))
      return null;
    const { accountId, inboxPublicKey, wrappedKeys } = v;
    if (typeof accountId !== 'string' || !SERVED_ID.test(accountId)) return null;
    if (typeof inboxPublicKey !== 'string' || !HEX_64.test(inboxPublicKey)) return null;
    if (!Array.isArray(wrappedKeys) || wrappedKeys.length > MOST_SERVED) return null;
    const wraps: WrappedKeyHandedIn[] = [];
    for (const w of wrappedKeys) {
      if (!isRecord(w)) return null;
      const x = w;
      if (Object.keys(x).some((k) => !['signerId', 'iv', 'tag', 'body', 'ephemeral'].includes(k))) return null;
      const { signerId, iv, tag, body, ephemeral } = x;
      if (typeof signerId !== 'string' || !SERVED_ID.test(signerId)) return null;
      if (!aWrapPart(iv) || !aWrapPart(tag) || !aWrapPart(body) || !aWrapPart(ephemeral)) return null;
      wraps.push(Object.freeze({ signerId, iv, tag, body, ephemeral }));
    }
    const keyChecks = v['keyChecks'] === undefined ? undefined : readKeyChecks(v['keyChecks']);
    if (keyChecks === null) return null;
    out.push(
      Object.freeze({
        accountId,
        inboxPublicKey,
        wrappedKeys: Object.freeze(wraps),
        ...(keyChecks === undefined ? {} : { keyChecks })
      })
    );
  }
  return Object.freeze(out);
}

/** The most vaults whose sealed copies a keyring ask may hand in. */
export const MOST_COPIES = 64;
const CELL_BYTES = 32;
const SECRET_BYTES = 32;
/** The bytes of one 32-byte secret sealed to a seat: the format tag, the hybrid's cipher text, the secret and its tag. */
export const SEALED_SECRET_BYTES = 1 + ml_kem768_x25519.lengths.cipherText! + SECRET_BYTES + gcm.tagLength;
/** The 32-byte cells a vault keeps one seat's sealed copy of its secret in. */
export const COPY_CELLS = Math.ceil(SEALED_SECRET_BYTES / CELL_BYTES);
/* The seal's format tag, the first byte of the first cell. */
const SEAL_FORMAT_TAG = '01';

/** Sealed copies as handed in, read whole, or null for anything else: a copy of another length or format tag, or a
 * second copy of one vault, is refused before anything is opened. */
export function readCopiesHandedIn(value: unknown): readonly CopyHandedIn[] | null {
  if (!Array.isArray(value) || value.length > MOST_COPIES) return null;
  const out: CopyHandedIn[] = [];
  for (const item of value) {
    if (!isRecord(item) || Object.keys(item).some((k) => !['vault', 'reader', 'parts'].includes(k))) return null;
    const { vault, reader, parts } = item;
    if (!isHex64(vault) || !isHex64(reader) || out.some((c) => c.vault === vault)) return null;
    if (!Array.isArray(parts) || parts.length !== COPY_CELLS || !parts.every(isHex64)) return null;
    const cells: readonly string[] = Object.freeze([...parts]);
    if (!cells[0]!.startsWith(SEAL_FORMAT_TAG)) return null;
    out.push(Object.freeze({ vault, reader, parts: cells }));
  }
  return Object.freeze(out);
}

const SEALED_SECRET = new RegExp(`^${SEAL_FORMAT_TAG}[0-9a-f]{${2 * SEALED_SECRET_BYTES - 2}}$`, 'u');

/** Whether `value` is one secret sealed to a seat, as lower-case hex of its length and format tag. */
export const isSealedSecret = (value: unknown): value is string =>
  typeof value === 'string' && SEALED_SECRET.test(value);

/** Sealed copies of pay keys as handed in, read whole, or null for anything else: a copy not of a sealed key's length
 * and format, or the same copy twice, is refused before anything is opened. */
export function readPayKeyCopiesHandedIn(value: unknown): readonly PayKeyCopyHandedIn[] | null {
  if (!Array.isArray(value) || value.length > MOST_COPIES) return null;
  const out: PayKeyCopyHandedIn[] = [];
  for (const item of value) {
    if (!isRecord(item) || Object.keys(item).some((k) => k !== 'seat' && k !== 'sealed')) return null;
    const { seat, sealed } = item;
    if (!isHex64(seat) || !isSealedSecret(sealed) || out.some((c) => c.sealed === sealed)) return null;
    out.push(Object.freeze({ seat, sealed }));
  }
  return Object.freeze(out);
}

/** Creation changes as asked, read whole, or null for anything else. */
export function readTidyAsked(value: unknown): readonly TidyAsked[] | null {
  if (!Array.isArray(value) || value.length > MOST_TIDY) return null;
  const out: TidyAsked[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    const v = item;
    if (Object.keys(v).some((k) => k !== 'record' && k !== 'what')) return null;
    if (typeof v['record'] !== 'string' || !SERVED_ID.test(v['record'])) return null;
    if (v['what'] !== 'aside' && v['what'] !== 'forget') return null;
    out.push(Object.freeze({ record: v['record'], what: v['what'] }));
  }
  return Object.freeze(out);
}

/** The longest name a founding may carry, for the company or its signer. */
export const MOST_FOUNDING_NAME = 200;

const aFoundingName = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= MOST_FOUNDING_NAME;
const aSignerRole = (r: unknown): r is FoundingAsked['signer']['role'] =>
  (SIGNER_ROLES as readonly unknown[]).includes(r);

/** A founding as asked, read whole, or null for anything else. */
export function readFoundingAsked(value: unknown): FoundingAsked | null {
  if (!isRecord(value)) return null;
  const v = value;
  if (Object.keys(v).some((k) => k !== 'name' && k !== 'signer')) return null;
  const signer = v['signer'];
  if (!isRecord(signer)) return null;
  const w = signer;
  if (Object.keys(w).some((k) => k !== 'name' && k !== 'role')) return null;
  if (!aFoundingName(v['name']) || !aFoundingName(w['name'])) return null;
  const role = w['role'];
  if (!aSignerRole(role)) return null;
  return Object.freeze({
    name: v['name'] as string,
    signer: Object.freeze({ name: w['name'] as string, role })
  });
}

/** The person and their saved keys on an `act` ask, both or neither; either in a shape this wallet cannot read is
 * refused rather than dropped, so an action that needs them never runs on none. */
export function savedKeysIn(
  body: Record<string, unknown>,
  asks: string,
  nothing: string
): { person?: string; keyring?: KeyringHandedIn } {
  const hasPerson = 'person' in body;
  const hasKeys = 'keyring' in body;
  if (!hasPerson && !hasKeys) return {};
  if (!hasPerson || !hasKeys) {
    throw new RequestError(
      'not-an-act',
      `${asks}, and it carries ${hasPerson ? 'a person without their saved keys' : 'saved keys without the person they are for'}. ` +
        `The two go together or not at all, so it is refused. ${nothing}`
    );
  }
  const person = body['person'];
  if (typeof person !== 'string' || !PERSON.test(person)) {
    throw new RequestError(
      'not-a-person',
      `${asks}, and it does not name you in a way this wallet can use. ${nothing}`
    );
  }
  const keyring = readKeyringHandedIn(body['keyring']);
  if (keyring === null) {
    throw new RequestError(
      'not-an-act',
      `${asks}, and what it carries as your saved keys is not sealed saved keys this wallet reads. ${nothing}`
    );
  }
  return { person, keyring };
}
