import type { ActIntentName } from './act-intents.js';
import type { AccountAddress, CompanyLabel, VaultAddress } from './company-label.js';
import type { AttributeName } from './definition.js';
import type { AskedParts } from './join-parts.js';
import type { KeyringHandedIn } from './unlock.js';

/** The schema every ask names; an ask naming any other is refused. */
export const REQUEST_SCHEMA = 'midnight-identity/disclosure-request/v1';

/** The message a wallet sends while it works: an ask whose `progress` is exactly this hears each stage, and any other
 * ask hears nothing until the answer. An action always hears it. */
export const PROGRESS_SCHEMA = 'midnight-identity/wallet-progress/v1';

/** The kinds this wallet answers, each with a screen behind it, in the order a refusal names them; a new kind is
 * appended so the sentence earlier kinds produced keeps its shape. */
export const ASK_KINDS = [
  'disclosure',
  'sign-in',
  'unlock',
  'join',
  'keyring',
  'balance',
  'committee',
  'records-key',
  'holders',
  'creation',
  'join-code',
  'addresses-and-balances',
  'act'
] as const;
export type AskKind = (typeof ASK_KINDS)[number];

/** One thing an application is asking for. */
export interface Want {
  readonly attribute: AttributeName;
  readonly required: boolean;
  /** One sentence, the requester's own words. Rendered as text, never as markup. */
  readonly reason?: string;
}

/** What every kind of ask carries, whatever it is asking for. */
export interface Asking {
  readonly schema: typeof REQUEST_SCHEMA;
  readonly requester: {
    /** OBSERVED. Put here by the parser from its own argument. */
    readonly origin: string;
    /** The requester's own words about itself. Untrusted; shown as text. */
    readonly name: string;
    readonly rdns: string;
  };
  /** One sentence the person reads. The requester's words. */
  readonly purpose: string;
  readonly nonce: string;
  readonly expiresAt: number;
  /** Present only when the asker said it knows `PROGRESS_SCHEMA`; it opens a stage name while the wallet works and
   * nothing more. */
  readonly hearsProgress?: true;
}

/** The request, AFTER parsing — `origin` is the browser's, not the payload's. */
export interface DisclosureRequest extends Asking {
  readonly kind: 'disclosure';
  /** Never empty. `nothing-asked-for` is what an empty one becomes. */
  readonly wants: readonly Want[];
}

/** Signing in: one question and no attributes. The type has no `wants`, not even an empty one, so nothing can make one
 * be read. */
export interface SignInRequest extends Asking {
  readonly kind: 'sign-in';
}

/** Asking for the key to what a site holds for a person. `company` is the one requester-chosen field that reaches a
 * key, and it travels, is checked and is shown whole. */
export interface UnlockRequest extends Asking {
  readonly kind: 'unlock';
  /** The company's label. CLAIMED, checked for shape, and shown on the screen. */
  readonly company: CompanyLabel;
  /** The account that carries the label, or null for a company with no account yet. Claimed: the wallet reads the label
   * off this account itself before it gives anything. */
  readonly account: AccountAddress | null;
}

/** Accepting an invitation: a disclosure whose answer is sealed to the company's inbox key, not sent over the channel.
 * It must ask for `receiving-address`, required; the key is claimed and shown whole. */
export interface JoinRequest extends Asking {
  readonly kind: 'join';
  /** Never empty: an invitation that asks for nothing is refused as `nothing-asked-for`. */
  readonly wants: readonly Want[];
  /** The company's inbox X25519 public key, 64 hex characters in any case, folded to lower case here. Hex because the
   * reader of an acceptance decodes it as hex (`profile/inbox.ts`). */
  readonly inboxPublicKey: string;
}

/** Asking for the key a person's saved keys at a site are sealed under. `person` is claimed and reaches the key;
 * `signedInAs` is claimed and only gates; `company`, when present, adds that company's key. */
