/** A company's vault secrets changed from this wallet after a removal: a press raises, the upkeep only finishes; the
 * page is told how many vaults ended in each state, never which. */
import type { RotationDoors } from '../../../../packages/web-shared/src/company-key-here.js';
import { vaultSecretsRotatedHere } from '../../../../packages/web-shared/src/vault-secret-rotated-here.js';
import type { Hex } from '../../../../src/core/crypto.js';
import type { CompanyReach } from './company-reach.js';
import type { StepContext } from './definition.js';
import { retiredVaultsKeptHere } from './retired-vaults-here.js';
import { vaultDoorsFor, type VaultDoorsReach } from './vault-doors-here.js';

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
  vaultsNotChanged: changed.filter((v) => v.state === 'not-rotated').length
});

/** True when a vault still owes its change: anything but a vault on its new secret or one that owed nothing. */
export const stillOwed = (changed: VaultsChanged): boolean =>
  changed.some((v) => v.state !== 'rotated' && v.state !== 'not-owed');

/**
 * Changes `o.vault`'s secret, or every adopted vault's and each retired one that may hold money, as `may` allows; the
 * leaver `o.leaf`'s wallet makes nothing. Throws only when the account, retired vaults or this seat's doors are unread.
 */
export async function vaultSecretsChangedHere(
  ctx: StepContext,
  r: CompanyReach,
  reach: VaultDoorsReach,
  rotation: Pick<RotationDoors, 'leaving' | 'admitted' | 'filings'>,
  may: 'raise' | 'finish',
  o: { readonly leaf?: string; readonly vault?: Hex; readonly retired?: readonly Hex[] } = {}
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
    ...(o.leaf === undefined ? {} : { leaf: o.leaf }),
    ...(retired.length === 0 ? {} : { retired })
  });
}
