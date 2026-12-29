/** A signed statement of what a person chose to tell a requester, made by the subwallet they are paid at, and its checks. */
/* Imported and not the global, which a browser has not: under a bundler the name resolves to the `buffer` package. */
import type { Signature, SignatureVerifyingKey, SigningKey } from '@midnightntwrk/ledger-v9';
import { addressFromKey, signatureVerifyingKey, signData, verifySignature } from '@midnightntwrk/ledger-v9';
import { UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer } from 'buffer';

import type { Identity } from '../keys/derivation.js';
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import type { AttributeName } from './definition.js';
import type { Disclosure, Sent } from './model.js';
import type { DisclosurePayload } from './payload.js';
import { preimage, readPreimage, RESPONSE_SCHEMA } from './payload.js';

/** The scheme a disclosure is signed under. The key is the subwallet's own unshielded one, the key its address is made from: only
 * that ties what was said to the address about to be paid. It is also a spending key, so nothing here signs bytes a caller gives. */
export const DISCLOSURE_SCHEMES = ['schnorr'] as const;
const KIND = DISCLOSURE_SCHEMES[0];

/** What goes back to the requester. `scheme` is always stated: a recipient that assumed one could be told what to assume. */
export interface DisclosureResponse {
  readonly payload: DisclosurePayload;
  readonly scheme: (typeof DISCLOSURE_SCHEMES)[number];
  /** Hex, as the ledger spells it. */
  readonly signature: string;
  readonly verifyingKey: string;
  /** The requester's own words about itself, returned unchanged and outside the signature: the wallet checked neither. */
  readonly requesterSaidItWas: { readonly name: string; readonly rdns: string };
}

const signingKeyFor = (identity: Identity, subwallet: number): SigningKey => ({
  tag: KIND,
  value: Buffer.from(identity.moneyAt(subwallet).night).toString('hex')
});

/** What `mint` hands back. `response` goes to the requester. `signedBytes` never does and is for the wallet's own record: a
 * recipient handed both could check the signature against the bytes and not against the payload. */
export interface Minted {
  readonly response: DisclosureResponse;
  readonly signedBytes: string;
}

/** Signs one disclosure as `subwallet`, and gives back the bytes it signed. `at` is the caller's clock, never the request's. */
export function mint(
  identity: Identity,
  subwallet: number,
  parts: {
    readonly origin: string;
    readonly nonce: string;
    readonly address: string;
    readonly at: number;
    readonly disclosed: readonly Sent[];
    readonly declined: readonly AttributeName[];
    readonly requesterSaidItWas: { readonly name: string; readonly rdns: string };
  }
): Minted {
  const payload: DisclosurePayload = Object.freeze({
    schema: RESPONSE_SCHEMA,
    origin: parts.origin,
    nonce: parts.nonce,
    address: parts.address,
    at: parts.at,
    disclosed: Object.freeze([...parts.disclosed]),
    declined: Object.freeze([...parts.declined])
  });
  const key = signingKeyFor(identity, subwallet);
  /* What is signed and what is kept are the same bytes, never two serialisations that ought to match. */
  const bytes = new Uint8Array(preimage(payload));
  const signature: Signature = signData(key, bytes);
  const verifying: SignatureVerifyingKey = signatureVerifyingKey(key);
  return Object.freeze({
    response: Object.freeze({
      payload,
      scheme: KIND,
      signature: signature.value,
      verifyingKey: verifying.value,
      requesterSaidItWas: Object.freeze({ ...parts.requesterSaidItWas })
    }),
    signedBytes: toBase64Url(bytes)
  });
}

/** The address a verifying key belongs to, worked out as the SDK's own keystore does, and never read from what was sent. */
export function addressOfVerifyingKey(
  verifyingKey: string,
  networkId: Parameters<typeof UnshieldedAddress.codec.encode>[0]
): string {
  const hex = addressFromKey({ tag: KIND, value: verifyingKey });
  return UnshieldedAddress.codec.encode(networkId, new UnshieldedAddress(Buffer.from(hex, 'hex'))).asString();
}

/** Whether the signature is that key's over those bytes. */
const signedBy = (verifyingKey: string, bytes: Uint8Array, signature: string, scheme: string): boolean => {
  if (scheme !== KIND) return false;
  try {
    return verifySignature({ tag: KIND, value: verifyingKey }, new Uint8Array(bytes), { tag: KIND, value: signature });
  } catch {
    /* The ledger throws for a malformed key or signature, which is also a no. */
    return false;
  }
};

/** Why `verify` refused a disclosure. */
export type VerdictFailure =
  'wrong-schema' | 'origin-mismatch' | 'nonce-mismatch' | 'address-mismatch' | 'signature-invalid' | 'expired-claim';

/** What `verify` answers. */
export type Verdict =
  { readonly ok: true } | { readonly ok: false; readonly code: VerdictFailure; readonly says: string };

/** The recipient's check of a disclosure. The origin and the nonce are the recipient's own: taken from the payload, they would only
 * show that it agrees with itself, which a replay does. */
