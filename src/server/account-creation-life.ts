/** How much life a company's recorded creation steps have left to land, by this service's clock. */
import { A_STEP_MAY_BE_REPLACED_BELOW_MS, A_STEP_NEEDS_LEFT_MS } from 'vaults-core/midnight/intent-lifetime.js';

import type { AccountCreationDeps } from './account-creation.js';

const EXPIRY_MARGIN_MS = 5 * 60_000;

/** The reads of a recorded step's time to live, judged by `now`, and what a refusal for its time carries. */
export const creationLife = (deps: Pick<AccountCreationDeps, 'readers'>, now: () => Date) => {
  /** When a recorded transaction can no longer land: its one intent's time to live. Null when it cannot be read. */
  const expiresAt = async (base64: string): Promise<Date | null> => {
    try {
      const tx = await deps.readers.proven(new Uint8Array(Buffer.from(base64, 'base64')));
      const intents: unknown[] =
        typeof tx === 'object' && tx !== null && 'intents' in tx && tx.intents instanceof Map
          ? [...tx.intents.values()]
          : [];
      const first = intents.length === 1 ? intents[0] : undefined;
      const ttl = typeof first === 'object' && first !== null && 'ttl' in first ? first.ttl : undefined;
      return ttl instanceof Date ? ttl : null;
    } catch {
      /* A step this service cannot read has no time to live to judge it by, so it is never called run out. */
      return null;
    }
  };
  /* A transaction that may still land is never counted as one that cannot, so nothing is carried again while the first could arrive. */
  const ranOut = async (base64: string): Promise<boolean> => {
    const ttl = await expiresAt(base64);
    return ttl !== null && now().getTime() > ttl.getTime() + EXPIRY_MARGIN_MS;
  };
  /*
   * Too little life left to be sent: the node refuses a lapsed transaction, and this service waits for its lane and the fee
   * payer first, so nothing under `A_STEP_NEEDS_LEFT_MS` is recorded or sent; the device builds it again.
   */
  const lifeLeftIsBelow = async (base64: string, ms: number): Promise<boolean> => {
    const ttl = await expiresAt(base64);
    return ttl !== null && now().getTime() + ms > ttl.getTime();
  };
  const cannotBeSent = (base64: string): Promise<boolean> => lifeLeftIsBelow(base64, A_STEP_NEEDS_LEFT_MS);
  /** Where a step built again may take the place of the one recorded: a little further out than where that one is refused. */
  const mayBeReplaced = (base64: string): Promise<boolean> => lifeLeftIsBelow(base64, A_STEP_MAY_BE_REPLACED_BELOW_MS);
  /* Told with a refusal for time, with this service's clock, so a device whose own clock is slow can build again by this one. */
  const forTime = (extra: Record<string, unknown>) => ({
    nothingWasSent: true,
    runsOutSoon: true,
    now: now().toISOString(),
    ...extra
  });
  return { ranOut, cannotBeSent, mayBeReplaced, forTime };
};
