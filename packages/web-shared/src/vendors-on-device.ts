/** A company's vendors, read and changed on a seat's own device: a list of their own, sealed under the vendors key and
 * never read with the people on the payroll. The service checks who filed an entry and opens nothing. */
import { assets as defaultAssets, whyTheMoneyCannotReach } from 'vaults-core/core/assets.js';
import { sealingWith } from 'vaults-core/core/company-key.js';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { payeeAt } from 'vaults-core/core/payee-keys.js';
import { stopDateRefusal } from 'vaults-core/core/person-record.js';
import { becauseOf } from 'vaults-core/core/refused-because.js';
import type { Invite } from 'vaults-core/core/types.js';
import { sealVendor, type VendorRecord, type VendorTerms, vendorTermsRefusal } from 'vaults-core/core/vendor-record.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';

import { writtenOrRefused } from './invitation-refusals.js';
import { mayFileHere } from './may-file-here.js';
import {
  madeHere,
  payeeCodeHandedOver,
  type PeopleDevice,
  raisingWalletOf,
  readForTheAdmission
} from './people-on-device.js';
import { filedWithItsEntries } from './record-entered-here.js';
import type { RecordWrite } from './records-source.js';
import { judgeIn, kindAsked } from './vault-page-doors.js';
import { believedVersionsOf, readVendorsHere, type VendorHere } from './vendors-read-here.js';

export { readVendorsHere, readVendorsWithKeys, type VendorHere, type VendorsHere } from './vendors-read-here.js';

/** Why a vendor was not changed or admitted, said as what to do. */
export class VendorNotChanged extends Error {
  constructor(why: string) {
    super(`${why} Nothing was filed.`);
    this.name = 'VendorNotChanged';
  }
}

/** The next version of a vendor, sealed and signed here and filed by the write `write` makes of it, with its entry in the company's records; refused first when this seat's role may not file a vendor's entry. */
const filedAndEntered = async (
  d: PeopleDevice,
  write: (wire: ReturnType<typeof toCompanyWire>) => RecordWrite,
  vendor: VendorRecord,
  version: number
): Promise<VendorRecord> => {
  const refused = await mayFileHere(() => d.directory(), signingPublicKeyOf(d.signingSecret), 'vendor');
  if (refused?.why === 'role') throw new VendorNotChanged(refused.says);
  const filed: VendorRecord = { ...vendor, ...madeHere(d.signingSecret) };
  const sealing = sealingWith(d.company.viewingKey, d.company.keyEpoch);
  const rec = signedWithItsEntry(sealVendor(filed, version, sealing.epoch, sealing.key), d.signingSecret);
  const wire = toCompanyWire(rec);
  await filedWithItsEntries(d.entered, [rec.entry], (entering) =>
    writtenOrRefused(d.writes, d.company.id, { ...write(wire), entering })
  );
  return filed;
};

