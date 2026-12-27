/** Making and filing a payee's invitation with their first record: an employee's or a vendor's. */
import { assets as defaultAssets, whyTheMoneyCannotReach } from 'vaults-core/core/assets.js';
import { sealingWith } from 'vaults-core/core/company-key.js';
import { type Hex, randomBytes, signingPublicKeyOf, toHex } from 'vaults-core/core/crypto.js';
import { type EmployeeOffer, utcMomentOf, type VendorOffer } from 'vaults-core/core/invitation.js';
import { payeeAt } from 'vaults-core/core/payee-keys.js';
import { sealPerson } from 'vaults-core/core/person-record.js';
import { type RosterEmployee } from 'vaults-core/core/types.js';
import { sealVendor, type VendorRecord, vendorTermsRefusal } from 'vaults-core/core/vendor-record.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';

import {
  type EmployeeSpec,
  InvitationNotMade,
  type InvitingCompany,
  type InvitingSeat,
  refuseASeatThatMayNotInvite,
  type Sealing,
  type VendorSpec
} from './invitation-refusals.js';
import { filed, tokenFor } from './invitation-sealed-here.js';
import { type CompanyWrites } from './records-source.js';
import { type VendorsHere } from './vendors-on-device.js';

/** The vendors this device believes, so an address an active entry holds is not given a second one. */
export interface VendorByAddressDoors {
  readonly vendors: () => Promise<Pick<VendorsHere, 'vendors' | 'notPayable'>>;
}

/** An employee's invitation and first person record, made here and filed together. */
export async function filePayeeInvitation(
  company: InvitingCompany,
  seat: InvitingSeat,
  spec: EmployeeSpec,
  writes: CompanyWrites,
  given?: Hex
): Promise<{ token: Hex; id: Hex; person: string; sealing: Sealing }> {
  refuseASeatThatMayNotInvite(seat);
  if (typeof spec.baseAmount !== 'bigint' || spec.baseAmount <= 0n)
    throw new InvitationNotMade("an employee is invited with a pay above nothing, in the token's smallest unit");
  const made = { madeBy: signingPublicKeyOf(seat.signingSecret), madeAt: utcMomentOf(Date.now()) };
  const person: RosterEmployee = {
    id: `emp_${toHex(randomBytes(10))}`,
    accountId: company.id,
    name: spec.name,
    email: spec.email,
    title: spec.title,
    asset: spec.asset,
    baseAmount: spec.baseAmount,
    startDate: spec.startDate,
    status: 'pending',
    wrappingPublicKey: null,
    handedOverBy: null,
    admittedBy: null,
    admittedAt: null,
    selfRaised: false,
    address: null,
    ...(spec.endDate === undefined ? {} : { endDate: spec.endDate }),
    pay: [{ amount: spec.baseAmount, from: spec.startDate, ...made }],
    classifications: [{ classification: spec.classification, from: spec.startDate, ...made }],
    ...(spec.address === undefined ? {} : { invitedAddress: spec.address }),
    ...made
  };
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const offer: EmployeeOffer = {
    kind: 'employee',
    person: person.id,
    name: spec.name,
    title: spec.title,
    email: spec.email,
    asset: spec.asset,
    baseAmount: spec.baseAmount,
    startDate: spec.startDate,
    classification: spec.classification,
    ...(spec.endDate === undefined ? {} : { endDate: spec.endDate }),
    ...(spec.address === undefined ? {} : { address: spec.address })
  };
  const token = tokenFor(given);
  const signed = signedWithItsEntry(sealPerson(person, 1, sealing.epoch, sealing.key), seat.signingSecret);
  const invitation = await filed(company, seat, 'employee', offer, sealing, token, writes, person.id, signed);
  return { token, id: invitation.id, person: person.id, sealing };
}

