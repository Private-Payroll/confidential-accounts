import { VAULT, type VaultRow, type VaultStanding } from './company-rows.js';
import { vaultListOf } from './company-vaults-read.js';
import type { PageView } from './filing-judge.js';
import { sealedIn } from './filing-judge.js';
import { keyringFor } from './keyring-person.js';
import { wasRead } from './reads.js';

/* The vaults a company's account has adopted, as the person's own wallet reads them, for what only needs to know which
 * there are: the setup steps, and creating a vault. A retired vault is not one of them. */

/** The standings of a vault the chain shows the company's super admins holding. Whether money can go in is another matter,
 * said by its standing. */
const HANDED_OVER: ReadonlySet<VaultStanding> = new Set([VAULT.held, VAULT.noRecord]);

/** Whether `vault` was handed over when it was created. */
export const wasHandedOver = (vault: Pick<VaultRow, 'standing'>): boolean => HANDED_OVER.has(vault.standing);

/** The company `companyId`'s vaults, for the person `personId`, read through the view this page has open of it, or null when they could not be read. */
export async function readVaultRows(personId: string, view: PageView): Promise<readonly VaultRow[] | null> {
  try {
    if (!(await keyringFor(personId))) return null;
    const list = await vaultListOf(view, await sealedIn(view));
    return wasRead(list) ? list.value.filter((v) => v.retired !== true) : null;
  } catch {
    return null;
  }
}
