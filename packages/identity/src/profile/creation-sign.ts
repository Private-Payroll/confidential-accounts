import type { SignatureVerifyingKey, SigningKey } from '@midnightntwrk/ledger-v9';
import { base64 } from '@scure/base';

import type { Identity } from '../keys/derivation.js';
import { committeeKeyFor, committeeSigningKeyFor } from './committee-key.js';
import type { AccountAddress, CompanyLabel } from './company-label.js';
import { readAccountAddress, readCompanyLabel } from './company-label.js';
import {
  buildCreationInsert,
  type CreationInsertPrimitives,
  type CreationUpdate,
  type OnChainOperation,
  operationOfKeyFile,
  operationsFromContractState,
  verifierKeysMatch
} from './contract-keys.js';
import { usableOrigin } from './origin.js';
import type { CommitteeKeyOnTheWire, CreationRequest } from './request.js';

/** What the founding signer's wallet shows, checks and signs to finish creating a company's account: it reads the deploy
 * itself and builds the one update it signs. It loads no WebAssembly: the screen hands in the ledger's classes. */

export const CREATION_SIGNATURE_SCHEMA = 'midnight-identity/creation-signature/v1';

/** What a person's press hands back to the page: one signature, over the update this wallet built. */
export interface CreationSignature {
  readonly schema: typeof CREATION_SIGNATURE_SCHEMA;
  /** OBSERVED. A convenience for the requester, never an authority. */
  readonly origin: string;
  readonly company: CompanyLabel;
  /** The account the deploy creates, as this wallet worked it out from the deploy. */
  readonly account: AccountAddress;
  readonly nonce: string;
  readonly at: number;
  /** This person's committee key for the company, which holds the account. */
  readonly signer: CommitteeKeyOnTheWire;
  /** The signature over the second step, which installs the circuits named and nothing else. */
  readonly signature: { readonly tag: string; readonly value: string };
}

export class CreationSignError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CreationSignError';
  }
}

/** Digests of this build's compiled verifier keys, by circuit, in the order each step lists them. */
export interface ThisBuildsAccountKeys {
  readonly first: ReadonlyMap<string, Uint8Array>;
  readonly second: ReadonlyMap<string, Uint8Array>;
}

/** The ledger pieces this needs. `@midnightntwrk/ledger-v9` satisfies it. */
export interface CreationLedger<
  K = object,
  I = object,
  U extends CreationUpdate = CreationUpdate
> extends CreationInsertPrimitives<K, I, U> {
  Transaction: { deserialize(s: 'signature', p: 'proof', b: 'pre-binding', bytes: Uint8Array): unknown };
  signData(signingKey: SigningKey, data: Uint8Array): { tag: string; value: string };
}

/** What the screen shows: worked out by this wallet, never taken from the page. */
export interface CreationShown {
  readonly company: CompanyLabel;
  /** The account the deploy creates, worked out from the deploy. */
  readonly account: AccountAddress;
  readonly mine: CommitteeKeyOnTheWire;
  /** The circuits the deploy runs and the circuits the update adds, each this build's. */
  readonly deployed: readonly string[];
  readonly inserted: readonly string[];
}

const NOTHING = 'Nothing has been signed.';
const refuse = (why: string): never => {
  throw new CreationSignError(`${why} ${NOTHING}`);
};

/** The address and starting state of the one contract a deploy creates. */
interface DeployAction {
  readonly address: unknown;
  readonly initialState: object;
}

const isObject = (x: unknown): x is object => typeof x === 'object' && x !== null;

/** The one deploy an unsent transaction carries, or a refusal. Read off the ledger's own objects. */
function theOneDeploy(L: Pick<CreationLedger, 'Transaction'>, deploy: string): DeployAction {
  let tx: unknown;
  try {
    tx = L.Transaction.deserialize('signature', 'proof', 'pre-binding', base64.decode(deploy));
  } catch {
    return refuse('What the page sent as the deploy is not a transaction this wallet can read.');
  }
  const intents: unknown[] | null =
    isObject(tx) && 'intents' in tx && tx.intents instanceof Map ? [...tx.intents.values()] : null;
  const intent = intents?.length === 1 ? intents[0] : undefined;
  const actions = isObject(intent) && 'actions' in intent ? intent.actions : null;
  const movesCoins =
    isObject(tx) && (('guaranteedOffer' in tx && tx.guaranteedOffer) || ('fallibleOffer' in tx && tx.fallibleOffer));
  if (!Array.isArray(actions) || actions.length !== 1 || movesCoins) {
    return refuse('What the page sent does one thing more than deploy one contract, or moves coins.');
  }
  const action: unknown = actions[0];
  const address = isObject(action) && 'address' in action ? action.address : undefined;
  const initialState = isObject(action) && 'initialState' in action ? action.initialState : undefined;
  const entryPoint = isObject(action) && 'entryPoint' in action ? action.entryPoint : undefined;
  if (!isObject(initialState) || address === undefined || entryPoint !== undefined) {
    return refuse('What the page sent does something other than deploy a contract.');
  }
  return { address, initialState };
}

