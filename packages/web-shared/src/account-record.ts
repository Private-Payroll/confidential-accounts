/** The record of the account one call is handed: the fields it answers, and a named refusal for every other it reads. */
import type { AccountPrivateState } from '../../../contracts/src/witnesses.js';
import { FOUNDING_KEY_EPOCH } from '../../../src/core/founding-state.js';
import { SIGNER_ONLY_FIELDS } from '../../../src/midnight/what-a-device-may-persist.js';
import type { ACCOUNT_FIELDS } from './governed-call-refusals.js';

/** A field of the account's record that one call is either handed or refuses. */
type AccountField = (typeof ACCOUNT_FIELDS)[number];

/** Every field of the account's record, keyed by the type's own, so one the type gains and this lacks fails the typecheck. */
const EVERY_ACCOUNT_FIELD = {
  ...SIGNER_ONLY_FIELDS,
  invite: true,
  runOpenings: true,
  assetBlinding: true,
  assetId: true,
  proposalSalt: true,
  changeAmount: true,
  changeBatchDigest: true,
  pinnedPath: true,
  pinAnyLeaf: true,
  policy: true,
  periodSpent: true,
  legTaken: true,
  payKeys: true,
  totalBlinding: true
} as const satisfies { readonly [F in keyof AccountPrivateState]-?: true };

/** A field of the account's record that a record may leave absent. */
type OptionalAccountField = {
  [F in keyof AccountPrivateState]-?: undefined extends AccountPrivateState[F] ? F : never;
}[keyof AccountPrivateState];

/** The optional fields a signer's call reads as absent when it is not handed them. */
export const ABSENT_FROM_A_SIGNERS_CALL = [
  'rights',
  'invite',
  'runOpenings',
  'pinAnyLeaf',
  'policy',
  'periodSpent',
  'legTaken',
  'payKeys',
  'totalBlinding'
] as const satisfies readonly OptionalAccountField[];

const isAccountField = (k: string): k is keyof AccountPrivateState => Object.hasOwn(EVERY_ACCOUNT_FIELD, k);

/** Makes each field of the account's record that `record` does not answer, but those in `absent`, throw what `refusal`
 * makes when read; such a field is left out of every copy. */
function refuseWhatIsNotAnswered(
  record: Partial<AccountPrivateState>,
  absent: readonly OptionalAccountField[],
  refusal: (field: keyof AccountPrivateState) => Error
): asserts record is AccountPrivateState {
  const answered = new Set(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([field]) => field)
  );
  for (const field of Object.keys(EVERY_ACCOUNT_FIELD).filter(isAccountField)) {
    if (answered.has(field) || absent.some((f) => f === field)) continue;
    Object.defineProperty(record, field, {
      enumerable: false,
      get: () => {
        throw refusal(field);
      }
    });
  }
}

/**
 * A record of the account holding `answers`; every other field throws what `refusal` makes for it when read, and is left
 * out of every copy, but those in `absent`, which read as absent.
 */
export const recordAnswering = (
  answers: Partial<AccountPrivateState>,
  refusal: (field: keyof AccountPrivateState) => Error,
  absent: readonly OptionalAccountField[] = []
): AccountPrivateState => {
  const record = { ...answers };
  refuseWhatIsNotAnswered(record, absent, refusal);
  return record;
};

/**
 * The record one call is handed: the signer's three, no pinned path, and each field `answers` holds; reading any other
 * field of the account's own throws what `refusal` makes for it, and a copy never reads it.
 */
export const signersRecord = (
  signer: Pick<AccountPrivateState, 'secretKey' | 'blinding' | 'scope'>,
  answers: Partial<Pick<AccountPrivateState, AccountField>>,
  refusal: (field: keyof AccountPrivateState) => Error
): AccountPrivateState =>
  recordAnswering({ ...signer, pinnedPath: null, ...answers }, refusal, ABSENT_FROM_A_SIGNERS_CALL);

/** The pay keys a record holds when the call needs only the key the company was founded with, keyed as the contract asks. */
export const payKeysAtFounding = (key: Uint8Array): NonNullable<AccountPrivateState['payKeys']> => ({
  [String(FOUNDING_KEY_EPOCH)]: key
});
