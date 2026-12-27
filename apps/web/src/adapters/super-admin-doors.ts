import { superAdminOnPage } from 'vaults-web-shared/asks-on-page.js';
import type { SuperAdminSignature } from 'vaults-web-shared/proposal-file.js';
import type { SuperAdminAsks } from 'vaults-web-shared/records-source.js';
import { type SuperAdminCompany, superAdminSigned, superAdminWallet } from 'vaults-web-shared/super-admin-ask.js';
import type { SuperAdminDoors } from 'vaults-web-shared/super-admin-change.js';
import type { KeptChange, SuperAdminService } from 'vaults-web-shared/super-admins-on-the-service.js';

import { ACCOUNT_ORIGIN } from './session.js';
import { theVaultBuilder } from './vault-builder.js';

/* A super admin's doors on this page. What it reads of the chain is for showing only: the wallet reads the chain again
 * before it signs or sends, and every runtime read and signature check is asked of the vault worker. */

/** A company as the page reaches it for its super admins: named by a link, or chosen by a signer of it. */
export interface SuperAdminReach {
  readonly company: SuperAdminCompany;
  /** True once the person acts with their wallet's key for the company, as a link always does: every call then carries their signed request. */
  readonly asSuperAdmin: boolean;
}

/** The headers a call carries: a signer reads as a member; anyone acting, or reading with their key, carries the signed request. */
const headersFor = async (reach: SuperAdminReach, acting: boolean): Promise<Record<string, string>> =>
  reach.asSuperAdmin || acting ? (await superAdminSigned(reach.company, ACCOUNT_ORIGIN)).headers : {};

/** The super admins' asks of the company, over the page's service transport (each carries the headers it is given) and the person's wallet. */
const asksOf = (reach: SuperAdminReach): SuperAdminAsks => superAdminOnPage(reach.company.accountId, ACCOUNT_ORIGIN);

/** The signatures the service keeps for the company's change, read with the headers a read carries. */
const keptFor = async (reach: SuperAdminReach): Promise<{ changes?: unknown; signatures?: unknown }> => {
  const got = await asksOf(reach).kept(await headersFor(reach, false));
  return typeof got === 'object' && got !== null ? got : {};
};

/** The service as a super admin's device reaches it for a change it keeps. */
export const superAdminService = (reach: SuperAdminReach): SuperAdminService => ({
  raise: async (body) => asksOf(reach).raise(body, await headersFor(reach, true)),
  join: async (body) => {
    const { join } = asksOf(reach);
    return join(body, await headersFor(reach, true));
  },
  kept: async () => {
    const got = await keptFor(reach);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each change is checked against the chain before use
    return Array.isArray(got.changes) ? (got.changes as KeptChange[]) : [];
  },
  keepSignatures: async (body) =>
    asksOf(reach).keep(
      {
        to: { committee: body.to.committee.map((k) => ({ tag: k.tag, value: k.value })), threshold: body.to.threshold },
        signatures: body.signatures.map((s) => ({
          address: s.address,
          counter: s.counter,
          index: s.index,
          signature: { tag: s.signature.tag, value: s.signature.value }
        }))
      },
      await headersFor(reach, true)
    )
});

/** The doors a change is raised, joined and approved with, the chain read through the indexer the person's own wallet names.
 * Null when the wallet named no indexer, or the vault worker here offers no super admins' reads. */
export async function superAdminDoorsFor(reach: SuperAdminReach): Promise<SuperAdminDoors | null> {
  const indexer = await asksOf(reach).indexer({ company: reach.company.label, account: reach.company.account });
  if (indexer === null) return null;
  const worker = (await theVaultBuilder()).superAdmins;
  if (worker === undefined) return null;
  return {
    chain: worker.reads(indexer),
    ledger: worker.ledger,
    createdByTheCompany: [],
    seats: [],
    wallet: superAdminWallet(reach.company, ACCOUNT_ORIGIN),
    service: {
      collected: async () => {
        const got = await keptFor(reach);
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each signature is checked before it counts
        return Array.isArray(got.signatures) ? (got.signatures as SuperAdminSignature[]) : [];
      }
    }
  };
}
