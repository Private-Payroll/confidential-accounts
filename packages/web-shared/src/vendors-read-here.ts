/** A company's vendors, read on this device with no seat secret: every version opened here and believed only when a
 * believed seat filed it as its maker. Admitting or changing one signs with a seat's key, in the wallet. */
import { readAddressClaim, typedAddressIsShielded } from 'midnight-identity/profile/address-claim';
import type { KeysHeld } from 'vaults-core/core/company-key.js';
import { madeByRefusal, whyVendorNotPayable } from 'vaults-core/core/person-record.js';
import { openVendor, type VendorRecord, vendorVersionsRefusal } from 'vaults-core/core/vendor-record.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  fromCompanyWire,
  type SealedCompanyRecord,
  verifiedCompanyFiler
} from 'vaults-core/midnight/sealed-record-wire.js';
import { companyRecordKey } from 'vaults-core/midnight/seat-directory.js';

import { type InvitingCompany, isRecord } from './invitation-refusals.js';
import { keysByPurpose } from './keys-by-purpose.js';
import {
  claimFor,
  type ClaimRefusal,
  everyVersionAsked,
  type ListsReach,
  versionsAskedTogether
} from './people-read-here.js';
import { type DirectoryRead, judgeIn, kindAsked, namedHere } from './vault-page-doors.js';

/** One vendor as this device read them: the newest version of their entry, and its version number. */
export interface VendorHere {
  readonly vendor: VendorRecord;
  readonly version: number;
  /** Whether a hand-over waits to be admitted; set only when the read asked and the vendor is pending with no code. */
  readonly handedOver?: boolean;
}

/** The vendors as this device read them: those it believes and would pay, those it does not believe, and those active and not payable, with why. */
export interface VendorsHere {
  readonly vendors: readonly VendorHere[];
  readonly notBelieved: readonly string[];
  readonly notPayable: readonly { readonly here: VendorHere; readonly why: string }[];
}

/** What reading the company's vendors needs of a device, and no more; a seat's device passes itself. */
interface VendorsReadWith {
  readonly company: Pick<InvitingCompany, 'id' | 'label' | 'viewingKey'>;
  readonly directory: DirectoryRead;
  readonly network: NetworkName;
  readonly claimRefusal: ClaimRefusal;
}
type VendorsReader = VendorsReadWith & ListsReach;

/** Every version of the vendor `id` the service gives, oldest first, each read as the record it says it is. */
async function versionsOf(d: VendorsReader, id: string): Promise<SealedCompanyRecord[]> {
  const b = await everyVersionAsked(d, 'vendor', id);
  if (!Array.isArray(b.versions)) throw new Error("the service did not send the vendor's versions");
  return b.versions.map((w) => fromCompanyWire(w, { company: d.company.id, kind: 'vendor', id }).sealed);
}

/** Every version of a vendor opened here, oldest first, or null when any is not believed: each must be the next
 * version, filed by a seat the records hold as filing it, and name that seat as its maker. */
export async function believedVersionsOf(
  d: VendorsReader,
  id: string,
  judge: ReturnType<typeof judgeIn>
): Promise<VendorRecord[] | null> {
  let recs: SealedCompanyRecord[];
  try {
    recs = await versionsOf(d, id);
  } catch {
    return null;
  }
  if (recs.length === 0) return null;
  const opened: VendorRecord[] = [];
  for (const [i, rec] of recs.entries()) {
    const filer = verifiedCompanyFiler(rec);
    if (
      rec.version !== i + 1 ||
      judge(
        filer,
        'vendor',
        companyRecordKey('vendor', id),
        companyRecordEntry(rec),
        i === recs.length - 1,
        rec.keyEpoch
      ) !== null
    )
      return null;
    let v: VendorRecord;
    try {
      v = openVendor(rec, keysByPurpose(d.company.viewingKey).at(rec.keyEpoch));
    } catch {
      return null;
    }
    if (madeByRefusal(v, filer) !== null) return null;
    opened.push(v);
  }
  return opened;
}