export interface KeyringRequest extends Asking {
  readonly kind: 'keyring';
  /** The site's own identifier for the signed-in person. Checked for shape, used whole. */
  readonly person: string;
  /** The address the page signed in as, or null when it does not know. Never an ingredient. */
  readonly signedInAs: string | null;
  /** The label of a company whose key is wanted in the same answer, or null. */
  readonly company: CompanyLabel | null;
  /** The account that carries that label, or null for none or none yet. Claimed; read off the chain. */
  readonly account: AccountAddress | null;
  /** True when the page is starting a company: the wallet draws the new label itself and answers with it and its keys.
   * Never with `company` or `account`. */
  readonly drawLabel: boolean;
  /** Name the company beside opening the saved keys: its key is given only when this wallet's own chain read shows
   * `account` carrying `company`. Only with both and the saved keys handed in. */
  readonly companyIfOnChain?: true;
  /** With `drawLabel` only: the new company's name and founding signer as the page was told them, shown as the page's
   * words and signed into the founding roster and state. */
  readonly founding?: FoundingAsked;
  /** The person's saved keys as the service holds them. The wallet opens them itself and answers with what is not
   * secret (`KeysRead`); starting a company writes the new seat into them. */
  readonly keyring?: KeyringHandedIn;
  /** Each company's viewing key as the service holds it, wrapped to its seats, with its inbox public key. The wallet
   * opens only the one wrapped to its own seat, and gives it only when it makes that inbox key. */
  readonly served?: readonly ServedHandedIn[];
  /** Changes to the saved keys' creations the page asks for, which this wallet makes only when its own read agrees. */
  readonly tidy?: readonly TidyAsked[];
  /** With a named company and the saved keys: its seat's sealed copies of vaults' secrets as the chain holds them. The
   * wallet opens each with the seat's own sealing key, which never leaves it, and gives back only the secret. */
  readonly copies?: readonly CopyHandedIn[];
  /** With a named company on the chain and the saved keys: its seat's sealed copies of pay keys from changes of the
   * company's key. The wallet opens each with the seat's own sealing key and gives back only the pay key. */
  readonly payKeyCopies?: readonly PayKeyCopyHandedIn[];
}

/** One pay key sealed to a seat at the company's account, as a change of the company's key holds it: the seat's leaf and the sealed key, each hex. */
export interface PayKeyCopyHandedIn {
  readonly seat: string;
  readonly sealed: string;
}

/** One vault's secret sealed to a seat, as the chain holds it: the vault, the seat's leaf and the cells, each hex. */
export interface CopyHandedIn {
  readonly vault: string;
  readonly reader: string;
  readonly parts: readonly string[];
}

/** One company's viewing key wrapped to its seats, as the service holds it, and the company's inbox public key. */
export interface ServedHandedIn {
  readonly accountId: string;
  readonly inboxPublicKey: string;
  readonly wrappedKeys: readonly WrappedKeyHandedIn[];
}

/** A company's viewing key wrapped to one seat's wrapping key, every part hex. */
export interface WrappedKeyHandedIn {
  readonly signerId: string;
  readonly iv: string;
  readonly tag: string;
  readonly body: string;
  readonly ephemeral: string;
}

/** A change to one creation kept in the saved keys: set it aside (kept, reversible), or drop one nothing was signed for. */
export interface TidyAsked {
  readonly record: string;
  readonly what: 'aside' | 'forget';
}

/** The roles of a seat with a leaf on a company's account, which signs on the chain; the founding signer holds one. The
 * one list of these names. */
export const SIGNER_ROLES = Object.freeze(['admin', 'approver', 'initiator'] as const);

/** What a page asks a new company to be founded with: its name and its founding signer's name and role. */
export interface FoundingAsked {
  readonly name: string;
  readonly signer: { readonly name: string; readonly role: (typeof SIGNER_ROLES)[number] };
}

/** Asking this wallet to pay the coin legs of a transaction a page built, from the person's own balance; never the fee,
 * never DUST. All claimed: what leaves is read from the transaction itself. */
