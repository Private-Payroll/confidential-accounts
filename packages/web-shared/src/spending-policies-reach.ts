/**
 * A vault's spending policies as one seat reads them: the one door the wallet and the page read them through. It files
 * one only through a door its caller hands it, which only the wallet's acts that set a policy do.
 */
import type { Hex } from 'vaults-core/core/crypto.js';
import { fromCompanyWire } from 'vaults-core/midnight/sealed-record-wire.js';
import { SPENDING_POLICY_KIND } from 'vaults-core/midnight/spending-policy-record.js';

import { grantsHere, grantsReadWith, policyReadersIn } from './purpose-wraps.js';
import type { CompanyRecordAsked } from './records-source.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';
import { fieldOf } from './sealed-store-answers.js';
import { chainReadThroughTheWallet } from './spending-policy-here.js';
import { type SpendingPoliciesHere } from './spending-policy-read-here.js';
import { deviceSignerFrom, type DirectoryRead } from './vault-page-doors.js';

/** What the policies are read through: the seat and the company's key that opens them, the service, the worker's keys, the chain's entries, the directory, and the filing doors where they are given: one version at a time, and many as one checked batch. */
export interface SpendingPoliciesReach {
  readonly accountId: string;
  readonly leaf: string;
  readonly companyKey: Hex;
  /** The company's records, read through its view: every version of a record asked with `every`. */
  readonly records: (asked: readonly CompanyRecordAsked[]) => Promise<readonly unknown[]>;
  readonly keys: SpendingPoliciesHere['keys'];
  readonly keysOfEach?: SpendingPoliciesHere['keysOfEach'];
  /** What the company's account holds under each key asked, as the person's own wallet reads it from the chain. */
  readonly roles: Parameters<typeof chainReadThroughTheWallet>[0];
  readonly directory: DirectoryRead;
  readonly file?: SpendingPoliciesHere['file'];
  readonly fileEach?: SpendingPoliciesHere['fileEach'];
}

/**
 * Every version of a policy's sealed record as the service holds it, each judged where it is used, with this seat's key
 * to open them, the contract's keys, and what the chain holds under each. Filing is refused unless a door is given.
 */
export const spendingPoliciesFor = (r: SpendingPoliciesReach): NonNullable<CompanyRecordsHere['spendingPolicies']> => {
  const me = deviceSignerFrom(r.leaf, r.companyKey);
  return {
    versions: async (id) => {
      const [answer] = await r.records([{ kind: SPENDING_POLICY_KIND, id, every: true }]);
      const versions = fieldOf(answer, 'versions');
      return Array.isArray(versions)
        ? versions.map(
            (m: unknown) => fromCompanyWire(m, { company: r.accountId, kind: SPENDING_POLICY_KIND, id }).sealed
          )
        : [];
    },
    file:
      r.file ??
      (async () => {
        throw new Error("a payment, or an approval of another seat's policy, files no spending policy.");
      }),
    ...(r.file === undefined || r.fileEach === undefined ? {} : { fileEach: r.fileEach }),
    me: { signerId: me.signerId, wrappingSecret: me.wrappingSecret },
    keys: (input) => r.keys(input),
    ...(r.keysOfEach === undefined ? {} : { keysOfEach: r.keysOfEach }),
    onChain: chainReadThroughTheWallet(r.roles),
    /* The read grants as this seat's device believes them, from the directory every reader reads: the readers given `policy`. */
    grantReaders: async () =>
      policyReadersIn(
        await grantsHere({
          accountId: r.accountId,
          versions: grantsReadWith(r.records, r.accountId),
          directory: r.directory,
          me: { signerId: me.signerId, wrappingSecret: me.wrappingSecret }
        })
      )
  };
};
