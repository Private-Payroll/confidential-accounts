/**
 * A vault's name and description, read on a signer's own device. A version the records name and the service withholds,
 * rolls back or changes is said as unread, never shown as a vault with no name. Nothing that moves money reads it.
 */
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import {
  type CompanyRecordKind,
  fromCompanyWire,
  type SealedCompanyRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import { openVaultInfo, VAULT_INFO_KIND, VaultInfoRefused } from 'vaults-core/midnight/vault-info-record.js';

import { CompanyRecordRead } from './company-record-read.js';
import { keysByPurpose } from './keys-by-purpose.js';
import type { RecordsEntered } from './record-entered-here.js';
import { fieldOf } from './sealed-store-answers.js';
import type { FreshJudge, ReadsThroughTheView } from './sealed-store-reach.js';
import { FilingNotBelieved } from './sealed-store-refusals.js';
import type { DirectoryRead } from './vault-page-doors.js';

export { VaultInfoRefused };

/** The company's records, as this device reads and files them through the one check. */
export interface VaultInfoRecords {
  get(kind: CompanyRecordKind, id: string): Promise<SealedCompanyRecord | null>;
  put(rec: SealedCompanyRecord): Promise<void>;
  /** The newest version as the service gives it, NOT checked: only to find one this seat signed whose entry was lost. */
  served(kind: CompanyRecordKind, id: string): Promise<SealedCompanyRecord | null>;
}

/** What reading and filing a vault's name needs from this device. */
export interface VaultInfoDoors {
  readonly accountId: string;
  /** The company's keys this seat holds: a version is opened with the key of its epoch, filed under the key in force. */
  readonly companyKeys: KeysHeld;
  /** This seat's filing key: who this seat is in the directory, and what signs a version it files. */
  readonly signingSecret: Hex;
  readonly directory: DirectoryRead;
  readonly records: VaultInfoRecords;
  readonly entered: RecordsEntered;
}

/**
 * A vault's name as read here: `none` when the company's records name no version; `unread` when one exists and could not
 * be believed or opened, with that version when it is known, which an admin files over.
 */
export type VaultInfoRead =
  | { readonly state: 'named'; readonly name: string; readonly description: string; readonly version: number }
  | { readonly state: 'none' }
  | { readonly state: 'unread'; readonly why: string; readonly version: number | null };

const VAULT = /^[0-9a-f]{64}$/u;
/** A refusal in the words it was thrown with: the error's message, or what was thrown when it carries none. */
export const said = messageOf;

/** The same words without their closing full stop, for quoting inside a sentence that goes on after them. */
export const saidWithoutStop = (e: unknown): string => said(e).replace(/\.\s*$/u, '');

/** An address or identity on the chain in lower case, the one case it is compared in. */
export const lowerHex = (h: string): Hex => String(h).toLowerCase();

export const vaultOf = (vault: string): Hex => {
  const v = String(vault).toLowerCase();
  if (!VAULT.test(v))
    throw new VaultInfoRefused("A vault's name is read and filed under the vault's address, and this is not one.");
  return v;
};

/** Reads `vault`'s name and description through the one check. Never throws for a record it cannot believe: it says so. */
export async function vaultInfoHere(
  doors: Pick<VaultInfoDoors, 'companyKeys' | 'records'>,
  vault: string
): Promise<VaultInfoRead> {
  const id = vaultOf(vault);
  let rec: SealedCompanyRecord | null;
  try {
    rec = await doors.records.get(VAULT_INFO_KIND, id);
  } catch (e) {
    return { state: 'unread', why: said(e), version: e instanceof FilingNotBelieved ? e.version : null };
  }
  if (rec === null) return { state: 'none' };
  try {
    return {
      state: 'named',
      ...openVaultInfo(rec, keysByPurpose(doors.companyKeys).at(rec.keyEpoch)),
      version: rec.version
    };
  } catch (e) {
    return { state: 'unread', why: said(e), version: rec.version };
  }
}

/** A vault's name read and filed through `store`, with the version served read beside it, unchecked. */
export const vaultInfoRecordsOver = (
  store: Pick<CompanyRecordRead, 'get' | 'put'>,
  accountId: string,
  reach: ReadsThroughTheView
): VaultInfoRecords => ({
  get: (kind, id) => store.get(kind, id),
  put: (rec) => store.put(rec),
  served: async (kind, id) => {
    const filed = fieldOf(await reach.companyRecord({ kind, id }), 'filed') ?? null;
    return filed === null ? null : fromCompanyWire(filed, { company: accountId, kind, id }).sealed;
  }
});

/**
 * The company's records as a device reads a vault's name: through the one check (`judge`), holding no key, so filing is
 * refused. The records a seat files a name through are `vaultInfoRecordsFor`'s (vault-info-records-filed.ts).
 */
export const vaultInfoRecordsRead = (
  accountId: string,
  judge: FreshJudge,
  reach: ReadsThroughTheView
): VaultInfoRecords => vaultInfoRecordsOver(new CompanyRecordRead(accountId, reach, judge), accountId, reach);
