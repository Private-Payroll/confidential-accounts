/**
 * A seat whose role may not file a person or a vendor files neither, and nothing is sent: over real HTTP, judged by the
 * one role list (`mayFile`) on the directory this device believes.
 */
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { sealingWith } from 'vaults-core/core/company-key.js';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { sealPerson } from 'vaults-core/core/person-record.js';
import type { RosterEmployee } from 'vaults-core/core/types.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import { toCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitationSend, type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import {
  admitHere,
  changePersonHere,
  type PeopleDevice,
  type PersonHere,
  PersonNotChanged,
  readPeopleHere,
  setStatusHere
} from 'vaults-web-shared/people-on-device.js';
import { madeHere } from 'vaults-web-shared/people-on-device.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { listsOver, onlyReads, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import {
  admitVendorHere,
  changeVendorHere,
  readVendorsHere,
  type VendorHere,
  VendorNotChanged
} from 'vaults-web-shared/vendors-on-device.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  aCompanyOfTwoSeats,
  ADA,
  BO,
  CO,
  fromAda,
  LABEL,
  ORIGIN,
  type Seat,
  sendAs
} from './a-company-of-two-seats.test-support.js';

aCompanyOfTwoSeats();

const NETWORK = theNetwork();
const sent: string[] = [];
const counted =
  (send: InvitationSend): InvitationSend =>
  async (path, init) => {
    sent.push(`${init?.method ?? 'GET'} ${path}`);
    return send(path, init);
  };
const deviceOf = (s: Seat): PeopleDevice => ({
  company: ACME as InvitingCompany,
  signingSecret: s.signingSecret,
  signedInAs: s.person,
  view: listsOver(counted(sendAs(s.person)), ACME.id),
  writes: writesOver(counted(sendAs(s.person))),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: s.entered
});

const PERSON = {
  name: 'Payee 1',
  email: 'payee1@acme.co',
  title: 'Engineer',
  asset: TEST_NETWORK_COLOUR,
  baseAmount: 500001n,
  classification: 'full-time' as const,
  startDate: '2026-10-01'
};
const VENDOR = {
  name: 'Vendor 1',
  email: 'vendor1@vendors.co',
  startDate: '2026-10-01',
  terms: { kind: 'monthly' as const, asset: TEST_NETWORK_COLOUR, amount: 90000n },
  network: NETWORK
};
const personOf = async (id: string): Promise<PersonHere> => {
  const read = await readPeopleHere(deviceOf(ADA));
  return [...read.people, ...read.notPayable.map((x) => x.here)].find((p) => p.person.id === id)!;
};
const vendorOf = async (id: string): Promise<VendorHere> =>
  (await readVendorsHere(deviceOf(ADA))).vendors.find((v) => v.vendor.id === id)!;

