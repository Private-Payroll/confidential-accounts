/** The browser's passkey prompts, as plain bytes in and out; `passkey/verify.ts` decides whether an answer is acceptable. */
import { fromBase64Url, toBase64Url } from '../passkey/bytes.js';
import type { AssertionInput, RegistrationInput } from '../passkey/verify.js';
import { PasskeyError } from '../passkey/verify.js';

export interface CreateOptions {
  /** The domain the credential belongs to. Not the origin: no scheme, no port. */
  readonly rpId: string;
  /** What the person sees in the prompt. */
  readonly rpName: string;
  /** Base64url, from the host's `ChallengeStore`. */
  readonly challenge: string;
  readonly person: {
    /** An opaque handle, never an email or a name: the authenticator stores it unencrypted, and may copy it to a cloud. */
    readonly id: string;
    /** Shown in the account picker. An email is normal here. */
    readonly name: string;
    readonly displayName: string;
  };
  /**
   * Every credential this person has under the same handle, or none: an authenticator asked for a second one under a handle
   * destroys the first, and only this list has it refuse instead.
   */
  readonly existing: readonly string[];
  /** Milliseconds before the browser gives up. Default 120000. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface GetOptions {
  readonly rpId: string;
  readonly challenge: string;
  /** Leave empty to let the browser show every passkey it has for this site. */
  readonly allow?: readonly string[];
  /**
   * How each passkey can be reached, by its id, as it was saved. With this the browser does not offer a phone for a
   * passkey that is on this machine.
   */
  readonly transports?: Readonly<Record<string, readonly string[]>>;
  /** Milliseconds before the browser gives up. Default 120000. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Whether this browser can do passkeys at all. */
export function passkeysAvailable(): boolean {
  return (
    typeof globalThis.PublicKeyCredential === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.create === 'function'
  );
}

const DEFAULT_TIMEOUT_MS = 120_000;

const textIn = (thrown: unknown, field: 'name' | 'message'): string => {
  if (typeof thrown !== 'object' || thrown === null) return '';
  const value: unknown = Reflect.get(thrown, field);
  return typeof value === 'string' ? value : '';
};

/** The browser's refusal as one a person can act on: the names it throws each mean several things. */
function translate(thrown: unknown, what: 'create' | 'get'): PasskeyError {
  const name = textIn(thrown, 'name');
  if (name === 'InvalidStateError') {
    return new PasskeyError('already-registered', 'there is already a passkey for this account on this device.');
  }
  if (name === 'NotAllowedError') {
    return new PasskeyError(
      'cancelled',
      what === 'create'
        ? 'the passkey was not created: it was cancelled, or it timed out.'
        : 'the sign-in was not completed: it was cancelled, timed out, or no matching passkey was offered.'
    );
  }
  return new PasskeyError('malformed', `${name || 'the browser'}: ${textIn(thrown, 'message') || String(thrown)}`);
}

/*
 * Judged by the fields an answer has and never by its class: a password manager standing in for the browser may answer
 * with a plain object.
 */
const answers = (credential: Credential | null, field: string): boolean =>
  credential !== null &&
  'response' in credential &&
  typeof credential.response === 'object' &&
  credential.response !== null &&
  field in credential.response;
type Answered<R> = PublicKeyCredential & { readonly response: R };
const isRegistration = (made: Credential | null): made is Answered<AuthenticatorAttestationResponse> =>
  answers(made, 'getPublicKey');
const isAssertion = (used: Credential | null): used is Answered<AuthenticatorAssertionResponse> =>
  answers(used, 'signature');

const bytesOf = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(fromBase64Url(text));

const TRANSPORTS: ReadonlySet<string> = new Set<AuthenticatorTransport>(['ble', 'hybrid', 'internal', 'nfc', 'usb']);
const isTransport = (way: string): way is AuthenticatorTransport => TRANSPORTS.has(way);

/**
 * The passkeys to offer. If one names a way to reach it that is not known here, none of its ways are passed on, since
 * the unknown one may be the only one that works.
 */
const descriptors = (
  ids: readonly string[] | undefined,
  transports: GetOptions['transports'] = {}
): PublicKeyCredentialDescriptor[] | undefined =>
  ids?.length
    ? ids.map((id) => {
        const ways = [...(transports[id] ?? [])];
        const known = ways.length > 0 && ways.every(isTransport);
        return { type: 'public-key', id: bytesOf(id), ...(known ? { transports: ways } : {}) };
      })
    : undefined;

/**
 * Makes a passkey. No proof of the authenticator's make is asked for, since nothing here depends on it.
 *
 * @throws PasskeyError `cancelled`, `already-registered`, or `malformed` for anything else the browser says.
 */
export async function createPasskey(options: CreateOptions): Promise<RegistrationInput> {
  const personHandle = new TextEncoder().encode(options.person.id);
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        challenge: bytesOf(options.challenge),
        rp: { id: options.rpId, name: options.rpName },
        user: {
          id: personHandle,
          name: options.person.name,
          displayName: options.person.displayName
        },
        /* ES256 first, which every platform authenticator does; the others are for a hardware key that cannot do P-256. */
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -8 },
          { type: 'public-key', alg: -257 }
        ],
        authenticatorSelection: {
          userVerification: 'required',
          residentKey: 'required',
          requireResidentKey: true
        },
        excludeCredentials: descriptors(options.existing) ?? [],
        attestation: 'none',
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      },
      ...(options.signal ? { signal: options.signal } : {})
    });
  } catch (thrown) {
    throw translate(thrown, 'create');
  }

  if (!isRegistration(credential)) throw new PasskeyError('malformed', 'the browser returned no credential.');
  const { response } = credential;
  const spki = response.getPublicKey();

  return {
    credentialId: credential.id,
    personHandle: toBase64Url(personHandle),
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    authenticatorData: new Uint8Array(response.getAuthenticatorData()),
    publicKeySpki: spki ? new Uint8Array(spki) : null,
    publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
    transports: response.getTransports?.() ?? []
  };
}

/**
 * Asks for a passkey, and answers what it signed.
 *
 * @throws PasskeyError `cancelled`, or `malformed` for anything else the browser says.
 */
export async function usePasskey(options: GetOptions): Promise<AssertionInput> {
  const allowed = descriptors(options.allow, options.transports);
  let credential: Credential | null;
  try {
    credential = await navigator.credentials.get({
      publicKey: {
        challenge: bytesOf(options.challenge),
        rpId: options.rpId,
        ...(allowed === undefined ? {} : { allowCredentials: allowed }),
        userVerification: 'required',
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      },
      ...(options.signal ? { signal: options.signal } : {})
    });
  } catch (thrown) {
    throw translate(thrown, 'get');
  }

  if (!isAssertion(credential)) throw new PasskeyError('malformed', 'the browser returned no assertion.');
  const { response } = credential;

  return {
    credentialId: credential.id,
    clientDataJSON: new Uint8Array(response.clientDataJSON),
    authenticatorData: new Uint8Array(response.authenticatorData),
    signature: new Uint8Array(response.signature),
    userHandle: response.userHandle ? toBase64Url(new Uint8Array(response.userHandle)) : null
  };
}
