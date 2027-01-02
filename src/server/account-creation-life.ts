/** Until when a company's recorded creation steps can land, by this service's clock. */
import { canNoLongerLand, deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';

import type { AccountCreationDeps } from './account-creation.js';

/** The reads of a recorded step's time to live, judged by `now`. */
export const creationLife = (deps: Pick<AccountCreationDeps, 'readers'>, now: () => Date) => {
  /** When a recorded transaction can no longer land: the earliest time to live in it. Null when it cannot be read. */
  const expiresAt = async (base64: string): Promise<Date | null> => {
    try {
      const lands = deadlineOf(await deps.readers.proven(new Uint8Array(Buffer.from(base64, 'base64'))));
      return lands === null ? null : new Date(lands);
    } catch {
      /* A step this service cannot read has no deadline to be judged by, so it is never called expired. */
      return null;
    }
  };
  /*
   * A transaction that may still land is never counted as expired, so nobody is told to start again while it could
   * still arrive.
   */
  const ranOut = async (base64: string): Promise<boolean> => {
    const ttl = await expiresAt(base64);
    return ttl !== null && canNoLongerLand(ttl.getTime(), now().getTime());
  };
  return { expiresAt, ranOut };
};
