/**
 * A company's state as a record its founding signer signed: the asset blinding and first pay key a run is rebuilt from.
 * A device believes it only from the seat the deploy seated; a company with no such record is refused with the sentence below.
 */
import {
  type SealedCompanyRecord,
  signCompanyFiling,
  verifiedCompanyFiler,
  whyThisIsNotACompanyRecord
} from '../midnight/sealed-record-wire.js';
import { type Hex, parseCanonical, unseal } from './crypto.js';
import type { SealedStateAt } from './ledger.js';
import type { ShieldedState, StateBlinding } from './types.js';

/** The key epoch a company is founded at. */
export const FOUNDING_KEY_EPOCH = 0;

/** The id a company's state record is filed under: the key epoch it is sealed under. */
export const stateRecordId = (keyEpoch: number): string => String(keyEpoch);

/** Said, word for word, wherever a company has no state record its founding signer signed. */
export const CREATED_BEFORE_SIGNED_STATE =
  'This company was created before its state was kept as a record signed by ' +
  'its founding signer, so this device cannot check what it pays. Nothing was approved or sent. Create the company ' +
  'again to pay from it.';

/** The first state, as the founding signer's device files it: version 1 at the founding epoch, signed by its seat. */
export const signedFoundingState = (
  company: string,
  sealed: SealedStateAt,
  signingSecret: Hex
): SealedCompanyRecord => {
  if (sealed.keyEpoch !== FOUNDING_KEY_EPOCH) {
    throw new Error(
      `a company is founded at key epoch ${FOUNDING_KEY_EPOCH}, and this state is sealed at ${sealed.keyEpoch}.`
    );
  }
  return signCompanyFiling(
    {
      company,
      kind: 'state',
      id: stateRecordId(sealed.keyEpoch),
      version: 1,
      keyEpoch: sealed.keyEpoch,
      sealed: sealed.sealed,
      wrapped: []
    },
    signingSecret
  );
};

/**
 * Why `rec` is not this company's first state signed by the seat with
 * `foundingSigningKey`, or null when it is.
 */
export const foundingStateRefusal = (rec: unknown, company: string, foundingSigningKey: string): string | null => {
  const shape = whyThisIsNotACompanyRecord(rec, { company, kind: 'state', id: stateRecordId(FOUNDING_KEY_EPOCH) });
  if (shape !== null) return shape;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the shape was checked just above.
  const r = rec as SealedCompanyRecord;
  if (r.version !== 1) return "it is not the first version of the company's state";
  if (r.keyEpoch !== FOUNDING_KEY_EPOCH) return 'it is not sealed at the epoch a company is founded at';
  const filer = verifiedCompanyFiler(r);
  if (filer === null) return 'it is not signed, or its signature does not cover it';
  if (filer.toLowerCase() !== String(foundingSigningKey).toLowerCase())
    return "it is signed by a seat other than the founding signer's";
  return null;
};

/** The state and its blinding, opened from a state record with the viewing key of its epoch. */
export const openStateRecord = (
  rec: Pick<SealedCompanyRecord, 'sealed'>,
  viewingKey: Hex
): { state: ShieldedState; blinding: StateBlinding } => {
  const parsed = parseCanonical<{ state: ShieldedState; blinding: StateBlinding }>(unseal(rec.sealed, viewingKey));
  return { state: parsed.state, blinding: parsed.blinding };
};
