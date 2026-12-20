/** Reads what a page asks this wallet. The origin is observed from the browser and never read from the message, and
 * every field is read whole or refused by name, never ignored. */
import { actAskOf } from './act-ask.js';
import {
  accountIn,
  accountMaybeIn,
  common,
  INBOX_PUBLIC_KEY,
  kindOf,
  labelIn,
  MAX_TRANSACTION,
  PERSON,
  SIGNED_IN_ADDRESS,
  TRANSACTION,
  wantsOf
} from './ask-common.js';
import {
  MOST_FOUNDING_NAME,
  readCopiesHandedIn,
  readFoundingAsked,
  readPayKeyCopiesHandedIn,
  readServedHandedIn,
  readTidyAsked
} from './ask-handed-in.js';
import {
  type Ask,
  type Asking,
  type AskKind,
  type BalanceRequest,
  type CopyHandedIn,
  type DisclosureRequest,
  type FoundingAsked,
  type JoinRequest,
  type KeyringRequest,
  type PayKeyCopyHandedIn,
  RequestError,
  type ServedHandedIn,
  type SignInRequest,
  type TidyAsked,
  type UnlockRequest,
  type Want,
  type Wanting
} from './ask-types.js';
import { RECEIVING_ADDRESS, type Registry } from './attributes.js';
import { committeeChangeOf } from './committee-ask.js';
import { addressesAndBalancesAskOf, creationAskOf, holdersAskOf, joinCodeAskOf } from './company-asks.js';
import { type AccountAddress, type CompanyLabel, readVaultAddress } from './company-label.js';
import { recordsKeyAskOf } from './records-key-ask.js';
import { type KeyringHandedIn, readKeyringHandedIn } from './unlock.js';

export { HAND_OVER_FIELD, MOST_WORDS } from './act-ask.js';
export {
  type ActIntentName,
  type CallRoute,
  type IntentFieldKind,
  type IntentShape,
  type OutcomeKind,
  routeOf,
  sendsIn
} from './act-intents.js';
export { intentShapeOf } from './act-shape.js';
export {
  COPY_CELLS,
  MOST_COPIES,
  MOST_FOUNDING_NAME,
  MOST_SERVED,
  MOST_TIDY,
  readFoundingAsked,
  readServedHandedIn,
  readTidyAsked,
  SEALED_SECRET_BYTES
} from './ask-handed-in.js';
export {
  type ActIntent,
  type ActRequest,
  type AddressesAndBalancesRequest,
  type Ask,
  ASK_KINDS,
  type Asking,
  type AskKind,
  type BalanceRequest,
  type CommitteeAsk,
  type CommitteeChangeOfAContract,
  type CommitteeJoinRequest,
  type CommitteeKeyOnTheWire,
  type CommitteeOnTheWire,
  type CommitteeRequest,
  type ContractToSign,
  type CopyHandedIn,
  type CreationRequest,
  type DisclosureRequest,
  type FirstSecretShown,
  type FoundingAsked,
  type HandOverRequest,
  type HoldersRequest,
  type InsertedKeyOnTheWire,
  type InvitedBy,
  type JoinCodeRequest,
  type JoiningSignatureOnTheWire,
  type JoinRequest,
  type KeyringRequest,
  MOST_ENTRIES_ASKED,
  MOST_READER_NAME,
  MOST_ROLES_ASKED,
  MOST_SECRET_READERS,
  type PayKeyCopyHandedIn,
  PROGRESS_SCHEMA,
  type RecordsKeyRequest,
  REQUEST_SCHEMA,
  RequestError,
  type RequestFailure,
  type SecretReaderShown,
  type ServedHandedIn,
  SIGNER_ROLES,
  type SignInRequest,
  type SuperAdminChangeOnTheWire,
  type SuperAdminRequestAsk,
  type SuperAdminsRequest,
  type TidyAsked,
  type UnlockRequest,
  type Want,
  type Wanting
} from './ask-types.js';
export { type CommitteeInstallRefusal, committeeInstallRefusals, whyNotInstallable } from './committee-install.js';

