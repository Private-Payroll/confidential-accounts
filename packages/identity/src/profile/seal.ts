/** What a wallet's kept profile reads as. */
import type { StorageFailure } from '../store/database.js';
import type { FoundRow } from '../store/record-row.js';
import type { Profile } from './model.js';

/** None and one that cannot be read are never the same: the second is told, and nothing is written over it. */
export type Opened =
  | { readonly of: 'none' }
  | { readonly of: 'profile'; readonly profile: Profile }
  | { readonly of: 'unopenable'; readonly code: StorageFailure };

/** Whether a kept value is a profile at all. */
export const isProfile = (kept: unknown): kept is Profile =>
  typeof kept === 'object' &&
  kept !== null &&
  'schema' in kept &&
  kept.schema === 'midnight-identity/profile/v1' &&
  'held' in kept &&
  Array.isArray(kept.held) &&
  'grants' in kept &&
  Array.isArray(kept.grants);

/** Reads the row a profile is kept in. */
export function openedFrom(row: FoundRow | undefined): Opened {
  if (row === undefined) return { of: 'none' };
  if ('why' in row) return { of: 'unopenable', code: row.why.code };
  return isProfile(row.value) ? { of: 'profile', profile: row.value } : { of: 'unopenable', code: 'damaged' };
}
