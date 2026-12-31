import { isFields } from '../profile/answer-reads.js';
import { fromBase64Url, sameBytes, toBase64Url } from './bytes.js';

/**
 * Checks what a passkey ceremony answered. A passkey says who is there and never holds or makes a key.
 * `clientDataJSON` is parsed and never matched against a template: browsers add a field to it on purpose.
 */

export type PasskeyFailure =
  | 'malformed'
  | 'wrong-person'
  | 'wrong-ceremony'
  | 'challenge-mismatch'
  | 'origin-mismatch'
  | 'rp-mismatch'
  | 'user-not-present'
  | 'user-not-verified'
  | 'unsupported-algorithm'
  | 'no-public-key'
  | 'wrong-credential'
  | 'no-user-handle'
  /** The browser refused: a credential for this person is already here. */
  | 'already-registered'
  /** The person cancelled, or the ceremony timed out. */
  | 'cancelled'
  | 'bad-signature'
  | 'sign-count-went-backwards';

export class PasskeyError extends Error {
  readonly code: PasskeyFailure;
  constructor(code: PasskeyFailure, message: string) {
    super(message);
    this.name = 'PasskeyError';
    this.code = code;
  }
}

/** The COSE algorithm numbers we accept. Anything else is refused by name. */
export const Algorithms = {
  /** ECDSA P-256 with SHA-256. What every platform authenticator produces. */
  ES256: -7,
  /** Ed25519. Some hardware keys. */
  EdDSA: -8,
  /** RSA PKCS#1 v1.5 with SHA-256. Windows Hello, historically. */
  RS256: -257
} as const;

/**
 * A registered passkey, as a host keeps it. The two backup flags say whether it lives in a cloud account, which
 * is what tells a person that a piece sits behind the same account.
 */
export interface Passkey {
  readonly credentialId: string;
  /**
   * Whose this is: the `user.id` of the ceremony, in base64url, which the authenticator gives back at each sign-
   * in. Without it a good signature would say nothing of who signed.
   */
  readonly personHandle: string;
  readonly publicKeySpki: Uint8Array;
  readonly algorithm: number;
  /** What the authenticator last reported. Zero means it does not count. */
  readonly signCount: number;
  /**
   * False until this passkey has signed something: a registration carries no signature, so one kept with a wrong
   * key would never sign in. A host counts no unproven passkey toward any rule.
   */
  readonly provenBySignIn: boolean;
  readonly rpId: string;
  /** BE — this credential is the kind that can be copied to a cloud account. */
  readonly syncsToACloud: boolean;
  /** BS — right now, a copy of it exists in that account. */
  readonly backedUpNow: boolean;
  readonly transports: readonly string[];
}

export interface Expectations {
  readonly rpId: string;
  /** One origin, or several. An exact string match; no wildcards, ever. */
  readonly origin: string | readonly string[];
  /** The challenge that was issued, base64url. One use, and the host enforces that. */
  readonly challenge: string;
  /** Default true. Setting it false accepts a touch with no face or PIN. */
  readonly requireUserVerification?: boolean;
  /**
   * The top pages this may be framed by; with none, a framed ceremony is refused. The origin check alone would
   * pass a page of ours inside somebody else's.
   */
  readonly allowFramedBy?: readonly string[];
}

export interface RegistrationInput {
  readonly credentialId: string;
  /** Base64url of the `user.id` this ceremony was run with. */
  readonly personHandle: string;
  readonly clientDataJSON: Uint8Array;
  readonly authenticatorData: Uint8Array;
  /** The public key, as SPKI. Null is refused: this library does not read the attestation by itself. */
  readonly publicKeySpki: Uint8Array | null;
  readonly publicKeyAlgorithm: number;
  readonly transports?: readonly string[];
}

export interface AssertionInput {
  readonly credentialId: string;
  readonly clientDataJSON: Uint8Array;
  readonly authenticatorData: Uint8Array;
  readonly signature: Uint8Array;
  /** Who the authenticator says this is, in base64url. Null is refused. */
  readonly userHandle: string | null;
}

