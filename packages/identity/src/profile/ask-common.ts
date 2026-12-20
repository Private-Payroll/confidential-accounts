import {
  ASK_KINDS,
  type Asking,
  type AskKind,
  PROGRESS_SCHEMA,
  REQUEST_SCHEMA,
  RequestError,
  type Want
} from './ask-types.js';
import { type AccountAddress, type CompanyLabel, readAccountAddress, readCompanyLabel } from './company-label.js';
import type { AttributeName } from './definition.js';
import { usableOrigin, whyNotUsable } from './origin.js';

const MAX_TEXT = 300;
const MAX_WANTS = 32;

/** A contract address: 64 hex characters in either case, folded, so two spellings are never two contracts; a `0x`
 * prefix fails by length. Never a company, which is named by its label. */
export const CONTRACT_ADDRESS = /^[0-9a-fA-F]{64}$/u;

/** The site's identifier for a person: letters, digits, `_` and `-`, at most 64 characters, used whole and never
 * folded. */
export const PERSON = /^[A-Za-z0-9_-]{1,64}$/u;

/** A wallet address in its text form, compared whole with the addresses this wallet derives; the shape only lets a
 * malformed one be refused by name first. */
export const SIGNED_IN_ADDRESS = /^[a-z][a-z0-9_]{0,82}1[02-9ac-hj-np-z]{6,200}$/u;

/** An X25519 public key on this wire, 64 hex characters folded to lower case. Its own constant, not `CONTRACT_ADDRESS`:
 * a different field with a different refusal. */
export const INBOX_PUBLIC_KEY = /^[0-9a-fA-F]{64}$/u;

/** A transaction on this wire: standard base64, at most the megabyte the company's service accepts for a proven
 * transaction. */
export const TRANSACTION = /^[A-Za-z0-9+/]+={0,2}$/u;
export const MAX_TRANSACTION = 1_000_000;

export const isText = (value: unknown, max = MAX_TEXT): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

/** Any object, an array included, read field by field. */
export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** An object that is not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> => isObject(value) && !Array.isArray(value);

/** What every kind carries, read in this order: the observed origin before anything else, so every later refusal can
 * say nothing has been shown to the person. */
export function common(
  raw: unknown,
  observedOrigin: string,
  now: number
): { readonly body: Record<string, unknown>; readonly asking: Asking } {
  if (!isRecord(raw)) {
    throw new RequestError('not-a-request', 'that is not a request this wallet understands.');
  }
  const body = raw;
  if (body['schema'] !== REQUEST_SCHEMA) {
    throw new RequestError(
      'wrong-schema',
      `this wallet answers '${REQUEST_SCHEMA}' and that says ` + `'${String(body['schema'] ?? 'nothing')}'.`
    );
  }
  if (!usableOrigin(observedOrigin)) {
    // A person cannot be shown who is asking if nobody observed who is asking; `origin.ts` parses the origin rather
    // than matching a prefix.
    throw new RequestError('malformed-field', whyNotUsable(observedOrigin));
  }

  const requester = body['requester'];
  if (!isRecord(requester)) {
    throw new RequestError('malformed-field', 'the request does not say who is asking.');
  }
  const who = requester;

  // Refused by name, not ignored: a field that would stand in for an identity is never quietly dropped.
  if ('origin' in who) {
    throw new RequestError(
      'claims-its-own-origin',
      'this request names its own origin. A wallet takes that from the browser and never ' +
        'from the message, because anything that can name its own origin can name ' +
        "somebody else's. Nothing has been shown to them."
    );
  }
  if ('origin' in body) {
    throw new RequestError(
      'claims-its-own-origin',
      'this request names its own origin. A wallet takes that from the browser and never ' +
        'from the message. Nothing has been shown to them.'
    );
  }

  if (!isText(who['name'], 120)) {
    throw new RequestError('malformed-field', 'the request does not say who is asking.');
  }
  if (!isText(who['rdns'], 120)) {
    throw new RequestError('malformed-field', 'the request carries no stable identifier.');
  }
  if (!isText(body['purpose'])) {
    throw new RequestError('malformed-field', 'the request does not say what it wants the details for.');
  }
  if (!isText(body['nonce'], 200)) {
    throw new RequestError('malformed-field', 'the request carries no nonce.');
  }
  const expiresAt = body['expiresAt'];
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)) {
    throw new RequestError('malformed-field', 'the request carries no deadline.');
  }
  if (now >= expiresAt) {
    throw new RequestError('expired', 'this request has expired. Ask the application to send a new one.');
  }

  return {
    body,
    asking: {
      schema: REQUEST_SCHEMA,
      requester: Object.freeze({
        origin: observedOrigin,
        name: who['name'],
        rdns: who['rdns']
      }),
      purpose: body['purpose'],
      nonce: body['nonce'],
      expiresAt,
      ...(body['progress'] === PROGRESS_SCHEMA ? { hearsProgress: true as const } : {})
    }
  };
}

