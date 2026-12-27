/** What is kept of a company this person is creating on a chain until its creation is finished, and its reads and writes. */
import { FOUNDING_REQUEST_KEPT } from 'vaults-core/core/founding-request.js';
import { z } from 'zod';

import type { Keyring } from './keyring-blob.js';
import { accountAddress, companyLabel, taggedKey } from './keyring-entry-readers.js';

const schnorrKey = z.object({ tag: z.literal('schnorr'), value: z.string() });

const builtAt = z.number().optional();

export const savedCreation = z.object({
  accountId: z.string(),
  /** Every later write of it is refused when somebody else is signed in; absent on one kept before it was recorded. */
  person: z.string().optional(),
  label: companyLabel,
  foundingKey: schnorrKey,
  /** The request that made the company, exactly as sent: sent again, it is the same company. */
  request: FOUNDING_REQUEST_KEPT,
  made: z.boolean(),
  /** Its time to live runs from `builtAt`, taken before the step was built. */
  deploy: z
    .object({
      account: accountAddress,
      tx: z.string(),
      builtAt
    })
    .nullable(),
  /** One signed maintenance update per later step of the creation, in step order. */
  signed: z
    .array(z.object({ tx: z.string(), signature: taggedKey, builtAt }))
    .min(1)
    .nullable(),
  recorded: z.boolean(),
  /** The service refused a step for the life it had left, so what is kept is built again before it is next sent. */
  mustBeBuiltAgain: z.literal(true).optional(),
  /** Started again after its deploy was signed or sent: kept, not listed as being finished, taken up if its account turns up. */
  setAside: z.literal(true).optional(),
  /** The account its deploy makes, kept once it is set aside in place of its transactions, which this build makes again. */
  account: accountAddress.optional()
});

/** A company being created, kept with the person's saved keys so a reload or another browser carries on from there. */
export type SavedCreation = z.infer<typeof savedCreation>;

/** The account a creation's deploy makes, or null before the wallet built one. */
export const accountOfCreation = (c: SavedCreation) => c.deploy?.account ?? c.account ?? null;

/** A creation set aside: its keys, its label and its account kept, and its built transactions let go. */
export function asSetAside(c: SavedCreation): SavedCreation {
  const { mustBeBuiltAgain: _again, ...kept } = c;
  const account = accountOfCreation(c);
  return { ...kept, ...(account === null ? {} : { account }), deploy: null, signed: null, setAside: true };
}

const howFarOn = (c: SavedCreation): number =>
  (c.recorded ? 4 : 0) + (c.signed !== null ? 2 : 0) + (c.deploy !== null ? 1 : 0);

/** Folds `creationsSetAside` into `creations`, each set aside as this build keeps one, or the one further on when a company is in
 * both; one whose creation did not read stays set aside, so nothing is written over what was kept unread. */
export function creationsInOneRecord(k: Keyring, unread: readonly string[] = []): Keyring {
  const { creationsSetAside, ...rest } = k;
  const full = Object.values(rest.creations ?? {}).some((c) => c.setAside === true && c.deploy !== null);
  if (creationsSetAside === undefined && !full) return k;
  const creations: Record<string, SavedCreation> = Object.fromEntries(
    Object.entries(rest.creations ?? {}).map(([id, c]) => [id, c.setAside === true ? asSetAside(c) : c])
  );
  const still: Record<string, SavedCreation> = {};
  for (const [id, aside] of Object.entries(creationsSetAside ?? {})) {
    const active = creations[id];
    if (unread.includes(id)) still[id] = aside;
    else if (active === undefined) creations[id] = asSetAside(aside);
    else if (howFarOn(aside) > howFarOn(active)) {
      const { setAside: _flag, ...asActive } = aside;
      creations[id] = asActive;
    }
  }
  return { ...rest, creations, ...(Object.keys(still).length === 0 ? {} : { creationsSetAside: still }) };
}

/** A company this person is creating, kept in their saved keys, unless it was set aside. */
export function creationIn(k: Keyring, accountId: string): SavedCreation | undefined {
  const c = k.creations?.[accountId];
  return c !== undefined && c.setAside !== true ? c : undefined;
}

/** The keyring with this creation kept under its company, replacing whatever was kept there. */
export function withCreation(k: Keyring, c: SavedCreation): Keyring {
  return { ...k, creations: { ...(k.creations ?? {}), [c.accountId]: c } };
}

/** The keyring with nothing kept of a creation under this company. */
export function withoutCreation(k: Keyring, accountId: string): Keyring {
  const { [accountId]: _done, ...rest } = k.creations ?? {};
  return { ...k, creations: rest };
}