export interface BalanceRequest extends Asking {
  readonly kind: 'balance';
  /** The company's label. Claimed; shown. */
  readonly company: CompanyLabel;
  /** The account that carries the label. Claimed; read off the chain before anything is paid. */
  readonly account: AccountAddress;
  /** The contract the transaction calls, canonical lower case. Claimed; checked against the transaction. */
  readonly vault: VaultAddress;
  /** Base64 of a proven transaction that is not yet bound. */
  readonly transaction: string;
}

/** A committee key as it travels on this wire: the tag the ledger names, and thirty-two bytes of lower-case hex. */
export interface CommitteeKeyOnTheWire {
  readonly tag: 'schnorr';
  readonly value: string;
}

/** A committee: its keys in the order the chain holds them, and how many of them must sign a change. */
export interface CommitteeOnTheWire {
  readonly committee: readonly CommitteeKeyOnTheWire[];
  readonly threshold: number;
}

/** One contract whose committee the ask changes. */
export interface CommitteeChangeOfAContract {
  readonly contract: 'account' | 'vault';
  /** The contract's address, canonical lower case. Claimed; shown whole. */
  readonly address: AccountAddress | VaultAddress;
  /** The counter the chain holds for the contract's rules now, in decimal. Claimed; signed over. */
  readonly counter: string;
  /** The committee that holds the contract now, which is the one that signs. Claimed; shown. */
  readonly now: CommitteeOnTheWire;
}

/** Asking this wallet to sign, with its committee key, a hand-over, a change of the super admins or a joining key's
 * signature; the fields tell the press. The wallet builds what it signs from its own chain read. */
export interface CommitteeAsking extends Asking {
  readonly kind: 'committee';
  /** The company's label. It selects the key that signs. */
  readonly company: CompanyLabel;
  /** The account that carries the label. Claimed; read off the chain before anything is signed, and equal to the
   * address of any `account` contract the ask names. */
  readonly account: AccountAddress;
}

/** A hand-over: each contract named brought to the committee `to`, which must be the one holding the account on the chain. */
export interface HandOverRequest extends CommitteeAsking {
  readonly press: 'hand-over';
  /** The committee to install, the same on every contract. */
  readonly to: CommitteeOnTheWire;
  /** Never empty, and no address twice. */
  readonly contracts: readonly CommitteeChangeOfAContract[];
}

/** A change of the super admins as its bytes (`superAdminChangeBytes`) cover it: the committee and threshold before and
 * after, and each contract it moves with its counter, the account first. */
export interface SuperAdminChangeOnTheWire {
  readonly kind: 'super-admins';
  readonly from: {
    readonly committee: readonly { readonly tag: string; readonly value: string }[];
    readonly threshold: number;
  };
  readonly committee: readonly { readonly tag: string; readonly value: string }[];
  readonly threshold: number;
  readonly contracts: readonly ContractMovedOnTheWire[];
}

/** One contract a change of the super admins moves, with its counter when the change was raised. */
export interface ContractMovedOnTheWire {
  readonly contract: 'account' | 'vault';
  readonly address: string;
  readonly counter: string;
}

/** A joining key's own signature over a change's bytes: the key, and the signature's sixty-four bytes in hex. */
export interface JoiningSignatureOnTheWire {
  readonly key: CommitteeKeyOnTheWire;
  readonly signature: string;
}

/** One contract a change of the super admins asks this wallet to sign: one the change names, at its counter on the chain now. */
export interface ContractToSign {
  readonly contract: 'account' | 'vault';
  readonly address: AccountAddress | VaultAddress;
  readonly counter: string;
}

/** A change of the super admins, to be signed on each contract named. `to` is the change's committee, read from it. */
export interface SuperAdminsRequest extends CommitteeAsking {
  readonly press: 'super-admins';
  readonly change: SuperAdminChangeOnTheWire;
  readonly salt: string;
  /** The change's bytes as the page says they are, lower-case hex. Never signed: compared with the bytes rebuilt here. */
  readonly changeBytes: string;
  readonly joined: readonly JoiningSignatureOnTheWire[];
  readonly to: CommitteeOnTheWire;
  readonly contracts: readonly ContractToSign[];
}