/** The only door an ask comes through: `observedOrigin` is the browser's `MessageEvent.origin`, which no page can
 * write, and every refusal is a named code. The kind is read after everything common. */
export function parseAsk(raw: unknown, observedOrigin: string, now: number): Ask {
  const { body, asking } = common(raw, observedOrigin, now);
  // No kind of ask may name an address, so it is refused before the kind is read, as `origin` is; a want naming one is
  // `wantsOf`'s.
  if ('address' in body) {
    throw new RequestError(
      'proposes-an-address',
      'this request names an address. A wallet works out where its owner is paid from ' +
        'their own keys and from the wallet they choose on this screen — a request that ' +
        'brought one along is telling somebody where their own money goes, so it is refused ' +
        'rather than ignored. Nothing has been shown to them.'
    );
  }
  const kind = kindOf(body);
  refuseFieldsOfOtherKinds(kind, body);
  if (kind === 'act') return actAskOf(body, asking);
  if (kind === 'join-code') return joinCodeAskOf(body, asking);
  if (kind === 'committee') return committeeChangeOf(body, asking);
  if (kind === 'creation') return creationAskOf(body, asking);
  if (kind === 'records-key') return recordsKeyAskOf(body, asking);
  if (kind === 'holders') return holdersAskOf(body, asking);
  if (kind === 'addresses-and-balances') return addressesAndBalancesAskOf(body, asking);
  if (kind === 'balance') return balanceAskOf(body, asking);
  if (kind === 'keyring') return keyringAskOf(body, asking);
  if (kind === 'sign-in') return signInAskOf(body, asking);
  if (kind === 'unlock') return unlockAskOf(body, asking);
  if (kind === 'join') return joinAskOf(body, asking);
  return disclosureAskOf(body, asking);
}

/** Refuses, by presence, a field that belongs to another kind of ask than this one. */
function refuseFieldsOfOtherKinds(kind: AskKind, body: Record<string, unknown>): void {
  // A signed-in address belongs to a keyring ask alone, and a person to that, a join code and an action: refused by
  // presence elsewhere, so no requester believes it was read.
  if (
    kind !== 'keyring' &&
    ('signedInAs' in body || 'drawLabel' in body || (kind !== 'join-code' && kind !== 'act' && 'person' in body))
  ) {
    throw new RequestError(
      'keyring-fields-on-another-kind',
      `this is a '${kind}' and it names a person, the address a page signed in as, or asks to start a company. Those ` +
        'belong only to an ask for the key your saved keys at a site are sealed under, so ' +
        'they are refused rather than ignored. Nothing has been shown to them.'
    );
  }

  // A transaction belongs to a balance ask alone, and a vault to that and a records-key ask: refused by presence
  // elsewhere.
  if (
    (kind !== 'balance' && 'transaction' in body) ||
    (kind !== 'balance' && kind !== 'records-key' && 'vault' in body)
  ) {
    throw new RequestError(
      'balance-fields-on-another-kind',
      `this is a '${kind}' and it carries a transaction or names a vault. A transaction belongs only to ` +
        'a request to pay for one, and a vault only to that or to a request to sign your records key, so ' +
        'they are refused rather than ignored. Nothing has been shown to them.'
    );
  }

  // A committee to install and the contracts it goes on belong to a committee change alone: refused by presence
  // elsewhere.
  if (
    kind !== 'committee' &&
    ['to', 'contracts', 'change', 'salt', 'changeBytes', 'joined', 'joining', 'record', 'user'].some((f) => f in body)
  ) {
    throw new RequestError(
      'committee-fields-on-another-kind',
      `this is a '${kind}' and it names a committee or the contracts a committee holds. Those belong only to a ` +
        "request to sign a change to who holds a company's rules, so they are refused rather than ignored. " +
        'Nothing has been shown to them.'
    );
  }

  // A seat, a filing key, an invitation and a first secret's readers belong to a records-key ask alone: refused by
  // presence elsewhere.
  if (
    kind !== 'records-key' &&
    ('seat' in body || 'signingKey' in body || 'invitedBy' in body || 'firstSecret' in body)
  ) {
    throw new RequestError(
      'records-key-fields-on-another-kind',
      `this is a '${kind}' and it names a seat on a company's account, an invitation, who will hold a vault's secret, or a filing key. Those belong only to a ` +
        'request to sign your records key for your seat, so they are refused rather than ignored. Nothing has been shown to them.'
    );
  }

  // A deploy and the keys an insert adds belong to a creation alone: refused by presence elsewhere.
  if (kind !== 'creation' && ('deploy' in body || 'insert' in body)) {
    throw new RequestError(
      'creation-fields-on-another-kind',
      `this is a '${kind}' and it carries a deploy or keys to insert. Those belong only to a request to finish creating ` +
        "a company's account, so they are refused rather than ignored. Nothing has been shown to them."
    );
  }

  // A code's parts belong to a join-code ask alone: refused by presence elsewhere.
  if (kind !== 'join-code' && 'parts' in body) {
    throw new RequestError(
      'join-code-fields-on-another-kind',
      `this is a '${kind}' and it carries the parts of a join code, which are refused. Nothing has been shown to them.`
    );
  }

  // An action's intent belongs to an `act` ask alone: refused by presence elsewhere.
  if (kind !== 'act' && 'intent' in body) {
    throw new RequestError(
      'act-fields-on-another-kind',
      `this is a '${kind}' and it names an action for your wallet to run. That belongs only to a request to run one, ` +
        'so it is refused rather than ignored. Nothing has been shown to them.'
    );
  }
}