/** Whether a committee key is the kind a company's account is held by. */
const isSchnorr = (key: SignatureVerifyingKey): key is CommitteeKeyOnTheWire => key.tag === 'schnorr';

/** Whether a deploy's starting state is held by `mine` alone, at a threshold of one, never changed. */
function heldByMineAlone(state: object, mine: CommitteeKeyOnTheWire): boolean {
  const authority = 'maintenanceAuthority' in state ? state.maintenanceAuthority : undefined;
  if (!isObject(authority)) return false;
  const committee: unknown[] =
    'committee' in authority && Array.isArray(authority.committee) ? authority.committee : [];
  const key = committee[0];
  return (
    committee.length === 1 &&
    isObject(key) &&
    String('tag' in key ? key.tag : undefined) === 'schnorr' &&
    String('value' in key ? key.value : undefined).toLowerCase() === mine.value &&
    'threshold' in authority &&
    authority.threshold === 1 &&
    'counter' in authority &&
    authority.counter === 0n
  );
}

/** The label a deploy's starting state carries, or null where it carries none this wallet can read. */
function labelCarried(
  state: object,
  labelIn: (serializedState: Uint8Array) => CompanyLabel | null
): CompanyLabel | null {
  try {
    const serialize = 'serialize' in state ? state.serialize : undefined;
    return typeof serialize === 'function' ? labelIn(serialize.call(state)) : null;
  } catch {
    // A state that cannot be read back carries no label, and the deploy is refused for that.
    return null;
  }
}

/**
 * A key set compared over digests by the one key matcher: every circuit holds
 * this build's key and nothing else, in either of its two key slots.
 */
function keysAreThisBuilds(
  operations: readonly OnChainOperation[],
  expected: ReadonlyMap<string, Uint8Array>,
  digest: (b: Uint8Array) => Uint8Array,
  address: string,
  what: string
): void {
  const verdict = verifierKeysMatch(
    { state: 'read', address, operations: [...operations] },
    new Map([...expected].map(([circuit, d]) => [circuit, [d]])),
    digest
  );
  if (verdict.verdict !== 'agree') refuse(`${what} are not this build's: ${verdict.why}`);
}

/**
 * **WHAT THIS PERSON IS ASKED TO SIGN, IN THE TERMS THEY DECIDE ON**, or a
 * refusal naming the first thing wrong with what the page sent.
 */
export function creationShown(
  L: Pick<CreationLedger, 'Transaction'>,
  identity: Identity,
  request: Pick<CreationRequest, 'company' | 'account' | 'deploy' | 'insert'>,
  build: ThisBuildsAccountKeys,
  digest: (b: Uint8Array) => Uint8Array,
  labelIn: (serializedState: Uint8Array) => CompanyLabel | null
): CreationShown {
  const action = theOneDeploy(L, request.deploy);
  const account = readAccountAddress(String(action.address).toLowerCase());
  if (account === null || account !== request.account) {
    return refuse('The page names an account the deploy it sent does not create.');
  }
  const mine = committeeKeyFor(identity, request.company);
  if (!isSchnorr(mine) || !heldByMineAlone(action.initialState, mine)) {
    return refuse('The deploy is not held by your own key for this company alone, from its first transaction.');
  }
  const label = labelCarried(action.initialState, labelIn);
  if (label === null || label !== request.company) {
    return refuse('The deploy does not carry the label this wallet drew for the company.');
  }
  const deployed = operationsFromContractState(action.initialState, account);
  if (deployed.state !== 'read') return refuse(`The circuits the deploy runs cannot be read: ${deployed.why}`);
  keysAreThisBuilds(deployed.operations, build.first, digest, account, 'The circuits the deploy runs');
  const asked = request.insert.map((k) => operationOfKeyFile(k.circuit, base64.decode(k.key)));
  const inserted = asked.filter((o): o is OnChainOperation => o !== null);
  if (inserted.length !== asked.length)
    refuse('A key the page asks to add is not a compiled verifier key of a version the ledger takes.');
  keysAreThisBuilds(inserted, build.second, digest, account, 'The keys the page asks to add');
  return Object.freeze({
    company: request.company,
    account,
    mine,
    deployed: Object.freeze([...build.first.keys()]),
    inserted: Object.freeze([...build.second.keys()])
  });
}

/**
 * **THE PRESS.** Builds the second step from what was checked and signs it.
 * The signing key is worked out here, used, and not kept or returned.
 */
