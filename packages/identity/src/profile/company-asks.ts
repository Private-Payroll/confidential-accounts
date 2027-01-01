import { accountIn, isObject, labelIn, MAX_TRANSACTION, PERSON, TRANSACTION } from './ask-common.js';
import {
  type AddressesAndBalancesRequest,
  type Asking,
  type CreationRequest,
  type HoldersRequest,
  type JoinCodeRequest,
  MOST_ROLES_ASKED,
  RequestError
} from './ask-types.js';
import { readAskedParts } from './join-parts.js';

/** The most keys one creation inserts, and the most characters one of them may take. */
const MAX_INSERTED = 64;
const MAX_KEY = 16_384;
const CIRCUIT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;

/** A creation, read whole: a label, the account the deploy creates, the deploy and the keys to insert. */
export function creationAskOf(body: Record<string, unknown>, asking: Asking): CreationRequest {
  const asks = "this asks your wallet to finish creating a company's account";
  const nothing = 'Nothing has been shown to them and nothing has been signed.';
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-creation',
      `${asks}, and it also carries a list of details to hand over. Those are two different powers and this wallet will ` +
        `not approve them behind one press, so the whole request is refused. ${nothing}`
    );
  }
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-creation',
      `${asks}, and it also names a key to seal an answer to. The answer is handed back to the page that asked, so the ` +
        `key is refused rather than ignored. ${nothing}`
    );
  }
  const company = labelIn(body['company'], asks, nothing);
  const account = accountIn(body['account'], asks, nothing);
  const notOne = (why: string) => new RequestError('not-a-creation', `${asks} and ${why}. ${nothing}`);
  const deploy = body['deploy'];
  if (
    typeof deploy !== 'string' ||
    deploy.length === 0 ||
    deploy.length > MAX_TRANSACTION ||
    deploy.length % 4 !== 0 ||
    !TRANSACTION.test(deploy)
  ) {
    throw notOne(
      `what it sent as the deploy is not one this wallet can read: it must be base64, and no longer than ${MAX_TRANSACTION} characters`
    );
  }
  const insert = body['insert'];
  if (!Array.isArray(insert) || insert.length === 0 || insert.length > MAX_INSERTED) {
    throw notOne(`it names no key to insert, or more than ${MAX_INSERTED}`);
  }
  const seen = new Set<string>();
  const keys = insert.map((entry: unknown) => {
    if (!isObject(entry)) throw notOne('one of the keys to insert is not readable');
    const e = entry;
    const circuit = e['circuit'];
    const key = e['key'];
    if (typeof circuit !== 'string' || !CIRCUIT.test(circuit))
      throw notOne('one of the keys to insert names no circuit');
    if (seen.has(circuit)) throw notOne('it names one circuit twice');
    seen.add(circuit);
    if (
      typeof key !== 'string' ||
      key.length === 0 ||
      key.length > MAX_KEY ||
      key.length % 4 !== 0 ||
      !TRANSACTION.test(key)
    ) {
      throw notOne(`the key for ${circuit} is not base64 of a key file`);
    }
    return Object.freeze({ circuit, key });
  });
  return Object.freeze({ ...asking, kind: 'creation' as const, company, account, deploy, insert: Object.freeze(keys) });
}

/** Every field a join-code ask may carry: the ones every ask carries, then its own four. */
const JOIN_CODE_FIELDS: ReadonlySet<string> = new Set([
  'schema',
  'kind',
  'requester',
  'purpose',
  'nonce',
  'expiresAt',
  'company',
  'account',
  'person',
  'parts'
]);

/** A join-code ask, read whole: a label, the account that carries it, the person's sign-in, and the parts to sign. */
export function joinCodeAskOf(body: Record<string, unknown>, asking: Asking): JoinCodeRequest {
  const asks = 'this asks your wallet to make a code for joining a company';
  const nothing = 'Nothing has been shown to them and nothing has been signed.';
  const extra = Object.keys(body).filter((k) => !JOIN_CODE_FIELDS.has(k));
  if (extra.length > 0) {
    throw new RequestError(
      'not-a-join-code',
      `${asks}, and it also carries ${extra.map((k) => `'${k}'`).join(', ')}, which is refused. ${nothing}`
    );
  }
  const company = labelIn(body['company'], asks, nothing);
  const account = accountIn(body['account'], asks, nothing);
  const person = body['person'];
  if (typeof person !== 'string' || !PERSON.test(person)) {
    throw new RequestError('not-a-person', `${asks} and names you by something that is not a sign-in. ${nothing}`);
  }
  const parts = readAskedParts(body['parts']);
  if (parts === null) {
    throw new RequestError(
      'not-a-join-code',
      `${asks} and what it asks to be signed is not a signer's keys, a payee's, or a reader's with no key named. ${nothing}`
    );
  }
  return Object.freeze({ ...asking, kind: 'join-code' as const, company, account, person, parts });
}