/** A joining key's holder asked to sign a change of the super admins with that key. */
export interface CommitteeJoinRequest extends CommitteeAsking {
  readonly press: 'join';
  readonly change: SuperAdminChangeOnTheWire;
  readonly salt: string;
  readonly changeBytes: string;
  readonly to: CommitteeOnTheWire;
}

export type CommitteeRequest = HandOverRequest | SuperAdminsRequest | CommitteeJoinRequest;

/** A super admin's request to the service: the wallet signs, with its committee key for the company, that `user` asks
 * about the company the service records as `record`. */
export interface SuperAdminRequestAsk extends CommitteeAsking {
  readonly press: 'request';
  /** The company as the service's routes name it. */
  readonly record: string;
  /** The person signed in at the service who asks. */
  readonly user: string;
}

/** Everything a page may ask this wallet to sign with its key for a company. */
export type CommitteeAsk = CommitteeRequest | SuperAdminRequestAsk;

/** Asking this wallet to sign one signer's records key for their seat with its committee key, and to say who holds the
 * account now as it reads the chain. The seat is the page's word and is checked. */
export interface RecordsKeyRequest extends Asking {
  readonly kind: 'records-key';
  /** The company's label. It selects the keys. */
  readonly company: CompanyLabel;
  /** The account that carries the label. Claimed; read off the chain before anything is signed. */
  readonly account: AccountAddress;
  /** The seat this person holds on that account, as 64 lower-case hex characters. Claimed; read off the chain. */
  readonly seat: string;
  /** A vault whose secret the page is about to approve. Claimed: the wallet reads who holds it and its account off the
   * chain and hands that back beside the account's seats. */
  readonly vault?: VaultAddress;
  /** Who will hold `vault`'s first secret, shown so the person sees the readers before they sign. A confirmation, not a
   * lock; every name and key is the page's word. */
  readonly firstSecret?: FirstSecretShown;
  /** The key this person's filings are signed with, when the page also asks for their directory entry; the wallet signs
   * the entry in the same press. Claimed: shown and signed, not known. */
  readonly signingKey?: string;
  /** The invitation this person joined by, when the wallet keeps no account for the company yet. Checked against the
   * signature, the chain and the seat's opening; never the service's word. */
  readonly invitedBy?: InvitedBy;
}

/** One reader of a vault's first secret as the page names them: their records key, 64 lower-case hex characters, and
 * the page's name for it when it holds one. */
export interface SecretReaderShown {
  readonly key: string;
  readonly name?: string;
}

/** Every reader of a vault's first secret, one entry per key in the page's order. Shown, not read off the chain, where
 * a proposal names no reader before the secret is set. */
export interface FirstSecretShown {
  readonly readers: readonly SecretReaderShown[];
}

/** The most readers a first secret's ask may name: as many copies as one secret run can seal. */
export const MOST_SECRET_READERS = 1024;

/** The longest name a reader is shown by; a page cuts a longer one to this. */
export const MOST_READER_NAME = 300;

/** The inviting signer as a signed invitation names them: their committee key, the entry their wallet signed, and their
 * own seat's opening, so the invitee can tell that seat was made for that key. */
export interface InvitedBy {
  readonly committeeKey: { readonly tag: 'schnorr'; readonly value: string };
  readonly statement: {
    readonly account: string;
    readonly signingKey: string;
    readonly wrappingKey: string;
    readonly seat: string;
    readonly signature: string;
  };
  readonly opening: {
    readonly publicKey: string;
    readonly scope: string;
    readonly blinding: string;
    readonly walletKey: { readonly tag: 'schnorr'; readonly value: string };
    readonly salt: string;
  };
}

/** One circuit's verifier key, as the second step of a company's creation inserts it. Base64 of the key's file. */
export interface InsertedKeyOnTheWire {
  readonly circuit: string;
  readonly key: string;
}