export function creationSignatureFor<K, I, U extends CreationUpdate>(
  L: CreationLedger<K, I, U>,
  identity: Identity,
  request: CreationRequest,
  at: number,
  build: ThisBuildsAccountKeys,
  digest: (b: Uint8Array) => Uint8Array,
  labelIn: (serializedState: Uint8Array) => CompanyLabel | null
): CreationSignature {
  if (!usableOrigin(request.requester.origin)) {
    throw new CreationSignError(`This wallet could not tell who asked. ${NOTHING}`);
  }
  const shown = creationShown(L, identity, request, build, digest, labelIn);
  const keys = new Map(request.insert.map((k) => [k.circuit, base64.decode(k.key)] as [string, Uint8Array]));
  const built = buildCreationInsert(L, {
    address: shown.account,
    counter: 0n,
    onChain: shown.deployed,
    keys,
    steps: { first: shown.deployed, second: shown.inserted }
  });
  const signature = L.signData(committeeSigningKeyFor(identity, request.company), built.update.dataToSign);
  return Object.freeze({
    schema: CREATION_SIGNATURE_SCHEMA,
    origin: request.requester.origin,
    company: request.company,
    account: shown.account,
    nonce: request.nonce,
    at,
    signer: shown.mine,
    signature: Object.freeze({ tag: signature.tag, value: signature.value })
  });
}

export type CreationSignatureRead =
  | {
      readonly ok: true;
      readonly signer: CommitteeKeyOnTheWire;
      readonly signature: { readonly tag: string; readonly value: string };
    }
  | {
      readonly ok: false;
      readonly code: 'not-an-answer' | 'origin-mismatch' | 'nonce-mismatch' | 'other-company';
      readonly says: string;
    };

const HEX64 = /^[0-9a-f]{64}$/u;
const HEX = /^[0-9a-f]+$/u;

/** The page's side: an answer is refused unless it meets every expectation the page itself holds (where it is, its nonce,
 * the label drawn, the account built, the committee key the wallet gave). */
export function readCreationSignature(
  message: unknown,
  expecting: {
    readonly atOrigin: string;
    readonly expectingNonce: string;
    readonly company: CompanyLabel;
    readonly account: AccountAddress;
    readonly signer: CommitteeKeyOnTheWire;
  }
): CreationSignatureRead {
  if (!isObject(message) || !('schema' in message) || message.schema !== CREATION_SIGNATURE_SCHEMA) {
    return { ok: false, code: 'not-an-answer', says: 'that is not a signed creation.' };
  }
  const origin = 'origin' in message ? message.origin : undefined;
  if (origin !== expecting.atOrigin) {
    return {
      ok: false,
      code: 'origin-mismatch',
      says: `this was signed for ${String(origin)} and arrived at ${expecting.atOrigin}. It is refused.`
    };
  }
  if (!('nonce' in message) || message.nonce !== expecting.expectingNonce) {
    return { ok: false, code: 'nonce-mismatch', says: 'this answers a different request from the one that was sent.' };
  }
  const company = 'company' in message ? message.company : undefined;
  const account = 'account' in message ? message.account : undefined;
  if (readCompanyLabel(company) !== expecting.company || readAccountAddress(account) !== expecting.account) {
    return {
      ok: false,
      code: 'other-company',
      says: 'this signs the creation of a different company or account from the one asked about. It is refused.'
    };
  }
  const signer = 'signer' in message ? message.signer : undefined;
  const signerValue = isObject(signer) && 'value' in signer ? signer.value : undefined;
  if (
    !isObject(signer) ||
    !('tag' in signer) ||
    signer.tag !== 'schnorr' ||
    typeof signerValue !== 'string' ||
    !HEX64.test(signerValue) ||
    signerValue !== expecting.signer.value
  ) {
    return {
      ok: false,
      code: 'other-company',
      says: 'this was signed by a key other than the one your wallet gave for this company. It is refused.'
    };
  }
  const sig = 'signature' in message ? message.signature : undefined;
  const sigTag = isObject(sig) && 'tag' in sig ? sig.tag : undefined;
  const sigValue = isObject(sig) && 'value' in sig ? sig.value : undefined;
  const at = 'at' in message ? message.at : undefined;
  if (
    typeof sigTag !== 'string' ||
    !HEX.test(String(sigValue)) ||
    typeof at !== 'number' ||
    !Number.isSafeInteger(at)
  ) {
    return { ok: false, code: 'not-an-answer', says: 'that is not a signed creation.' };
  }
  return {
    ok: true,
    signer: { tag: 'schnorr', value: signerValue },
    signature: { tag: sigTag, value: String(sigValue) }
  };
}
