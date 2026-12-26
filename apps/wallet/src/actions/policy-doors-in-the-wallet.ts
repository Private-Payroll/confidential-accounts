/**
 * A vault's spending policies as this wallet's seat reads and files them. Only an act that sets a policy is given the
 * filing door, which signs with the seat; a payment, or an approval of another seat's policy, files none.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { filedTogetherThrough } from 'vaults-web-shared/policies-filed-together.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { readsJoinedIn } from 'vaults-web-shared/sealed-store-reach.js';
import { spendingPoliciesFor, type SpendingPoliciesReach } from 'vaults-web-shared/spending-policies-reach.js';

import { type CompanyReach } from './company-reach.js';
import { StepRefused } from './definition.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';

/**
 * Files one version of a policy's sealed record through the step's view, signed with this wallet's seat and judged as
 * every company record it files is, with its entry.
 */
const policyFiledBy =
  (r: CompanyReach) =>
  async (rec: SealedCompanyRecord): Promise<void> => {
    const judge = r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster);
    const secret = r.seat.signingSecret as Hex;
    await new HttpCompanyRecordStore(r.accountId, readsJoinedIn(r.stepView, stopsFor(r)), secret, judge).put(rec);
  };

/**
 * Many versions of policies' sealed records filed as one checked batch through the step's view, each signed with this
 * wallet's seat and sent with its entry (`filedTogetherThrough`).
 */
const policiesFiledTogetherBy =
  (r: CompanyReach): NonNullable<SpendingPoliciesReach['fileEach']> =>
  (recs) =>
    filedTogetherThrough(
      r.accountId,
      r.stepView,
      r.seat.signingSecret as Hex,
      r.judges.filingJudgeFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
      stopsFor(r)
    )(recs);

/**
 * The company's spending policies as this wallet's seat reads them; with `files`, a version it files is signed and
 * entered, alone or as one checked batch. A chain read this wallet cannot make refuses the step in the wallet's words.
 */
export const policiesInTheWallet = (
  r: CompanyReach,
  o: { readonly files?: true } = {}
): NonNullable<CompanyRecordsHere['spendingPolicies']> =>
  spendingPoliciesFor({
    accountId: r.accountId,
    leaf: r.leaf,
    companyKey: r.companyKey,
    records: r.records,
    keys: (input) => r.builder.spendingPolicyKeys(input),
    keysOfEach: (pairs) => r.builder.spendingPolicyKeysOfEach(pairs),
    roles: async (asked) => {
      if (r.chain.roles === undefined) throw new Error("this wallet cannot read the account's entries.");
      const read = await r.chain.roles(r.account, r.label, asked);
      if ('key' in read) throw new StepRefused(read);
      return { roles: read };
    },
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
    ...(o.files === true ? { file: policyFiledBy(r), fileEach: policiesFiledTogetherBy(r) } : {})
  });