/** Refuses `address` when an active vendor entry is already paid there: one vendor gets one entry. */
const refuseAnAddressAVendorHolds = async (address: string, doors: VendorByAddressDoors | undefined): Promise<void> => {
  if (doors === undefined) {
    throw new InvitationNotMade(
      "this page cannot read the company's vendors, so it cannot say no vendor is already paid at this address, and adds nobody by address: reload the page"
    );
  }
  const read = await doors.vendors();
  const holder = [...read.vendors.map((v) => v.vendor), ...read.notPayable.map((n) => n.here.vendor)].find(
    (v) => v.status === 'active' && v.address !== null && v.address.bech32.toLowerCase() === address.toLowerCase()
  );
  if (holder !== undefined) {
    throw new InvitationNotMade(
      `${holder.name} is already a vendor of this company paid at this address, and one vendor gets one entry, or they ` +
        'are paid twice. Change their entry, or mark it a leaver first'
    );
  }
};

/** A vendor's first entry, or a refusal saying what to put right; added by address, it pays that address at once. */
const vendorAddedHere = (
  company: InvitingCompany,
  spec: VendorSpec,
  id: string,
  made: { readonly madeBy: Hex; readonly madeAt: string }
): VendorRecord => {
  let address: VendorRecord['address'] = null;
  if (spec.address !== undefined) {
    try {
      address = payeeAt(spec.address, spec.network);
    } catch (e) {
      throw new InvitationNotMade(
        `the address typed is not one money can be sent to on this network (${messageOf(e)})`
      );
    }
    if (spec.terms?.kind === 'monthly') {
      let unreachable: string | null;
      try {
        unreachable = whyTheMoneyCannotReach(defaultAssets.require(spec.terms.asset), address.kind);
      } catch (e) {
        unreachable = messageOf(e);
      }
      if (unreachable !== null)
        throw new InvitationNotMade(`their monthly payments could not reach the address typed: ${unreachable}`);
    }
  }
  const vendor: VendorRecord = {
    id,
    accountId: company.id,
    name: spec.name,
    email: spec.email,
    network: spec.network,
    startDate: spec.startDate,
    ...(spec.endDate === undefined ? {} : { endDate: spec.endDate }),
    terms: spec.terms,
    status: address === null ? 'pending' : 'active',
    address,
    wrappingPublicKey: null,
    handedOverBy: null,
    admittedBy: null,
    admittedAt: null,
    ...(spec.address === undefined ? {} : { invitedAddress: spec.address }),
    ...made
  };
  const why = vendorTermsRefusal(spec.terms);
  if (why !== null) throw new InvitationNotMade(`a vendor is added with how they are paid, and ${why}`);
  return vendor;
};

/** A vendor's invitation and first entry, filed together; their terms are in the entry and never in the offer. */
export async function fileVendorInvitation(
  company: InvitingCompany,
  seat: InvitingSeat,
  spec: VendorSpec,
  writes: CompanyWrites,
  doors?: VendorByAddressDoors,
  given?: Hex
): Promise<{ token: Hex; id: Hex; person: string }> {
  refuseASeatThatMayNotInvite(seat);
  const sealing = sealingWith(company.viewingKey, company.keyEpoch);
  const { terms: _terms, network: _network, ...forTheOffer } = spec;
  const offer: VendorOffer = {
    kind: 'vendor',
    person: `ven_${toHex(randomBytes(10))}`,
    name: spec.name,
    email: spec.email,
    startDate: spec.startDate,
    ...(spec.endDate === undefined ? {} : { endDate: spec.endDate }),
    ...(spec.address === undefined ? {} : { address: spec.address })
  };
  /* What the screen passed is the offer's, field for field, so a salary or a classification it carried is refused, not dropped. */
  const asOffered = { ...(forTheOffer as object), ...offer } as VendorOffer;
  const vendor = vendorAddedHere(company, spec, offer.person, {
    madeBy: signingPublicKeyOf(seat.signingSecret),
    madeAt: utcMomentOf(Date.now())
  });
  if (vendor.address !== null) await refuseAnAddressAVendorHolds(vendor.address.bech32, doors);
  const token = tokenFor(given);
  const signed = signedWithItsEntry(sealVendor(vendor, 1, sealing.epoch, sealing.key), seat.signingSecret);
  const invitation = await filed(company, seat, 'vendor', asOffered, sealing, token, writes, offer.person, signed);
  return { token, id: invitation.id, person: offer.person };
}