/** A balance ask, read whole: a label, its account, a vault and a transaction to pay the coin legs of. */
function balanceAskOf(body: Record<string, unknown>, asking: Asking): BalanceRequest {
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-balance',
      'this asks your wallet to pay for a transaction, and it also carries a list of details ' +
        'to hand over. Those are two different powers and this wallet will not approve them ' +
        'behind one press, so the whole request is refused. Nothing has been shown to them ' +
        'and nothing has been paid.'
    );
  }
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-balance',
      'this asks your wallet to pay for a transaction, and it also names a key to seal an ' +
        'answer to. A paid transaction is handed back to the page that asked, so the key is ' +
        'refused rather than ignored. Nothing has been shown to them and nothing has been paid.'
    );
  }
  const balanceAsks = 'this asks your wallet to pay into a company';
  const balanceNothing = 'Nothing has been shown to them and nothing has been paid.';
  const company = labelIn(body['company'], balanceAsks, balanceNothing);
  const account = accountIn(body['account'], balanceAsks, balanceNothing);
  const vault = readVaultAddress(body['vault']);
  if (vault === null) {
    throw new RequestError(
      'not-a-vault-address',
      'this asks your wallet to pay into a vault and does not name one this wallet can make ' +
        'sense of. A vault is named by its own sixty-four character address on the chain. ' +
        'Nothing has been shown to them and nothing has been paid.'
    );
  }
  const transaction = body['transaction'];
  if (
    typeof transaction !== 'string' ||
    transaction.length === 0 ||
    transaction.length > MAX_TRANSACTION ||
    transaction.length % 4 !== 0 ||
    !TRANSACTION.test(transaction)
  ) {
    throw new RequestError(
      'not-a-transaction',
      'this asks your wallet to pay for a transaction and what it sent is not one this wallet ' +
        `can read: it must be base64, and no longer than ${MAX_TRANSACTION} characters. ` +
        'Nothing has been shown to them and nothing has been paid.'
    );
  }
  return Object.freeze({
    ...asking,
    kind: 'balance' as const,
    company,
    account,
    vault,
    transaction
  });
}