/** Asking the founding signer's wallet to finish creating a company's account: it reads the unsent deploy itself,
 * builds and signs the update inserting the other circuits, and pins the address. */
export interface CreationRequest extends Asking {
  readonly kind: 'creation';
  /** The label this wallet drew for the company. It selects the key that signs. */
  readonly company: CompanyLabel;
  /** The address of the account the deploy below creates. Claimed; worked out again from the deploy. */
  readonly account: AccountAddress;
  /** The deploy, unsent, as base64. */
  readonly deploy: string;
  /** The keys the second step inserts, one per circuit. */
  readonly insert: readonly InsertedKeyOnTheWire[];
}

/** Asking who holds a company's account now, from this wallet's own chain read: public facts only, nothing signed, so
 * it is answered without a press or an unlocked wallet. */
export interface HoldersRequest extends Asking {
  readonly kind: 'holders';
  /** The company's label. Claimed; the account read must carry it. */
  readonly company: CompanyLabel;
  /** The account that carries the label. Claimed; read off the chain. */
  readonly account: AccountAddress;
  /** Asks whether the founding seat's sealing key and its wrap of the pay key are on the account: a company is created
   * only once both are. */
  readonly foundingSealed?: true;
  /** Entries of the account's map of roles a page asks about before a payroll run: the answer says what the account
   * holds under each. Each 64 hex, at most `MOST_ROLES_ASKED`. */
  readonly roles?: readonly string[];
}

/** The most entries of the account's map of roles one holders ask may ask about. */
export const MOST_ROLES_ASKED = 256;

/** The most payment-record entries one read of the account asks about: two for each person on the largest run. */
export const MOST_ENTRIES_ASKED = 2048;

/** Asking this wallet to make a join code for one company (`join-code.ts`), signed with its committee key at the press.
 * All claimed; a payee's address must be one this wallet receives at. */
export interface JoinCodeRequest extends Asking {
  readonly kind: 'join-code';
  /** The company's label. It selects the key that signs. */
  readonly company: CompanyLabel;
  /** The account that carries the label. Claimed: the wallet reads it off the chain and shows the company's fingerprint
   * before anything is signed; not part of what the code signs. */
  readonly account: AccountAddress;
  /** The id the person signed in to the company's service with. */
  readonly person: string;
  /** The parts to sign; a reader's names no key, which the wallet puts in itself. */
  readonly parts: AskedParts;
}

/** Asking for one wallet's private receiving address and its balances (`addresses-and-balances.ts`), after a press
 * every time. It carries only what every ask carries; the screen picks the wallet. */
export interface AddressesAndBalancesRequest extends Asking {
  readonly kind: 'addresses-and-balances';
}

/** One action a page asks the wallet to run, by its name and the ids and amounts it acts on. */
export interface ActIntent {
  readonly name: ActIntentName;
  /** Each field the action's entry names and the ask gave, as read: a label, an address, a seat, an amount, a record's name or the page's words, never bytes. */
  readonly fields: Readonly<Record<string, string>>;
}

/** Asking this wallet to run one action whole (`act-intents.ts`): it builds every transaction from its own reads and
 * hands each back to send. It carries only the intent, the sealed saved keys and served key. */
export interface ActRequest extends Asking {
  readonly kind: 'act';
  readonly intent: ActIntent;
  readonly hearsProgress: true;
  /** The signed-in person's site identifier, which the saved keys' sealing key is derived from, and the saved keys as
   * the service holds them: both or neither. */
  readonly person?: string;
  readonly keyring?: KeyringHandedIn;
  /** The action's own company's viewing key as the service holds it, wrapped to its seats: one entry at most, and only
   * with the saved keys. Opened at the end only for that company's inbox key. */
  readonly served?: readonly ServedHandedIn[];
}

/** What an application may open this wallet with. */
export type Ask =
  | DisclosureRequest
  | SignInRequest
  | UnlockRequest
  | JoinRequest
  | KeyringRequest
  | BalanceRequest
  | CommitteeAsk
  | RecordsKeyRequest
  | HoldersRequest
  | CreationRequest
  | JoinCodeRequest
  | AddressesAndBalancesRequest
  | ActRequest;