export interface AssertionResult {
  /** Who signed in. Checked, not reported — see `Passkey.personHandle`. */
  readonly personHandle: string;
  readonly signCount: number;
  readonly userVerified: boolean;
  readonly backedUpNow: boolean;
  /** The passkey to save as it now stands: the counter, whether it has signed, and whether a copy of it exists. */
  readonly passkey: Passkey;
}

/* A copy in a buffer of its own, since a view may sit on a larger or a shared one. */
function asBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/* ---- authenticator data, which is a fixed binary layout and not CBOR ---- */

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_BACKUP_ELIGIBLE = 0x08;
const FLAG_BACKED_UP = 0x10;

interface AuthenticatorData {
  readonly rpIdHash: Uint8Array;
  readonly userPresent: boolean;
  readonly userVerified: boolean;
  readonly syncsToACloud: boolean;
  readonly backedUpNow: boolean;
  readonly signCount: number;
}

function readAuthenticatorData(bytes: Uint8Array): AuthenticatorData {
  if (bytes.length < 37) {
    throw new PasskeyError('malformed', `authenticator data is at least 37 bytes; got ${bytes.length}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint8(32);
  return {
    rpIdHash: bytes.slice(0, 32),
    userPresent: (flags & FLAG_USER_PRESENT) !== 0,
    userVerified: (flags & FLAG_USER_VERIFIED) !== 0,
    syncsToACloud: (flags & FLAG_BACKUP_ELIGIBLE) !== 0,
    backedUpNow: (flags & FLAG_BACKED_UP) !== 0,
    signCount: view.getUint32(33, false)
  };
}

/* ---- client data, which is JSON and must be parsed ---- */

interface ClientData {
  readonly type: string;
  readonly challenge: string;
  readonly origin: string;
  /** True when the ceremony ran inside a frame whose top document is elsewhere. */
  readonly crossOrigin: boolean;
  readonly topOrigin: string | null;
}

function readClientData(bytes: Uint8Array): ClientData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new PasskeyError('malformed', 'clientDataJSON is not JSON');
  }
  const data = isFields(parsed) ? parsed : {};
  if (typeof data.type !== 'string' || typeof data.challenge !== 'string' || typeof data.origin !== 'string') {
    throw new PasskeyError('malformed', 'clientDataJSON is missing type, challenge or origin');
  }
  return {
    type: data.type,
    challenge: data.challenge,
    origin: data.origin,
    crossOrigin: data.crossOrigin === true,
    topOrigin: typeof data.topOrigin === 'string' ? data.topOrigin : null
  };
}

async function checkCommon(
  clientDataJSON: Uint8Array,
  authenticatorData: Uint8Array,
  expected: Expectations,
  ceremony: 'webauthn.create' | 'webauthn.get'
): Promise<AuthenticatorData> {
  const client = readClientData(clientDataJSON);

  if (client.type !== ceremony) {
    throw new PasskeyError(
      'wrong-ceremony',
      `this is a "${client.type}" and a "${ceremony}" was asked for. ` +
        'The ceremony is inside the signed data, so this is a replay of the wrong kind.'
    );
  }

  if (client.challenge !== expected.challenge) {
    throw new PasskeyError('challenge-mismatch', 'this answers a different challenge from the one that was issued.');
  }

  const origins = typeof expected.origin === 'string' ? [expected.origin] : expected.origin;
  if (!origins.includes(client.origin)) {
    throw new PasskeyError(
      'origin-mismatch',
      `this ceremony happened on ${client.origin}, which is not ${origins.join(' or ')}. ` +
        'This is the check that makes a passkey unphishable and nothing else performs it.'
    );
  }

  if (client.crossOrigin) {
    const allowed = expected.allowFramedBy ?? [];
    if (!client.topOrigin || !allowed.includes(client.topOrigin)) {
      throw new PasskeyError(
        'origin-mismatch',
        `this ceremony ran inside a frame on ${client.topOrigin ?? 'an undisclosed page'}. ` +
          'The origin matched because the frame was ours; the page around it was not.'
      );
    }
  }

  const auth = readAuthenticatorData(authenticatorData);

  const expectedRpIdHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', asBuffer(new TextEncoder().encode(expected.rpId)))
  );
  if (!sameBytes(auth.rpIdHash, expectedRpIdHash)) {
    throw new PasskeyError('rp-mismatch', `this credential does not belong to ${expected.rpId}.`);
  }

  if (!auth.userPresent) {
    throw new PasskeyError('user-not-present', 'nobody touched the authenticator.');
  }
  if ((expected.requireUserVerification ?? true) && !auth.userVerified) {
    throw new PasskeyError(
      'user-not-verified',
      'the authenticator did not check who was holding it: no face, fingerprint or PIN.'
    );
  }

  return auth;
}

/**
 * Checks a registration and answers the passkey to keep. The make of the authenticator is not asked for, since
 * nothing depends on it.
 * @throws PasskeyError
 */
export async function verifyRegistration(input: RegistrationInput, expected: Expectations): Promise<Passkey> {
  const auth = await checkCommon(input.clientDataJSON, input.authenticatorData, expected, 'webauthn.create');

  if (!input.publicKeySpki || input.publicKeySpki.length === 0) {
    throw new PasskeyError(
      'no-public-key',
      'the browser did not hand back a public key for this credential. ' +
        'Rather than decoding the attestation object by hand, this is refused: ' +
        'the person should try a different device or authenticator.'
    );
  }
  /* Refused HERE, at registration, rather than at the first sign-in — a key we
   * cannot verify with is a credential that would work exactly once. */
  await importVerificationKey(input.publicKeySpki, input.publicKeyAlgorithm);

  if (!input.personHandle) {
    throw new PasskeyError(
      'malformed',
      'a registration must say whose it is. Pass the same value that was used as ' + 'user.id in the ceremony.'
    );
  }

  return Object.freeze({
    credentialId: input.credentialId,
    personHandle: input.personHandle,
    publicKeySpki: input.publicKeySpki,
    algorithm: input.publicKeyAlgorithm,
    signCount: auth.signCount,
    /* Nothing here has proved anybody holds the private half. */
    provenBySignIn: false,
    rpId: expected.rpId,
    syncsToACloud: auth.syncsToACloud,
    backedUpNow: auth.backedUpNow,
    transports: Object.freeze([...(input.transports ?? [])])
  });
}

/**
 * Checks a sign-in against a kept passkey. The counter shows a copied passkey only where it counts: one that lives
 * in a cloud account always says zero, and cannot be caught this way.
 * @throws PasskeyError
 */
export async function verifyAssertion(
  input: AssertionInput,
  passkey: Passkey,
  expected: Expectations
): Promise<AssertionResult> {
  if (input.credentialId !== passkey.credentialId) {
    throw new PasskeyError(
      'wrong-credential',
      'this assertion is from a different credential than the one it was checked against.'
    );
  }

  const auth = await checkCommon(input.clientDataJSON, input.authenticatorData, expected, 'webauthn.get');

  const key = await importVerificationKey(passkey.publicKeySpki, passkey.algorithm);
  const clientDataHash = new Uint8Array(await crypto.subtle.digest('SHA-256', asBuffer(input.clientDataJSON)));
  const signed = new Uint8Array(input.authenticatorData.length + clientDataHash.length);
  signed.set(input.authenticatorData, 0);
  signed.set(clientDataHash, input.authenticatorData.length);

  const ok = await crypto.subtle.verify(
    verifyParams(passkey.algorithm),
    key,
    signatureFor(passkey.algorithm, input.signature),
    asBuffer(signed)
  );
  if (!ok) {
    throw new PasskeyError('bad-signature', 'the signature does not match this credential.');
  }

  /* The signature first, so nobody without a key learns which handles exist; then who it is; then the counter, so
   * a wrong person is not told that their sign-in is out of date. */
  if (!input.userHandle) {
    throw new PasskeyError(
      'no-user-handle',
      'this authenticator did not say whose credential it is. A discoverable ' +
        'credential always does, and without it a sign-in names no person.'
    );
  }
  if (input.userHandle !== passkey.personHandle) {
    throw new PasskeyError('wrong-person', 'this credential belongs to somebody else.');
  }

  if (signCountLooksCloned(passkey.signCount, auth.signCount)) {
    throw new PasskeyError(
      'sign-count-went-backwards',
      `this authenticator reported ${auth.signCount} after ${passkey.signCount}. ` +
        'A counter that does not move forward is the one hint that a credential has been copied.'
    );
  }

  const updated: Passkey = Object.freeze({
    ...passkey,
    signCount: auth.signCount,
    provenBySignIn: true,
    backedUpNow: auth.backedUpNow
  });

  return Object.freeze({
    personHandle: passkey.personHandle,
    signCount: auth.signCount,
    userVerified: auth.userVerified,
    backedUpNow: auth.backedUpNow,
    passkey: updated
  });
}

/**
 * Whether a counter says that a passkey was copied. By itself, so a test can hold the case no recorded sign-in
 * shows.
 */
export function signCountLooksCloned(stored: number, reported: number): boolean {
  /* Zero means that it does not count, or has stopped: a passkey moved into a cloud account does. Refusing it
   * would lock its owner out. */
  if (reported === 0) return false;
  return reported <= stored;
}

/* ---- signatures ---- */

function importParams(algorithm: number): EcKeyImportParams | RsaHashedImportParams | Algorithm {
  switch (algorithm) {
    case Algorithms.ES256:
      return { name: 'ECDSA', namedCurve: 'P-256' };
    case Algorithms.RS256:
      return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    case Algorithms.EdDSA:
      return { name: 'Ed25519' };
    default:
      throw new PasskeyError(
        'unsupported-algorithm',
        `this credential signs with COSE algorithm ${algorithm}, which is not one of ` +
          `${Object.values(Algorithms).join(', ')}.`
      );
  }
}

function verifyParams(algorithm: number): AlgorithmIdentifier | EcdsaParams {
  switch (algorithm) {
    case Algorithms.ES256:
      return { name: 'ECDSA', hash: 'SHA-256' };
    case Algorithms.RS256:
      return { name: 'RSASSA-PKCS1-v1_5' };
    default:
      return { name: 'Ed25519' };
  }
}

async function importVerificationKey(spki: Uint8Array, algorithm: number): Promise<CryptoKey> {
  const params = importParams(algorithm);
  try {
    return await crypto.subtle.importKey('spki', asBuffer(spki), params, false, ['verify']);
  } catch (e) {
    throw new PasskeyError(
      'no-public-key',
      `this credential's public key could not be read: ${e instanceof Error ? e.message : String(e)}`
    );
  }
}