const KEYRING_ASKS = 'this also asks for the key to a company';
const KEYRING_NOTHING = 'Nothing has been shown to them and nothing has been given.';

/** A keyring ask's company: none, one named with or without its account, or a new one to draw; refused by name
 * otherwise. */
function keyringCompanyOf(body: Record<string, unknown>): {
  readonly company: CompanyLabel | null;
  readonly account: AccountAddress | null;
  readonly drawLabel: boolean;
  readonly companyIfOnChain: boolean;
} {
  const rawCompany = body['company'];
  const company =
    rawCompany === undefined || rawCompany === null ? null : labelIn(rawCompany, KEYRING_ASKS, KEYRING_NOTHING);
  const account = accountMaybeIn(body['account'], KEYRING_ASKS, KEYRING_NOTHING);
  const drawLabel = body['drawLabel'];
  if (drawLabel !== undefined && typeof drawLabel !== 'boolean') {
    throw new RequestError(
      'malformed-field',
      'this says whether your wallet should start a new company, and says it as something other than ' +
        `yes or no. ${KEYRING_NOTHING}`
    );
  }
  /* A new company has no label yet and no account, so an ask to start one
   * that also names either is two questions behind one press. */
  if (drawLabel === true && (company !== null || account !== null)) {
    throw new RequestError(
      'malformed-field',
      'this asks your wallet to start a new company and also names a company or an account. A new ' +
        `company has neither yet. ${KEYRING_NOTHING}`
    );
  }
  if (company === null && account !== null) {
    throw new RequestError('malformed-field', `this names a company's account and no company. ${KEYRING_NOTHING}`);
  }
  const companyIfOnChain = body['companyIfOnChain'];
  if (
    companyIfOnChain !== undefined &&
    (companyIfOnChain !== true || company === null || account === null || drawLabel === true || !('keyring' in body))
  ) {
    throw new RequestError(
      'malformed-field',
      'this asks your wallet to open a company beside your saved keys, and does not name that company, its account ' +
        `and your saved keys with it. ${KEYRING_NOTHING}`
    );
  }
  return { company, account, drawLabel: drawLabel === true, companyIfOnChain: companyIfOnChain === true };
}

/** What a keyring ask hands in beside its company: a founding, the saved keys, and companies' keys or changes to
 * the saved keys, each read whole. */
function keyringHandedInOf(
  body: Record<string, unknown>,
  drawLabel: boolean
): {
  readonly founding?: FoundingAsked;
  readonly keyring?: KeyringHandedIn;
  readonly served?: readonly ServedHandedIn[];
  readonly tidy?: readonly TidyAsked[];
} {
  /* What a new company is founded with belongs to starting one and to nothing else. */
  if (!drawLabel && 'founding' in body) {
    throw new RequestError(
      'malformed-field',
      `this carries what a new company is founded with, and does not ask your wallet to start one. ${KEYRING_NOTHING}`
    );
  }
  let founding: FoundingAsked | undefined;
  let handedIn: KeyringHandedIn | undefined;
  if ('founding' in body) {
    const read = readFoundingAsked(body['founding']);
    if (read === null) {
      throw new RequestError(
        'malformed-field',
        'this names the new company and its founding signer in a form this wallet does not read: a name for ' +
          `each, of 1 to ${MOST_FOUNDING_NAME} characters, and one of the four roles. ${KEYRING_NOTHING}`
      );
    }
    founding = read;
  }
  if ('keyring' in body) {
    const read = readKeyringHandedIn(body['keyring']);
    if (read === null) {
      throw new RequestError(
        'malformed-field',
        `this carries your saved keys in a form this wallet does not read. ${KEYRING_NOTHING}`
      );
    }
    handedIn = read;
  }
  let served: readonly ServedHandedIn[] | undefined;
  let tidy: readonly TidyAsked[] | undefined;
  if ('served' in body || 'tidy' in body) {
    if (handedIn === undefined) {
      throw new RequestError(
        'malformed-field',
        `this names companies' keys or changes to your saved keys, and hands no saved keys in. ${KEYRING_NOTHING}`
      );
    }
    const s = 'served' in body ? readServedHandedIn(body['served']) : Object.freeze([]);
    const t = 'tidy' in body ? readTidyAsked(body['tidy']) : Object.freeze([]);
    if (s === null || t === null) {
      throw new RequestError(
        'malformed-field',
        `this names companies' keys, or changes to your saved keys, in a form this wallet does not read. ${KEYRING_NOTHING}`
      );
    }
    served = s;
    tidy = t;
  }
  return {
    ...(founding === undefined ? {} : { founding }),
    ...(handedIn === undefined ? {} : { keyring: handedIn }),
    ...(served === undefined ? {} : { served }),
    ...(tidy === undefined ? {} : { tidy })
  };
}