/** The kinds spelled for a person to read, commas and a final `and`, right for any count; `join.test.ts` asserts the
 * whole sentence. */
const namedKinds = (): string => {
  const quoted = ASK_KINDS.map((k) => `'${k}'`);
  const last = quoted.slice(-1).join('');
  return quoted.length === 1 ? last : `${quoted.slice(0, -1).join(', ')} and ${last}`;
};

/** An absent kind is a disclosure: stripping the kind off another ask leaves a disclosure, which refuses that ask's
 * fields. */
export function kindOf(body: Record<string, unknown>): AskKind {
  const kind = body['kind'];
  if (kind === undefined) return 'disclosure';
  const known = ASK_KINDS.find((k) => k === kind);
  if (known !== undefined) return known;
  throw new RequestError(
    'unknown-kind',
    `this wallet answers ${namedKinds()}, and that asks ` +
      `for '${String(kind)}'. It is refused rather than treated as one of them, because a ` +
      'wallet guessing which kind of thing it is approving is a wallet approving the wrong ' +
      'thing behind the right screen. Nothing has been shown to them.'
  );
}

/** The `wants` of a disclosure. Never empty — that is `nothing-asked-for`. */
export function wantsOf(body: Record<string, unknown>): readonly Want[] {
  const wants = body['wants'];
  if (!Array.isArray(wants) || wants.length === 0) {
    throw new RequestError('nothing-asked-for', 'the request asks for nothing.');
  }
  if (wants.length > MAX_WANTS) {
    throw new RequestError('malformed-field', `a request asks for at most ${MAX_WANTS} things.`);
  }
  const parsed: Want[] = [];
  const seen = new Set<string>();
  for (const want of wants as unknown[]) {
    if (!isObject(want)) {
      throw new RequestError('malformed-field', 'one of the things asked for is not readable.');
    }
    const w = want;
    if (!isText(w['attribute'], 120)) {
      throw new RequestError('malformed-field', 'one of the things asked for has no name.');
    }
    if (typeof w['required'] !== 'boolean') {
      throw new RequestError(
        'malformed-field',
        `'${String(w['attribute'])}' does not say whether it is required. Required and ` +
          "optional are shown differently and the difference is not the wallet's to guess."
      );
    }
    const attribute = w['attribute'] as AttributeName;
    // A want carries its attribute, whether it is required and a reason, and anything else, an address above all, is
    // refused by name.
    for (const key of Object.keys(w)) {
      if (key === 'attribute' || key === 'required' || key === 'reason') continue;
      throw new RequestError(
        'a-want-proposes-a-value',
        `'${attribute}' is asked for with a '${key}' beside it. A request says what it wants ` +
          'and never what the answer is: a receiving address is worked out from this ' +
          "person's own keys and from the wallet they choose, so a value arriving with the " +
          "question could only be somebody else's idea of where their money goes. It is " +
          'refused rather than ignored. Nothing has been shown to them.'
      );
    }
    if (seen.has(attribute)) {
      throw new RequestError('malformed-field', `'${attribute}' is asked for twice.`);
    }
    seen.add(attribute);
    const reason = w['reason'];
    parsed.push(
      Object.freeze({
        attribute,
        required: w['required'],
        ...(isText(reason) ? { reason } : {})
      })
    );
  }
  return Object.freeze(parsed);
}

/** A company is named by its label and its account by an address, and each reader refuses the other in one sentence:
 * `asks` opens it, `nothing` closes it. */
export const labelIn = (value: unknown, asks: string, nothing: string): CompanyLabel => {
  const label = readCompanyLabel(value);
  if (label === null) {
    throw new RequestError(
      'not-a-company-label',
      `${asks} and does not name a company this wallet can make sense of. A company is named by ` +
        "its label - co_ and sixty-four lower-case characters - and an account's address is not " +
        `one. ${nothing}`
    );
  }
  return label;
};

/** An account named by its address, refused by name when it is not one. */
export const accountIn = (value: unknown, asks: string, nothing: string): AccountAddress => {
  const account = readAccountAddress(value);
  if (account === null) {
    throw new RequestError(
      'not-an-account-address',
      `${asks} and does not name the company's account by an address this wallet can make sense of. ` +
        "An account is named by its sixty-four character address on the chain, and a company's label " +
        `is not one. ${nothing}`
    );
  }
  return account;
};

/** An account that may be absent: `null` when it is, the address when it reads as one, refused otherwise. */
export const accountMaybeIn = (value: unknown, asks: string, nothing: string): AccountAddress | null =>
  value === undefined || value === null ? null : accountIn(value, asks, nothing);

/** A seat on a company's account: 64 lower-case hex characters. */
export const SEAT = /^[0-9a-f]{64}$/u;

/** The service's name for a record, as an action may name it: never a path, never more than one segment. */
export const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/u;
