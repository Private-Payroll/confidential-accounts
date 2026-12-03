/** Which entries of a roster a version filed from this device carries on, and what a refused version's entries bind. */
import { type RosterEntryRefusal, rosterEntryRefusal, type RosterWitnesses } from '../../../src/core/roster-record.js';
import type { Signer } from '../../../src/core/types.js';

/** The refusals no later read can lift: an entry refused for one of them is dropped from every version filed from here. */
const REFUSED_FOR_GOOD: ReadonlySet<RosterEntryRefusal> = new Set<RosterEntryRefusal>([
  'not-their-signing-key',
  'not-their-person',
  'vault-keys-not-theirs',
  'seat-retired'
]);

/** Whether a version filed from here carries `s`: believed here, or refused only for what a later read can lift. */
export const carriedOn = (s: Signer, w: RosterWitnesses): boolean => {
  const why = rosterEntryRefusal(s, w);
  return why === null || !REFUSED_FOR_GOOD.has(why);
};

/** `b` with the vault keys and wallet-signed entry a believed entry of the refused version binds for the same signer; the rest is `b`'s. */
export const boundFrom = (b: Signer, refused: readonly Signer[], w: RosterWitnesses): Signer => {
  const r = refused.find(
    (x) =>
      x.id === b.id &&
      (x.leafCommitment ?? '').toLowerCase() === (b.leafCommitment ?? '').toLowerCase() &&
      x.signingPublicKey.toLowerCase() === b.signingPublicKey.toLowerCase()
  );
  if (r === undefined || rosterEntryRefusal(r, w) !== null) return b;
  const bound: Signer = {
    ...b,
    vaultKeys: r.vaultKeys ?? b.vaultKeys,
    directoryEntry: r.directoryEntry ?? b.directoryEntry
  };
  return rosterEntryRefusal(bound, w) === null ? bound : b;
};