/** The sealed copies a keyring ask hands in, read whole: only beside the saved keys and a named company, whose seat
 * opens them. */
function keyringCopiesOf(
  body: Record<string, unknown>,
  handedIn: boolean,
  company: CompanyLabel | null
): { readonly copies?: readonly CopyHandedIn[] } {
  if (!('copies' in body)) return {};
  const copies = handedIn && company !== null ? readCopiesHandedIn(body['copies']) : null;
  if (copies === null) {
    throw new RequestError(
      'malformed-field',
      "this hands in sealed copies of vaults' secrets without your saved keys and a company, or in a form this " +
        `wallet does not read. ${KEYRING_NOTHING}`
    );
  }
  return { copies };
}

/** The sealed copies of pay keys a keyring ask hands in, read whole: only beside the saved keys and a named company on
 * the chain, whose account and seat open them. */
function keyringPayKeyCopiesOf(
  body: Record<string, unknown>,
  handedIn: boolean,
  account: AccountAddress | null
): { readonly payKeyCopies?: readonly PayKeyCopyHandedIn[] } {
  if (!('payKeyCopies' in body)) return {};
  const payKeyCopies = handedIn && account !== null ? readPayKeyCopiesHandedIn(body['payKeyCopies']) : null;
  if (payKeyCopies === null) {
    throw new RequestError(
      'malformed-field',
      'this hands in sealed copies of pay keys without your saved keys and a company on the chain, or in a form this ' +
        `wallet does not read. ${KEYRING_NOTHING}`
    );
  }
  return { payKeyCopies };
}

/** A keyring ask, read whole: the person, the address the page signed in as, a company, and what is handed in. */
function keyringAskOf(body: Record<string, unknown>, asking: Asking): KeyringRequest {
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-keyring',
      'this asks for the key your saved keys at this site are sealed under, and it also ' +
        'carries a list of details to hand over. Those are two different powers and this ' +
        'wallet will not approve them behind one press, so the whole request is refused. ' +
        'Nothing has been shown to them and nothing has been released.'
    );
  }
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-keyring',
      'this asks for the key your saved keys at this site are sealed under, and it also ' +
        'names a key to seal an answer to. A release is not sealed to anybody, so the ' +
        'request is refused rather than half honoured. Nothing has been shown to them and ' +
        'nothing has been released.'
    );
  }
  const person = body['person'];
  if (typeof person !== 'string' || !PERSON.test(person)) {
    throw new RequestError(
      'not-a-person',
      'this asks for the key your saved keys at a site are sealed under and does not name ' +
        'you in a way this wallet can use. Nothing has been shown to them and nothing has ' +
        'been given.'
    );
  }
  const signedInAs = body['signedInAs'];
  if (
    signedInAs !== undefined &&
    signedInAs !== null &&
    (typeof signedInAs !== 'string' || signedInAs.length > 300 || !SIGNED_IN_ADDRESS.test(signedInAs))
  ) {
    throw new RequestError(
      'not-a-signed-in-address',
      'this names the wallet address the page signed in as, and what it names is not an ' +
        'address. Nothing has been shown to them and nothing has been given.'
    );
  }
  const { company, account, drawLabel, companyIfOnChain } = keyringCompanyOf(body);
  const handed = keyringHandedInOf(body, drawLabel);
  return Object.freeze({
    ...asking,
    kind: 'keyring' as const,
    person,
    signedInAs: typeof signedInAs === 'string' ? signedInAs : null,
    company,
    account,
    drawLabel,
    ...(companyIfOnChain ? { companyIfOnChain: true as const } : {}),
    ...handed,
    ...keyringCopiesOf(body, handed.keyring !== undefined, company),
    ...keyringPayKeyCopiesOf(body, handed.keyring !== undefined, company === null ? null : account)
  });
}