/** Every field an addresses-and-balances ask may carry: the ones every ask carries, and whether the address is left out. */
const ADDRESSES_AND_BALANCES_FIELDS: ReadonlySet<string> = new Set([
  'schema',
  'kind',
  'requester',
  'purpose',
  'nonce',
  'expiresAt',
  'withoutAddress'
]);

/** An addresses-and-balances ask, read whole: anything more than it may carry is refused by name, and `withoutAddress` with
 * any word but true. */
export function addressesAndBalancesAskOf(body: Record<string, unknown>, asking: Asking): AddressesAndBalancesRequest {
  const extra = Object.keys(body).filter(
    (k) => !ADDRESSES_AND_BALANCES_FIELDS.has(k) || (k === 'withoutAddress' && body[k] !== true)
  );
  if (extra.length > 0) {
    throw new RequestError(
      'more-than-addresses-and-balances',
      'this asks your wallet for the addresses one of your wallets receives at and what it holds, and it also carries ' +
        `${extra.map((k) => `'${k}'`).join(', ')}. Which wallet answers is yours to choose on the screen, so anything ` +
        'more is refused rather than ignored. Nothing has been shown to them.'
    );
  }
  return Object.freeze({
    ...asking,
    kind: 'addresses-and-balances' as const,
    ...('withoutAddress' in body && { withoutAddress: true as const })
  });
}

/** Every field a holders ask may carry: the ones every ask carries, then its own four. */
const HOLDERS_FIELDS: ReadonlySet<string> = new Set([
  'schema',
  'kind',
  'requester',
  'purpose',
  'nonce',
  'expiresAt',
  'company',
  'account',
  'foundingSealed',
  'roles'
]);

/** An entry of the account's map of roles: 64 lower-case hex characters. */
const ENTRY = /^[0-9a-f]{64}$/u;

/** A holders ask, read whole: a label and the account that carries it. */
export function holdersAskOf(body: Record<string, unknown>, asking: Asking): HoldersRequest {
  const asks = "this asks your wallet who holds a company's account";
  const nothing = 'Nothing has been shown to them.';
  const extra = Object.keys(body).filter((k) => !HOLDERS_FIELDS.has(k));
  if (extra.length > 0) {
    throw new RequestError(
      'more-than-holders',
      `${asks}, which is answered without a press because it hands over only what the chain shows, and it also ` +
        `carries ${extra.map((k) => `'${k}'`).join(', ')}. Anything more than that is refused rather than ignored. ${nothing}`
    );
  }
  const company = labelIn(body['company'], asks, nothing);
  const account = accountIn(body['account'], asks, nothing);
  const entries = (field: string, most: number, what: string): readonly string[] | undefined => {
    const asked = body[field];
    if (asked === undefined) return undefined;
    if (
      !Array.isArray(asked) ||
      asked.length === 0 ||
      asked.length > most ||
      !asked.every((e: unknown): e is string => typeof e === 'string' && ENTRY.test(e)) ||
      new Set(asked).size !== asked.length
    ) {
      throw new RequestError(
        'malformed-field',
        `${asks} and ${what}, and the entries it names are ` +
          `not between 1 and ${most} different entries of 64 lower-case hex characters. ${nothing}`
      );
    }
    return Object.freeze([...asked]);
  };
  const foundingSealed = body['foundingSealed'];
  if (foundingSealed !== undefined && foundingSealed !== true) {
    throw new RequestError(
      'malformed-field',
      `${asks} and whether its founding seat has sealed, and it says so with something other than true. ${nothing}`
    );
  }
  const roles = entries('roles', MOST_ROLES_ASKED, 'what its account holds under some of its roles');
  return Object.freeze({
    ...asking,
    kind: 'holders' as const,
    company,
    account,
    ...(foundingSealed === true ? { foundingSealed: true as const } : {}),
    ...(roles === undefined ? {} : { roles })
  });
}