/** The kinds that carry a list of things asked for, so the screen can render rows for either; `parseRequest` still
 * narrows to the disclosure alone. */
export type Wanting = DisclosureRequest | JoinRequest;

export type RequestFailure =
  | 'not-a-request'
  | 'wrong-schema'
  | 'claims-its-own-origin'
  | 'nothing-asked-for'
  | 'malformed-field'
  | 'expired'
  | 'unknown-kind'
  | 'attributes-on-a-sign-in'
  | 'not-a-disclosure'
  /* Its own code, because a refusal that named the wrong kind would be
   * this module telling a requester something untrue about its own message. */
  | 'attributes-on-an-unlock'
  /** The company an unlock names, and the kinds that may not name one; a contract address where a label is asked is
   * refused here. */
  | 'not-a-company-label'
  | 'not-an-account-address'
  | 'company-on-a-disclosure'
  | 'company-on-a-sign-in'
  /** The key an acceptance is sealed to, and the kinds that may not name one, each with its own code so a refusal never
   * misnames a message. */
  | 'not-an-inbox-key'
  /** A message calling itself an invitation that never asks where to pay anybody. */
  | 'not-an-invitation'
  | 'inbox-key-on-a-disclosure'
  | 'inbox-key-on-a-sign-in'
  | 'inbox-key-on-an-unlock'
  | 'company-on-a-join'
  /** A requester asks for a thing and never proposes the answer: one code for the request, one for a single want. */
  | 'proposes-an-address'
  | 'a-want-proposes-a-value'
  /* The person a keyring ask names, the address it says it signed in as, and
   * the two things a keyring ask may not carry. */
  | 'not-a-person'
  | 'not-a-signed-in-address'
  | 'attributes-on-a-keyring'
  | 'inbox-key-on-a-keyring'
  /* A person or a signed-in address on any kind but a keyring ask. One code,
   * and its sentence names the kind it arrived on. */
  | 'keyring-fields-on-another-kind'
  /** A request to balance a transaction: its transaction and vault, what it may not carry, and its fields on another
   * kind. */
  | 'not-a-transaction'
  | 'not-a-vault-address'
  | 'attributes-on-a-balance'
  | 'inbox-key-on-a-balance'
  | 'balance-fields-on-another-kind'
  /** A request to sign a change to a company's committee: the change, what it may not carry, and its fields on another
   * kind. */
  | 'not-a-committee-change'
  | 'attributes-on-a-committee-change'
  | 'inbox-key-on-a-committee-change'
  | 'committee-fields-on-another-kind'
  | 'not-a-seat'
  | 'attributes-on-a-records-key'
  | 'inbox-key-on-a-records-key'
  | 'records-key-fields-on-another-kind'
  /* A holders ask carries a label and an account, and nothing else. */
  | 'more-than-holders'
  /* A request to finish creating a company's account: the deploy and the keys it names, the two things it may not
   * carry, and its own fields arriving on another kind. */
  | 'not-a-creation'
  | 'attributes-on-a-creation'
  | 'inbox-key-on-a-creation'
  | 'creation-fields-on-another-kind'
  /* A request to make a join code: its parts, and anything more than a join code carries. */
  | 'not-a-join-code'
  | 'join-code-fields-on-another-kind'
  /* A request for a wallet's addresses and balances carries nothing of its own, and anything more is refused. */
  | 'more-than-addresses-and-balances'
  /* A request to run an action: an action this wallet does not run, its fields, and anything more than an action carries. */
  | 'unknown-intent'
  | 'not-an-act'
  | 'more-than-an-act'
  | 'act-fields-on-another-kind';

export class RequestError extends Error {
  readonly code: RequestFailure;
  constructor(code: RequestFailure, message: string) {
    super(message);
    this.name = 'RequestError';
    this.code = code;
  }
}