/** A sign-in, read whole: nothing beyond what every ask carries. */
function signInAskOf(body: Record<string, unknown>, asking: Asking): SignInRequest {
  // A sign-in opens nothing and asks for nothing: a company, `wants` (even empty) or an inbox key is refused by
  // presence, never ignored.
  if ('company' in body || 'account' in body) {
    throw new RequestError(
      'company-on-a-sign-in',
      'this is a sign-in and it names a company whose records to open. Signing in opens ' +
        'nothing, so the name is refused rather than ignored. Nothing has been shown to ' +
        'them.'
    );
  }
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-a-sign-in',
      'this is a sign-in and it carries a list of details to hand over. A sign-in asks ' +
        'one question and asks for nothing, so the list is refused rather than ignored — ' +
        'ignoring it would leave whoever sent it believing it had been honoured. Nothing ' +
        'has been shown to them.'
    );
  }
  /* A SIGN-IN SENDS NOTHING, SO THERE IS NOTHING TO SEAL. Refused by
   * presence, like the two above it and for the same reason. */
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-sign-in',
      'this is a sign-in and it names a key to seal an answer to. A sign-in sends ' +
        'nothing that could be sealed, so the key is refused rather than ignored. ' +
        'Nothing has been shown to them.'
    );
  }
  return Object.freeze({ ...asking, kind: 'sign-in' as const });
}

/** An unlock, read whole: a label and its account, or no account yet. */
function unlockAskOf(body: Record<string, unknown>, asking: Asking): UnlockRequest {
  // An unlock is not a disclosure that also hands over a key: the two are different powers, so `wants` beside it
  // refuses the whole ask, with its own code.
  if ('wants' in body) {
    throw new RequestError(
      'attributes-on-an-unlock',
      'this asks for the key to what this site holds for you, and it also carries a list ' +
        'of details to hand over. Those are two different powers and this wallet will not ' +
        'approve them behind one press, so the whole request is refused rather than half ' +
        'of it honoured. Nothing has been shown to them and nothing has been released.'
    );
  }
  // The one claimed value: only its shape can be checked here, and the screen shows the rest as unchecked.
  const unlockAsks = 'this asks for the key to a company';
  const unlockNothing = 'Nothing has been shown to them and nothing has been given.';
  const company = labelIn(body['company'], unlockAsks, unlockNothing);
  const account = accountMaybeIn(body['account'], unlockAsks, unlockNothing);
  // An unlock releases a key over the channel and seals nothing, so an inbox key is refused by presence.
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-an-unlock',
      'this asks for the key to what this site holds for you, and it also names a key ' +
        'to seal an answer to. A release is not sealed to anybody, so the second key is ' +
        'refused rather than ignored. Nothing has been shown to them and nothing has ' +
        'been released.'
    );
  }
  return Object.freeze({ ...asking, kind: 'unlock' as const, company, account });
}

