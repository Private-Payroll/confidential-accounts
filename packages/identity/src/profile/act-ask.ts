import { ACT_INTENTS, type ActIntentName, type IntentFieldKind, type IntentShape } from './act-intents.js';
import { accountIn, isRecord, labelIn, RECORD_ID, SEAT } from './ask-common.js';
import { readServedHandedIn, savedKeysIn } from './ask-handed-in.js';
import { type ActRequest, type Asking, RequestError, type ServedHandedIn } from './ask-types.js';
import { readVaultAddress } from './company-label.js';

/** A join code as its wallet writes it, the one long text an action carries: never more than one code. */
const JOIN_CODE_TEXT = /^mnjoin1\.[A-Za-z0-9_-]{1,8000}$/u;

/** The longest text an action carries as the page's words. */
export const MOST_WORDS = 2_000;

/** Whether text carries a control character other than a new line, which the page's words never carry. */
const carriesAControl = (text: string): boolean => {
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c <= 0x09 || (c >= 0x0b && c <= 0x1f) || c === 0x7f) return true;
  }
  return false;
};

/** The fields that carry a company's keys and records. */
export const COMPANY_FIELDS = ['person', 'keyring', 'served'] as const;

/** Everything an `act` ask may carry. Anything else is refused, never ignored. */
const ACT_FIELDS: ReadonlySet<string> = new Set([
  'schema',
  'kind',
  'requester',
  'purpose',
  'nonce',
  'expiresAt',
  'progress',
  'intent',
  ...COMPANY_FIELDS
]);

/** An amount on the wire: a whole number of a token's smallest unit, written in decimal, with no sign and no leading
 * zero. */
const AMOUNT = /^(?:0|[1-9][0-9]{0,38})$/u;

/**
 * A field a page may still put on an action that makes calls. The wallet ignores it: where an action's calls go is the
 * company's own setting, never the page's or the person's choice while signing.
 */
export const HAND_OVER_FIELD = 'path';

/** Reads one field of an action by the kind its entry gives it: an id or an amount the wallet checks on its own, never
 * bytes. */
function intentFieldOf(
  kind: IntentFieldKind | undefined,
  value: unknown,
  field: string,
  asks: string,
  nothing: string
): string {
  const notOne = (what: string) =>
    new RequestError('not-an-act', `${asks}, and its '${field}' is not ${what}. ${nothing}`);
  switch (kind) {
    case 'company':
      return labelIn(value, asks, nothing);
    case 'account':
      return accountIn(value, asks, nothing);
    case 'vault': {
      const vault = readVaultAddress(value);
      if (vault === null) throw notOne("a vault's sixty-four character address");
      return vault;
    }
    case 'seat':
      if (typeof value !== 'string' || !SEAT.test(value)) throw notOne('a seat: sixty-four lower-case hex characters');
      return value;
    case 'amount':
      if (typeof value !== 'string' || !AMOUNT.test(value))
        throw notOne('an amount: a whole number written in decimal');
      return value;
    case 'token':
    case 'payment':
      if (typeof value !== 'string' || !SEAT.test(value)) throw notOne('sixty-four lower-case hex characters');
      return value;
    case 'yes-or-no':
      if (value !== 'yes' && value !== 'no') throw notOne("'yes' or 'no'");
      return value;
    case 'record':
      if (typeof value !== 'string' || !RECORD_ID.test(value))
        throw notOne('the name of a record: up to sixty-four letters, digits, - or _');
      return value;
    case 'join-code':
      if (typeof value !== 'string' || !JOIN_CODE_TEXT.test(value)) throw notOne('a join code as a wallet writes it');
      return value;
    case 'words':
      if (typeof value !== 'string' || value.length > MOST_WORDS || carriesAControl(value)) {
        throw notOne(`a short text: at most ${MOST_WORDS} characters, with no control characters but a new line`);
      }
      return value;
    default:
      throw notOne('a field this wallet can read');
  }
}

/** Whether a name is one of the actions this wallet runs. */
const isIntentName = (name: unknown): name is ActIntentName =>
  typeof name === 'string' && Object.prototype.hasOwnProperty.call(ACT_INTENTS, name);

/** Reads an `act` ask: an action this wallet runs, with exactly the fields its entry names, each read by its kind; a
 * field too many or too few is refused rather than ignored or guessed. */
export function actAskOf(body: Record<string, unknown>, asking: Asking): ActRequest {
  const asks = 'this asks your wallet to run an action for a page';
  const nothing = 'Nothing has been shown to them and nothing has been signed.';
  const extra = Object.keys(body).filter((k) => !ACT_FIELDS.has(k));
  if (extra.length > 0) {
    throw new RequestError(
      'more-than-an-act',
      `${asks}, and it also carries ${extra.map((k) => `'${k}'`).join(', ')}. An action names what it acts on and ` +
        `nothing else, because this wallet builds everything it signs itself, so anything more is refused. ${nothing}`
    );
  }
  const intent = body['intent'];
  if (!isRecord(intent)) {
    throw new RequestError('not-an-act', `${asks} and does not say which action. ${nothing}`);
  }
  const named = intent;
  const name = named['name'];
  if (!isIntentName(name)) {
    throw new RequestError(
      'unknown-intent',
      `${asks}, and '${String(name)}' is not an action this wallet runs. It is refused rather than run as one it ` +
        `does, because a wallet guessing what it is doing is a wallet doing the wrong thing behind the right screen. ${nothing}`
    );
  }
  const shape: IntentShape = ACT_INTENTS[name];
  const wanted = Object.keys(shape.fields);
  /* An action that makes no calls has nothing to hand over, so `path` is refused on it. */
  const isWayTaken = shape.calls?.length !== 0;
  const given = Object.keys(named).filter((k) => k !== 'name' && !(k === HAND_OVER_FIELD && isWayTaken));
  const unasked = given.filter((k) => !Object.prototype.hasOwnProperty.call(shape.fields, k));
  if (unasked.length > 0) {
    throw new RequestError(
      'not-an-act',
      `${asks}, and it carries ${unasked.map((k) => `'${k}'`).join(', ')}, which that action does not take, so it is refused. ${nothing}`
    );
  }
  const optional = new Set(shape.optional ?? []);
  const missing = wanted.filter((k) => !given.includes(k) && !optional.has(k));
  if (missing.length > 0) {
    throw new RequestError(
      'not-an-act',
      `${asks}, and it does not name ${missing.map((k) => `'${k}'`).join(', ')}, which that action needs. ${nothing}`
    );
  }
  const fields: Record<string, string> = {};
  for (const field of wanted) {
    if (!given.includes(field)) continue;
    fields[field] = intentFieldOf(shape.fields[field], named[field], field, asks, nothing);
  }
  const keys = savedKeysIn(body, asks, nothing);
  let served: readonly ServedHandedIn[] | undefined;
  if ('served' in body) {
    const s = keys.keyring === undefined ? null : readServedHandedIn(body['served']);
    if (s === null || s.length > 1) {
      throw new RequestError(
        'not-an-act',
        `${asks}, and it names a company's keys ${keys.keyring === undefined ? 'without your saved keys' : 'in a form this wallet does not read, or more than its own'}. ${nothing}`
      );
    }
    served = s;
  }
  return Object.freeze({
    ...asking,
    kind: 'act' as const,
    hearsProgress: true as const,
    intent: Object.freeze({ name, fields: Object.freeze(fields) }),
    ...keys,
    ...(served === undefined ? {} : { served })
  });
}