export function verify(
  response: DisclosureResponse,
  expecting: {
    readonly atOrigin: string;
    readonly expectingNonce: string;
    /** The address the recipient is about to pay. Bech32, as a wallet shows it. */
    readonly payingAddress: string;
    readonly networkId: Parameters<typeof UnshieldedAddress.codec.encode>[0];
    /** Now, so an issued claim's expiry can be judged. */
    readonly now: number;
  }
): Verdict {
  const { payload } = response;
  if (payload?.schema !== RESPONSE_SCHEMA) {
    return { ok: false, code: 'wrong-schema', says: 'that is not a disclosure response.' };
  }
  if (payload.origin !== expecting.atOrigin) {
    return {
      ok: false,
      code: 'origin-mismatch',
      says:
        `this disclosure was made for ${payload.origin} and was received at ` +
        `${expecting.atOrigin}. It belongs to somebody else and is refused.`
    };
  }
  if (payload.nonce !== expecting.expectingNonce) {
    return {
      ok: false,
      code: 'nonce-mismatch',
      says: 'this disclosure answers a different request from the one that is open.'
    };
  }
  let derived: string;
  try {
    derived = addressOfVerifyingKey(response.verifyingKey, expecting.networkId);
  } catch {
    return {
      ok: false,
      code: 'signature-invalid',
      says: 'the verifying key is not a usable one.'
    };
  }
  if (derived !== expecting.payingAddress) {
    return {
      ok: false,
      code: 'address-mismatch',
      says:
        `this disclosure was signed by the owner of ${derived}, and the address about ` +
        `to be paid is ${expecting.payingAddress}. They are not the same person.`
    };
  }
  if (!signedBy(response.verifyingKey, preimage(payload), response.signature, response.scheme)) {
    return {
      ok: false,
      code: 'signature-invalid',
      says: 'the signature does not match what was sent. Something changed on the way.'
    };
  }
  for (const sent of payload.disclosed) {
    if (sent.asserted.by === 'issuer' && sent.asserted.expiresAt !== null && expecting.now >= sent.asserted.expiresAt) {
      return {
        ok: false,
        code: 'expired-claim',
        says:
          `the proof about ${sent.about} expired on ` +
          `${new Date(sent.asserted.expiresAt).toISOString().slice(0, 10)}. It is not ` +
          'evidence today.'
      };
    }
  }
  return { ok: true };
}

/** Why a recorded disclosure does not hold. */
export type RecheckFailure = 'no-bytes-recorded' | 'bytes-unreadable' | 'signature-invalid' | 'fields-disagree';

/** What `recheck` answers. */
export type Recheck =
  | { readonly ok: true; readonly payload: DisclosurePayload }
  | { readonly ok: false; readonly code: RecheckFailure; readonly says: string };

/** Whether a recorded disclosure is true to itself: its bytes are one whole payload, the signature is over them, and they say what
 * the fields beside them say. Whether another party should accept it is `verify`'s question. */
export function recheck(entry: Disclosure): Recheck {
  const signed = entry.signed;
  if (signed === null) {
    return {
      ok: false,
      code: 'no-bytes-recorded',
      says:
        'this disclosure was recorded by a version of this wallet that did not keep ' +
        'the bytes it signed. It really happened and it really was signed; there is ' +
        'simply nothing here to re-check.'
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(signed.bytes);
  } catch {
    return { ok: false, code: 'bytes-unreadable', says: 'the recorded bytes are not bytes.' };
  }
  const payload = readPreimage(bytes);
  if (payload === null) {
    return {
      ok: false,
      code: 'bytes-unreadable',
      says: 'the recorded bytes are not a disclosure this wallet could have signed.'
    };
  }
  if (!signedBy(signed.verifyingKey, bytes, signed.signature, signed.scheme)) {
    return {
      ok: false,
      code: 'signature-invalid',
      says: 'the recorded signature does not match the recorded bytes.'
    };
  }
  const disagreement = (() => {
    if (payload.at !== entry.at) return `the time (${payload.at} against ${entry.at})`;
    if (payload.nonce !== entry.nonce) return 'the nonce';
    if (payload.disclosed.length !== entry.sent.length) return 'how many values were sent';
    for (const [i, sent] of entry.sent.entries()) {
      const inBytes = payload.disclosed[i];
      if (inBytes === undefined) return `value ${i}`;
      if (JSON.stringify(inBytes) !== JSON.stringify(sent)) {
        return `what was sent for '${sent.about}'`;
      }
    }
    if (JSON.stringify([...payload.declined]) !== JSON.stringify([...entry.declined])) {
      return 'what was declined';
    }
    return null;
  })();
  if (disagreement !== null) {
    return {
      ok: false,
      code: 'fields-disagree',
      says:
        `the bytes that were signed and the record beside them disagree about ` +
        `${disagreement}. The record is not a true account of what was sent.`
    };
  }
  return { ok: true, payload };
}