describe('A SEAT WHOSE ROLE MAY NOT FILE A PERSON OR A VENDOR FILES NEITHER', () => {
  it("an approver's person filing is refused on the device, naming the role that may file, and nothing is sent", async () => {
    const made = await inviteHere(ACME, ADA, 'employee', PERSON, ORIGIN, writesOver(fromAda));
    const here = await personOf(made.person!);
    sent.length = 0;
    const bo = deviceOf(BO);
    /* RED WHEN: an approver's status, change or admission of a person is sent, to be refused by every reader. */
    for (const go of [
      () => setStatusHere(bo, here, 'leaver'),
      () => changePersonHere(bo, here, { endDate: '2027-01-01' }, async () => [])
    ]) {
      /* RED WHEN: the refusal does not say what resolves it: which roles may file a person's record. */
      await expect(go()).rejects.toThrow(
        /role, approver, may not file person records\. A seat whose role may file them \(admin\) must make this change\. Nothing was filed\./u
      );
    }
    expect(sent).toEqual([]);
  });

  it("an approver's admission of a person is refused, and nothing is filed", async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      { ...PERSON, name: 'Payee 3', email: 'payee3@acme.co' },
      ORIGIN,
      writesOver(fromAda)
    );
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(33)), LABEL, 'usr_33', {
      kind: 'payee',
      address: payeeFor('21'.repeat(32), NETWORK).bech32,
      payslipKey: newWrappingKeypair().publicKey
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('usr_33'));
    const here = await personOf(made.person!);
    sent.length = 0;
    /* RED WHEN: an approver's admission of a person is filed, to be refused by every reader. */
    await expect(admitHere(deviceOf(BO), here, accepted.fingerprint)).rejects.toThrow(
      /role, approver, may not file person records\. A seat whose role may file them \(admin\) must make this change\./u
    );
    expect(sent.filter((s) => !onlyReads(s))).toEqual([]);
  });

  it("an approver's vendor filing is refused on the device, and nothing is sent", async () => {
    const made = await inviteHere(ACME, ADA, 'vendor', VENDOR, ORIGIN, writesOver(fromAda), {
      vendors: () => readVendorsHere(deviceOf(ADA))
    });
    const here = await vendorOf(made.person!);
    sent.length = 0;
    const bo = deviceOf(BO);
    /* RED WHEN: an approver's change or admission of a vendor is sent, to be refused by every reader. */
    await expect(
      changeVendorHere(bo, here, { status: 'leaver', endDate: '2027-01-01' }, async () => [])
    ).rejects.toThrow(
      /role, approver, may not file vendor records\. A seat whose role may file them \(admin\) must make this change\./u
    );
    expect(sent).toEqual([]);
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(34)), LABEL, made.person!, {
      kind: 'payee',
      address: payeeFor('22'.repeat(32), NETWORK).bech32,
      payslipKey: newWrappingKeypair().publicKey
    });
    const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs('usr_34'));
    sent.length = 0;
    await expect(admitVendorHere(bo, here, accepted.fingerprint)).rejects.toThrow(VendorNotChanged);
    expect(sent.filter((x) => !onlyReads(x))).toEqual([]);
  });

  it('a person version an approver sends straight to the service is believed by no reader, and pays nobody by it', async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      { ...PERSON, name: 'Payee 4', email: 'payee4@acme.co' },
      ORIGIN,
      writesOver(fromAda)
    );
    const here = await personOf(made.person!);
    /* Bo's own device would refuse this; a page that skips the check sends it, and the service judges no role. */
    const sealing = sealingWith(ACME.viewingKey, ACME.keyEpoch);
    const boFiles: RosterEmployee = { ...here.person, title: 'Director', ...madeHere(BO.signingSecret) };
    const rec = signedWithItsEntry(sealPerson(boFiles, here.version + 1, sealing.epoch, sealing.key), BO.signingSecret);
    const r = await sendAs(BO.person)(`/api/accounts/${CO}/people/${encodeURIComponent(here.person.id)}/details`, {
      method: 'POST',
      body: JSON.stringify({ person: toCompanyWire(rec) })
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await BO.entered.enter([companyRecordEntry(rec)]);
    const read = await readPeopleHere(deviceOf(ADA));
    /* RED WHEN: a reader believes a person version filed by a seat whose role may not file people, so an approver sets who is paid. */
    expect(read.notBelieved).toContain(here.person.id);
    expect([...read.people, ...read.notPayable.map((x) => x.here)].some((p) => p.person.id === here.person.id)).toBe(
      false
    );
  });

  it("a seat whose role may file a person's record still files it", async () => {
    const made = await inviteHere(
      ACME,
      ADA,
      'employee',
      { ...PERSON, name: 'Payee 2', email: 'payee2@acme.co' },
      ORIGIN,
      writesOver(fromAda)
    );
    const here = await personOf(made.person!);
    sent.length = 0;
    /* RED WHEN: an approver's person filing is sent. */
    await expect(setStatusHere(deviceOf(BO), here, 'leaver')).rejects.toThrow(PersonNotChanged);
    expect(sent).toEqual([]);
    /* RED WHEN: the check refuses a seat whose role does file a person's record. */
    const done = await setStatusHere(deviceOf(ADA), here, 'leaver');
    expect(done.status).toBe('leaver');
    expect(sent.some((s) => s.startsWith('POST'))).toBe(true);
  });
});
