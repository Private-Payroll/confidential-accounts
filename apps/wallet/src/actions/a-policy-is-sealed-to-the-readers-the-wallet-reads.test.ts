/** A spending policy sealed again through the wallet's door is sealed to the readers the grants in force give the policy purpose. */
import { describe, expect, it } from 'vitest';

import { withCompanyKeys } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import { grantsChangeFiledHere } from '../../../../packages/web-shared/src/grants-filed-here.js';
import { serviceSource } from '../../../../packages/web-shared/src/records-source.js';
import {
  spendingPoliciesFor,
  type SpendingPoliciesReach
} from '../../../../packages/web-shared/src/spending-policies-reach.js';
import { sealPoliciesToNewSignersHere } from '../../../../packages/web-shared/src/spending-policy-here.js';
import type { Hex } from '../../../../src/core/crypto.js';
import { grantEntryOf, readerIdOf } from '../../../../src/midnight/grants-record.js';
import { openSpendingPolicy, SPENDING_POLICY_KIND } from '../../../../src/midnight/spending-policy-record.js';
import { recordsUnder } from '../../../../src/server/a-company-of-two-seats.test-support.js';
import {
  aCompanyWhoseSignersChange,
  ADA,
  apiAs,
  aPolicyFiledBy,
  BO,
  CO,
  CY,
  directoryOf,
  KEY,
  type Seat,
  VAULT,
  walletOf
} from '../../../../src/server/a-company-whose-signers-change-on-the-chain.test-support.js';
import { grantsDoorsOf, policyFilingOf, RHEA } from '../../../../src/server/a-read-grant.test-support.js';

aCompanyWhoseSignersChange(2);

/** The part of `s`'s wallet reach its spending policies' readers are read through; the rest refuses, being unused here. */
const walletReachOf = async (s: Seat): Promise<SpendingPoliciesReach> => ({
  leaf: s.seat as Hex,
  companyKey: walletOf(s).companyKey,
  records: serviceSource(apiAs(s.person), CO).records,
  accountId: CO,
  keys: async () => {
    throw new Error('the policy readers make no policy keys');
  },
  roles: async () => {
    throw new Error('the policy readers read no entry of the chain');
  },
  directory: directoryOf(s)
});

describe("A SPENDING POLICY SEALED THROUGH THE WALLET'S OWN DOOR", () => {
  it('IS SEALED TO THE READER THE GRANTS IN FORCE GIVE THE POLICY PURPOSE, AND OPENS FOR HER', async () => {
    const version = await aPolicyFiledBy(ADA, [ADA, BO, CY]);
    const rhea = grantEntryOf({ recipient: RHEA.recipient, person: RHEA.person, role: 'limited' });
    await grantsChangeFiledHere(await grantsDoorsOf(ADA), { give: rhea });
    expect(await grantsChangeFiledHere(await grantsDoorsOf(BO), { give: rhea })).toMatchObject({ state: 'in-force' });
    const wallet = spendingPoliciesFor(await walletReachOf(ADA));
    /* RED WHEN: the wallet's door reads no reader of the grants in force, so every policy it seals leaves readers out. */
    expect(await wallet.grantReaders()).toEqual([
      { id: readerIdOf(RHEA.recipient), wrappingPublicKey: RHEA.recipient }
    ]);
    const records = await policyFilingOf(ADA);
    const resealed = await sealPoliciesToNewSignersHere(
      withCompanyKeys(
        {
          records: {
            ...records,
            spendingPolicies: { ...records.spendingPolicies!, grantReaders: wallet.grantReaders }
          },
          accountId: CO,
          keyEpoch: 0,
          filingKey: ADA.statement.signingKey
        },
        KEY
      )
    );
    expect(resealed).toMatchObject({ sealed: [expect.any(String)], refused: [] });
    const versions = await (await recordsUnder()).versions(SPENDING_POLICY_KIND, resealed.sealed[0]!);
    const rheaOpens = { signerId: readerIdOf(RHEA.recipient), wrappingSecret: RHEA.wrappingSecret };
    expect(() => openSpendingPolicy(versions[version - 1]!, rheaOpens)).toThrow(/not sealed to you/u);
    /* RED WHEN: a policy sealed through the wallet's door does not open for a reader granted the policy purpose. */
    expect(openSpendingPolicy(versions.at(-1)!, rheaOpens).secrets.vault).toBe(VAULT);
  }, 170_000);
});