/** Refuses an admission unless the vendor's newest invitation says who raised it, and whose the address is. */
const refuseUnlessItsRaiserIsKnown = async (
  d: PeopleDevice,
  v: VendorRecord,
  typed: string | null,
  wallet: string
): Promise<void> => {
  const listed = await readForTheAdmission("the company's invitations", () => d.view.list('invites'));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the service's list, refused below where it names no raiser
  const invites = listed as (Invite & { subjectId?: string })[];
  const invite = (Array.isArray(invites) ? invites : [])
    .filter((i) => i.subjectId === v.id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (invite === undefined)
    throw new VendorNotChanged(
      `there is no invitation on record for ${v.name}, so there is no way to tell who set this address. Add them again.`
    );
  if (typeof invite.revokedAt === 'string')
    throw new VendorNotChanged(
      `${v.name}'s invitation was taken back before this was admitted. Add them again if they are still a vendor.`
    );
  if (!invite.createdBy)
    throw new VendorNotChanged(
      'nothing records who raised this invitation, so nothing says the address was set by the vendor rather than by whoever invited them. Add them again.'
    );
  const raisedBy = await raisingWalletOf(d, invite.createdBy);
  if (typed === null && v.email === null && raisedBy !== wallet) {
    throw new VendorNotChanged(
      'this entry is not addressed to an email address, and two different wallets opened and accepted its invitation, so nobody can say whose it is. Add them again.'
    );
  }
};

/** Makes a vendor payable on what their own wallet handed over, checked as a person's is. Refused when the invitation
 * was taken back or has no raiser, another active vendor is paid there, or monthly payments cannot reach it. */
export async function admitVendorHere(d: PeopleDevice, here: VendorHere, readOut: string): Promise<VendorRecord> {
  const v = here.vendor;
  if ((v.payeeCode ?? null) !== null) throw new VendorNotChanged(`${v.name} has already been admitted.`);
  if (v.status === 'leaver')
    throw new VendorNotChanged(`${v.name} is no longer a vendor of this company. Add them again.`);
  const [waiting] = await readForTheAdmission(`what ${v.name} handed over`, () => d.view.vendorHandovers([v.id]));
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- what waits is sealed, and opened and checked below
  const box = (waiting as { readonly inbox?: Invite['handover'] } | undefined)?.inbox;
  if (!box) throw new VendorNotChanged(`${v.name} has not handed anything over yet, so there is nothing to admit.`);
  const read = await readVendorsHere(d);
  const versions = await believedVersionsOf(d, v.id, judgeIn(await d.directory(kindAsked('company', 'vendor'))));
  if (versions === null || versions.length !== here.version) {
    throw new VendorNotChanged(
      `${v.name}'s entry is not one this device believes as it was read. Read the vendors again.`
    );
  }
  const typed = versions[0]!.invitedAddress ?? null;
  if (typed !== (v.invitedAddress ?? null)) {
    throw new VendorNotChanged(
      `${v.name}'s entry does not name the address its first version was filed with, so they are not admitted. Add them again.`
    );
  }
  let handed: Awaited<ReturnType<typeof payeeCodeHandedOver>>;
  try {
    handed = await payeeCodeHandedOver(d, v, box, readOut, typed);
  } catch (e) {
    throw new VendorNotChanged(becauseOf(e));
  }
  const { code, claim } = handed;
  await refuseUnlessItsRaiserIsKnown(d, v, typed, code.committeeKey.value);
  const wallet = code.committeeKey.value;
  if (
    read.vendors.some((o) => o.vendor.id !== v.id && o.vendor.status === 'active' && o.vendor.handedOverBy === wallet)
  ) {
    throw new VendorNotChanged(
      'the wallet that signed this is already paid as another vendor of this company. One vendor gets one entry: mark the other a leaver first.'
    );
  }
  let address: VendorRecord['address'];
  try {
    address = payeeAt(code.parts.address, d.network);
  } catch (e) {
    throw new VendorNotChanged(
      `the address in what they handed over is not one money can be sent to on this network: ${messageOf(e)}`
    );
  }
  if (v.terms.kind === 'monthly') {
    const unreachable = whyTheMoneyCannotReach((d.registry ?? defaultAssets).require(v.terms.asset), address.kind);
    if (unreachable !== null) throw new VendorNotChanged(`not admitted. ${unreachable}`);
  }
  const admitted: VendorRecord = {
    ...v,
    status: 'active',
    address,
    wrappingPublicKey: code.parts.payslipKey,
    payeeCode: code,
    handedOverBy: wallet,
    admittedBy: d.signedInAs,
    admittedAt: new Date().toISOString(),
    ...(claim !== null ? { addressClaim: claim } : {})
  };
  return filedAndEntered(
    d,
    (wire) => ({ to: 'vendor-admitted', id: v.id, body: { vendor: wire } }),
    admitted,
    here.version + 1
  );
}

/** What a seat may change about a vendor: their payment terms, their end date (`null` takes it away), or where they stand. */
export interface VendorChange {
  readonly terms?: VendorTerms;
  readonly endDate?: string | null;
  readonly status?: 'active' | 'leaver';
}

/** Files new terms, an end date or where a vendor stands. An end date may not leave out a month with a run past draft.
 * Their address is never changed here: it moves only with what their own wallet hands over. */
export async function changeVendorHere(
  d: PeopleDevice,
  here: VendorHere,
  change: VendorChange,
  pastDraft: () => Promise<readonly string[]>
): Promise<VendorRecord> {
  const v = here.vendor;
  if (change.terms === undefined && change.endDate === undefined && change.status === undefined)
    throw new VendorNotChanged('This changes nothing about them.');
  let next: VendorRecord = { ...v };
  if (change.terms !== undefined) {
    const why = vendorTermsRefusal(change.terms);
    if (why !== null) throw new VendorNotChanged(`${v.name} is not changed: ${why}.`);
    next = { ...next, terms: change.terms };
  }
  if (change.endDate !== undefined) {
    const why = stopDateRefusal(change.endDate, 'end date', await pastDraft());
    if (why !== null) throw new VendorNotChanged(`${v.name} is not changed: ${why}.`);
    if (change.endDate !== null && change.endDate < v.startDate)
      throw new VendorNotChanged(
        `${v.name} is not changed: an end date is on or after their start date, ${v.startDate}.`
      );
    next = { ...next, endDate: change.endDate };
  }
  if (change.status !== undefined) {
    if (change.status === 'active' && next.address === null) {
      throw new VendorNotChanged(
        `${v.name} has no address on file, so there is nowhere to pay them and nothing to make active.`
      );
    }
    if (change.status === 'leaver' && v.status !== 'pending') {
      const end = next.endDate ?? null;
      if (end === null) {
        throw new VendorNotChanged(
          `${v.name} has no end date, so the days they are paid for are not known and they would go unpaid for them. Give the day their work ends and mark them a leaver again.`
        );
      }
      const why = stopDateRefusal(end, 'end date', await pastDraft());
      if (why !== null) throw new VendorNotChanged(`${v.name} is not made a leaver: ${why}.`);
    }
    next = { ...next, status: change.status };
  }
  return filedAndEntered(
    d,
    (wire) => ({ to: 'record', kind: 'vendor', id: v.id, version: here.version + 1, body: wire }),
    next,
    here.version + 1
  );
}
