/**
 * Changes the secrets of a company's vaults from this wallet, where a change is owed or asked for. A person's press may
 * raise a change; the upkeep only finishes one. The page is told how many vaults ended in each state, never which.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { RotationDoors } from 'vaults-web-shared/company-key-here.js';
import { MINUTES_FOR_ONE_CALL } from 'vaults-web-shared/minutes-for-one-call.js';
import { vaultSecretsRotatedHere } from 'vaults-web-shared/vault-secret-rotated-here.js';

import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { retiredVaultsKeptHere } from './retired-vaults-here.js';
import { vaultDoorsFor, type VaultDoorsReach } from './vault-doors-here.js';

/**
 * The time allowed for one transaction of a change, the time kept back for the rest of the action, and the most a
 * change waits to have left. With many signers it takes longer, so the next action writes the last copies.
 */
const ONE_CALL_MS = MINUTES_FOR_ONE_CALL * 60_000;
const KEPT_BACK_MS = 5 * 60_000;
const MOST_WAITED_FOR_MS = 22 * 60_000;

/** Whether the action has time to set a secret and write its copies, so no vault is left unable to pay between two actions. */
const timeForIn =
  (ctx: StepContext) =>
  (readers: number): boolean =>
    ctx.timeLeft === undefined ||
    ctx.timeLeft() >= Math.min((readers + 1) * ONE_CALL_MS + KEPT_BACK_MS, MOST_WAITED_FOR_MS);

/** What happened to each vault. */
export type VaultsChanged = Awaited<ReturnType<typeof vaultSecretsRotatedHere>>;

/** How many vaults ended in each state, as the page is told it. */
export interface VaultsChangedTold {
  readonly vaultsRotated: number;
  readonly vaultsAwaiting: number;
  readonly vaultsOwed: number;
  readonly vaultsWaiting: number;
  readonly vaultsNotChanged: number;
}

/** Counts each vault's state: a vault that owed nothing is not counted, and one whose change failed is never counted as waiting. */
export const toldOf = (changed: VaultsChanged): VaultsChangedTold => ({
  vaultsRotated: changed.filter((v) => v.state === 'rotated').length,
  vaultsAwaiting: changed.filter((v) => v.state === 'awaiting-approvals').length,
  vaultsOwed: changed.filter((v) => v.state === 'owed').length,
  vaultsWaiting: changed.filter((v) => v.state === 'waits' || v.state === 'not-this-seat').length,
  vaultsNotChanged: changed.filter((v) => v.state === 'not-rotated' || v.state === 'already-open').length
});

/** How a change of vault secrets ended, where a vault is still owed one: `needs-approvals` when that is all any waits for. */
export const endOfTheChange = (told: VaultsChangedTold): 'needs-approvals' | 'not-finished' | null => {
  if (told.vaultsOwed + told.vaultsWaiting + told.vaultsNotChanged > 0) return 'not-finished';
  return told.vaultsAwaiting > 0 ? 'needs-approvals' : null;
};

/** True when a vault still owes its change: anything but a vault on its new secret or one that owed nothing. */
export const stillOwed = (changed: VaultsChanged): boolean => endOfTheChange(toldOf(changed)) !== null;

/**
 * Changes `o.vault`'s secret, or every adopted vault's and each retired one that may hold money, as `may` allows; the
 * leaver `o.leaf`'s wallet makes nothing, and with `o.asked` a vault that owes nothing gets a new secret too. Throws only when the account, retired vaults or this seat's doors are unread.
 */
export async function vaultSecretsChangedHere(
  ctx: StepContext,
  r: CompanyReach,
  reach: VaultDoorsReach,
  rotation: Pick<RotationDoors, 'leaving' | 'admitted' | 'filings'>,
  may: 'raise' | 'finish',
  o: { readonly leaf?: string; readonly vault?: Hex; readonly retired?: readonly Hex[]; readonly asked?: boolean } = {}
): Promise<VaultsChanged> {
  const base = vaultDoorsFor(ctx, r, reach);
  const adopted = (await r.holders()).adoptedVaults.map((v) => v.toLowerCase() as Hex);
  const asked = o.vault === undefined ? undefined : (o.vault.toLowerCase() as Hex);
  /*
   * The retired vaults whose secret is kept, as the caller read them (`o.retired`), or read here only when one may be
   * changed: every vault asked, or one named that the account does not hold.
   */
  const retired =
    o.retired ?? (asked !== undefined && adopted.includes(asked) ? [] : await retiredVaultsKeptHere(r, base));
  const vaults = asked !== undefined ? [asked] : [...adopted, ...retired];
  if (vaults.length === 0) return [];
  const doors = {
    ...base,
    leaving: rotation.leaving,
    filings: rotation.filings,
    ...(rotation.admitted === undefined ? {} : { admitted: rotation.admitted }),
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster)
  };
  return vaultSecretsRotatedHere(doors, vaults, may, {
    ...(may === 'finish' || o.asked === true ? { timeFor: timeForIn(ctx) } : {}),
    ...(o.asked === true ? { asked: true } : {}),
    ...(o.leaf === undefined ? {} : { leaf: o.leaf }),
    ...(retired.length === 0 ? {} : { retired })
  });
}