/**
 * Turns a DER signature into the raw form WebCrypto takes. Anything of another shape is refused, never trimmed to
 * fit.
 * @throws PasskeyError
 */
export function derToRawEcdsa(der: Uint8Array): Uint8Array {
  const fail = (why: string): never => {
    throw new PasskeyError('malformed', `this ECDSA signature is not valid DER: ${why}`);
  };
  if (der.length < 8 || der[0] !== 0x30) fail('it does not begin with a SEQUENCE');
  if (der[1] !== der.length - 2) fail('the declared length does not match the bytes');

  const readInt = (at: number): { value: Uint8Array; next: number } => {
    if (der[at] !== 0x02) fail('an INTEGER was expected');
    const length = der[at + 1] ?? 0;
    if (length === 0 || length > 33) fail(`an INTEGER of ${length} bytes cannot be a P-256 scalar`);
    let value = der.slice(at + 2, at + 2 + length);
    if (value.length !== length) fail('it ends in the middle of an INTEGER');
    if (value[0] === 0x00) value = value.slice(1);
    if (value.length > 32) fail('an INTEGER is too long for P-256');
    const padded = new Uint8Array(32);
    padded.set(value, 32 - value.length);
    return { value: padded, next: at + 2 + length };
  };

  const r = readInt(2);
  const s = readInt(r.next);
  if (s.next !== der.length) fail('there are bytes after the second INTEGER');

  const raw = new Uint8Array(64);
  raw.set(r.value, 0);
  raw.set(s.value, 32);
  return raw;
}

function signatureFor(algorithm: number, signature: Uint8Array): ArrayBuffer {
  return asBuffer(algorithm === Algorithms.ES256 ? derToRawEcdsa(signature) : signature);
}

/* Re-exported so a host can move these between the wire and this module. */
export { fromBase64Url, toBase64Url };
