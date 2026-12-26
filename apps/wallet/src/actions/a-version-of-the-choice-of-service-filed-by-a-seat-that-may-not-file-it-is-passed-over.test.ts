/**
 * A version of the company's choice of service filed by a seat whose role may not file it is passed over by the real reader
 * (`serviceVersionsFrom`, `serviceFromVersions`), and the last one a seat that may file it filed is read.
 */
import { type Hex, newSigningKeypair, unwrapKey } from 'vaults-core/core/crypto.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import {
  type CompanyService,
  openedWithTheCompanyKey,
  OUR_SERVICE,
  sealCompanyService
} from 'vaults-core/midnight/company-service-record.js';
import { type SealedCompanyRecord, signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { FILING_REFUSAL } from 'vaults-core/midnight/seat-directory.js';
import { describe, expect, it } from 'vitest';

import { serviceFromVersions, serviceVersionsFrom } from './company-service-read.js';

const COMPANY = 'acc_choice';
const LEAF = 'ae'.repeat(32) as Hex;
const KEY0 = '0c'.repeat(32) as Hex;
const RECORDS = recordsKeypairFrom(new Uint8Array(32).fill(7));
const me = {
  signerId: LEAF,
  keyOf: (w: Parameters<typeof unwrapKey>[0]) => unwrapKey(w, RECORDS.secret as Hex) as Hex,
  companyCopy: openedWithTheCompanyKey(COMPANY, () => KEY0)
};
const signers = [{ id: LEAF, wrappingPublicKey: RECORDS.publicKey as Hex }];
const ADA = newSigningKeypair();
const BEA = newSigningKeypair();
/** A seat whose role may not file policy, such as an approver. */
const CYD = newSigningKeypair();
const OWN: CompanyService = { service: 'own', at: 'https://relay.example.com' };
const NONE: CompanyService = { service: 'none' };

const filed = (version: number, by: { secret: string }, choice: CompanyService): SealedCompanyRecord =>
  signCompanyFiling(
    sealCompanyService({ company: COMPANY, version, sealing: { key: KEY0, epoch: 0 }, choice, signers }),
    by.secret as Hex
  );
const refusal = (filer: Hex | null): { code: string; says: string } | null => {
  if (filer === CYD.publicKey) return { code: 'role-may-not-file', says: FILING_REFUSAL['role-may-not-file'] };
  return filer !== null && (filer === ADA.publicKey || filer === BEA.publicKey)
    ? null
    : { code: 'other', says: 'not a seat this device believes' };
};
const doors = (served: SealedCompanyRecord[]) => ({
  company: COMPANY,
  refusal,
  needed: 2,
  me,
  named: served.map((r) => r.version),
  withheld: null,
  seatedNow: () => true
});
const read = (served: SealedCompanyRecord[]) => serviceFromVersions(served, doors(served));

describe('A VERSION FILED BY A SEAT THAT MAY NOT FILE IT IS PASSED OVER, NEVER THE REASON THE CHOICE READS UNREAD', () => {
  it('the newest version, filed by such a seat, is passed over and the earlier agreement is read', () => {
    /* RED WHEN: the newest version being one a role may not file leaves the company's choice of service unread. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN), filed(3, CYD, NONE)])).toEqual({ choice: OWN });
  });

  it('a version in the middle, filed by such a seat, is passed over and the versions around it still agree', () => {
    /* RED WHEN: a named version a role may not file leaves the choice unread, though the seats that may file agree around it. */
    expect(read([filed(1, ADA, OWN), filed(2, CYD, NONE), filed(3, BEA, OWN)])).toEqual({ choice: OWN });
  });

  it("such a seat's version does not count toward the seats a choice needs", () => {
    /* RED WHEN: a seat that may not file the choice counts as one of the seats that agreed it. */
    expect(read([filed(1, ADA, OWN), filed(2, CYD, OWN)])).toMatchObject({
      choice: OUR_SERVICE,
      unchosen: expect.stringMatching(/no choice of service has been filed by the 2 seats/u)
    });
    const served = [filed(1, ADA, OWN), filed(2, BEA, OWN), filed(3, CYD, NONE)];
    const counted = serviceVersionsFrom(served, doors(served));
    /* RED WHEN: the version passed over is counted, or the next version filed is not the one after it. */
    expect('unread' in counted ? [] : counted.versions.map((v) => v.version)).toEqual([1, 2]);
    expect('unread' in counted ? 0 : counted.highest).toBe(3);
  });

  it('a version no seat filed that the check refuses for another reason still leaves the choice unread', () => {
    const stranger = newSigningKeypair();
    /* RED WHEN: passing over a role's version also passes over a version a seat the directory does not hold filed. */
    expect(read([filed(1, ADA, OWN), filed(2, BEA, OWN), filed(3, stranger, NONE)])).toEqual({
      unread: 'not a seat this device believes'
    });
  });
});