/** Why the wallet's claim of the unshielded address a vendor was added by is refused, or null when there is none to check or it holds. */
const claimRefusalHere = async (d: VendorsReader, v: VendorRecord): Promise<string | null> => {
  const typed = v.invitedAddress ?? null;
  if (typed === null || typedAddressIsShielded(typed) || (v.payeeCode ?? null) === null) return null;
  const claim = readAddressClaim(v.addressClaim)!;
  const refused = await d.claimRefusal(claim, claimFor(d, v, v.wrappingPublicKey ?? ''));
  return refused === null ? null : `their claim of the address they were added by is refused: ${refused}`;
};

/** Why an active vendor is not paid, or null: the payable check, their address across versions and, once claimed,
 * their wallet's claim of an unshielded typed address. */
const vendorNotPayableHere = async (
  d: VendorsReader,
  versions: readonly VendorRecord[],
  period?: string
): Promise<string | null> => {
  const v = versions.at(-1)!;
  return (
    whyVendorNotPayable(v, d.company.label, period) ?? vendorVersionsRefusal(versions) ?? (await claimRefusalHere(d, v))
  );
};

/** Why a pending or departed vendor has no address of record, or null: the same rules fix it as an active one's. */
const addressOfRecordRefusalHere = async (
  d: VendorsReader,
  versions: readonly VendorRecord[]
): Promise<string | null> => {
  const v = versions.at(-1)!;
  const why = vendorVersionsRefusal(versions);
  if (why !== null || v.address === null) return why;
  return whyVendorNotPayable({ ...v, status: 'active' }, d.company.label) ?? (await claimRefusalHere(d, v));
};

/** Whether the service holds a hand-over for this vendor, asked through the company's view; undefined when it did not answer. */
async function handoverWaitsHere(d: VendorsReader, id: string): Promise<boolean | undefined> {
  try {
    const answer = (await d.view.vendorHandovers([id]))[0];
    return isRecord(answer) && answer.inbox !== null && answer.inbox !== undefined;
  } catch {
    return undefined;
  }
}

/** Every vendor on the company's list, opened here; one not believed, or not payable, is named with why.
 * Given `handedOver`, the service is asked in one request whether a hand-over waits for those pending. */
export async function readVendorsHere(
  d: VendorsReader,
  period?: string,
  options?: { readonly handedOver?: boolean }
): Promise<VendorsHere> {
  const here = await d.directory(kindAsked('company', 'vendor'));
  const judge = judgeIn(here);
  const vendors: VendorHere[] = [];
  const notBelieved: string[] = [];
  const notPayable: { here: VendorHere; why: string }[] = [];
  const named = namedHere(here, 'company', 'vendor');
  await versionsAskedTogether(d, 'vendor', named);
  /* Whether a hand-over waits is asked for every vendor named in one request, and each vendor's answer is then read from it. */
  if (options?.handedOver === true && named.length > 0) await Promise.allSettled([d.view.vendorHandovers(named)]);
  for (const id of named) {
    const versions = await believedVersionsOf(d, id, judge);
    if (versions === null) {
      notBelieved.push(id);
      continue;
    }
    const vendor = versions.at(-1)!;
    const waiting =
      options?.handedOver === true && vendor.status === 'pending' && (vendor.payeeCode ?? null) === null
        ? await handoverWaitsHere(d, id)
        : undefined;
    const one: VendorHere = {
      vendor,
      version: versions.length,
      ...(waiting === undefined ? {} : { handedOver: waiting })
    };
    const why =
      vendor.status === 'active'
        ? await vendorNotPayableHere(d, versions, period)
        : await addressOfRecordRefusalHere(d, versions);
    if (why !== null) {
      notPayable.push({ here: one, why });
      continue;
    }
    vendors.push(one);
  }
  return { vendors, notBelieved, notPayable };
}

/** `readVendorsHere` for a reader that holds the company's keys as `keys`: a wallet checking a payment against
 * a vendor, which sends nothing of the key anywhere. */
export const readVendorsWithKeys = (
  company: Pick<InvitingCompany, 'id' | 'label'>,
  keys: KeysHeld,
  reads: Omit<VendorsReadWith, 'company'> & ListsReach,
  period?: string,
  options?: { readonly handedOver?: boolean }
): Promise<VendorsHere> => readVendorsHere({ ...reads, company: { ...company, viewingKey: keys } }, period, options);