/** A join, read whole: the inbox key the acceptance is sealed to and what is asked for, a place to pay included. */
function joinAskOf(body: Record<string, unknown>, asking: Asking): JoinRequest {
  // A join names an inbox, not a company's records: a company beside it asks for two powers behind one press, refused
  // with its own code.
  if ('company' in body || 'account' in body) {
    throw new RequestError(
      'company-on-a-join',
      'this is an invitation and it also names a company whose records to open. Those ' +
        'are two different things and this wallet will not answer both behind one press, ' +
        'so the whole request is refused rather than half of it honoured. Nothing has ' +
        'been shown to them.'
    );
  }
  // Only the key's shape can be checked here, and the screen says the rest is unchecked: sealing to a malformed key
  // would destroy the answer.
  const inbox = body['inboxPublicKey'];
  if (typeof inbox !== 'string' || !INBOX_PUBLIC_KEY.test(inbox)) {
    throw new RequestError(
      'not-an-inbox-key',
      'this invitation does not name a key this wallet can seal an answer to. It is ' +
        'sixty-four characters of hex, and what arrived is not. Nothing would be able ' +
        'to open what was sent, so nothing has been shown to them and nothing has been ' +
        'sent.'
    );
  }
  const wants = wantsOf(body);
  // An invitation must ask, as required, where to pay the person, the one thing money follows; the company chooses
  // every other row, and the person may still decline this one.
  if (!wants.some((w) => w.attribute === RECEIVING_ADDRESS && w.required)) {
    throw new RequestError(
      'not-an-invitation',
      `this calls itself an invitation and never asks for '${RECEIVING_ADDRESS}' as ` +
        'something it requires. Accepting an invitation is handing a company somewhere ' +
        'to pay you, so one that does not ask for that is asking for something else and ' +
        'is refused rather than shown as an invitation. Ask for it as an ordinary ' +
        'request for details instead. Nothing has been shown to them.'
    );
  }
  /* The canonical spelling, from here inward. */
  return Object.freeze({ ...asking, kind: 'join' as const, inboxPublicKey: inbox.toLowerCase(), wants });
}

/** A disclosure, read whole: what is asked for, answered over the channel. */
function disclosureAskOf(body: Record<string, unknown>, asking: Asking): DisclosureRequest {
  /* A DISCLOSURE OPENS NOTHING EITHER. Same refusal, its own code. */
  if ('company' in body || 'account' in body) {
    throw new RequestError(
      'company-on-a-disclosure',
      'this asks for details about you and also names a company whose records to open. ' +
        'Those are two different things and this wallet will not answer both behind one ' +
        'press, so the whole request is refused rather than half of it honoured. Nothing ' +
        'has been shown to them.'
    );
  }
  // A disclosure answers in the clear over the channel, so an inbox key is refused; with a join's own check, neither
  // adding nor stripping `kind: 'join'` yields an ask to approve.
  if ('inboxPublicKey' in body) {
    throw new RequestError(
      'inbox-key-on-a-disclosure',
      'this asks for details about you and also names a key to seal the answer to. A ' +
        'disclosure is answered over the channel to the page that asked, so the key is ' +
        'refused rather than ignored -- ignoring it would leave whoever sent it believing ' +
        'their answer had been sealed. Nothing has been shown to them.'
    );
  }
  return Object.freeze({ ...asking, kind: 'disclosure' as const, wants: wantsOf(body) });
}

/** The same door narrowed to a disclosure: any other kind is refused by name rather than returned with an empty
 * list. */
export function parseRequest(raw: unknown, observedOrigin: string, now: number): DisclosureRequest {
  const ask = parseAsk(raw, observedOrigin, now);
  if (ask.kind !== 'disclosure') {
    throw new RequestError('not-a-disclosure', `that is a '${ask.kind}', and this asked for a request for details.`);
  }
  return ask;
}

/** What the person is shown, one row per thing asked for: an attribute this vocabulary does not know is a row that says
 * so, never dropped. */
export interface Asked {
  readonly want: Want;
  readonly known: boolean;
}

export const asked = (request: Wanting, registry: Registry): readonly Asked[] =>
  Object.freeze(
    request.wants.map((want) =>
      Object.freeze({
        want,
        known: registry.knows(want.attribute)
      })
    )
  );
