/** Which fields of the record a governed call runs against may be written to a store, and which must never be. */
import type { AccountPrivateState } from '../../contracts/src/witnesses.js';

/** One signer's own material: it lives once, in their encrypted keyring, and is composed into the record in memory. */
export type SignerOnlyField = Extract<keyof AccountPrivateState, 'secretKey' | 'blinding' | 'scope' | 'rights'>;

/** The two that make a witness answer with a membership path it was handed rather than one it read from the tree. */
export type ForgedPathField = Extract<keyof AccountPrivateState, 'pinnedPath' | 'pinAnyLeaf'>;

/** The company's pay keys: every signer reads them from the company's sealed state into memory for one call. */
export type CompanySecretField = Extract<keyof AccountPrivateState, 'payKeys'>;

/** Everything a device may hold in memory and must never write down. */
export type NeverPersistedField = SignerOnlyField | ForgedPathField | CompanySecretField;

/** Each field that must never be written down, with the reason a refusal gives for it. */
export const NEVER_PERSISTED_FIELDS: Record<NeverPersistedField, string> = {
  /* The SDK writes a call's record back to its store after every successful call, so a field left in it is copied. */
  secretKey: "the signer's own material, which lives only in their keyring",
  blinding: "the signer's own material, which lives only in their keyring",
  scope: "the signer's own material, which lives only in their keyring",
  rights: "the signer's own material, which lives only in their keyring",
  pinnedPath: 'a membership path that stops verifying when the signer tree moves',
  pinAnyLeaf: 'a membership path that stops verifying when the signer tree moves',
  payKeys: "the company's pay key, which lives only sealed in the company's own state"
};

/** Which of those are one signer's own material, for a refusal that says so. */
export const SIGNER_ONLY_FIELDS: Record<SignerOnlyField, true> = {
  secretKey: true,
  blinding: true,
  scope: true,
  rights: true
};

/** The record as it may be written down: the account's half and nothing else. */
export type PersistableAccountHalf = Omit<AccountPrivateState, NeverPersistedField>;

const isNeverPersisted = (name: string): name is NeverPersistedField =>
  Object.prototype.hasOwnProperty.call(NEVER_PERSISTED_FIELDS, name);
const isSignerOnly = (name: string): name is SignerOnlyField =>
  Object.prototype.hasOwnProperty.call(SIGNER_ONLY_FIELDS, name);
const ALL = Object.keys(NEVER_PERSISTED_FIELDS).filter(isNeverPersisted);
const SECRETS = Object.keys(SIGNER_ONLY_FIELDS).filter(isSignerOnly);

/* Presence, not truthiness: a field present and empty or undefined is still a field a store was handed. */
const present = <K extends string>(record: unknown, names: readonly K[]): K[] => {
  if (record === null || typeof record !== 'object') return [];
  return names.filter((name) => Object.prototype.hasOwnProperty.call(record, name));
};

/** Which of the signer's own fields a record still carries, in the order they are declared. */
export const signerSecretsIn = (record: unknown): SignerOnlyField[] => present(record, SECRETS);

/** Which of the fields that must never be written down a record still carries. */
export const neverPersistedFieldsIn = (record: unknown): NeverPersistedField[] => present(record, ALL);

/**
 * The record with everything that must not be written down removed, as a new object.
 * @param record the record a circuit may still be reading, which is left untouched.
 */
export const persistableAccountHalf = <T extends object>(record: T): Omit<T, NeverPersistedField> => {
  const kept = { ...record };
  for (const name of ALL) Reflect.deleteProperty(kept, name);
  return kept;
};

/**
 * Refuses a record that still carries a field that must never be written down, naming each with its reason.
 * @param where what the caller was about to write, in the reader's own terms.
 * @throws Error naming every such field the record carries.
 */
export const refuseToPersistWhatMustNotBeStored = (record: unknown, where: string): void => {
  const carried = neverPersistedFieldsIn(record);
  if (carried.length === 0) return;
  const named = carried.map((name) => `${name} (${NEVER_PERSISTED_FIELDS[name]})`).join(', ');
  throw new Error(
    `${where} was about to write something to storage that must not have a second copy there: ` +
      `${named}. Write the account half instead, with persistableAccountHalf().`
  );
};
