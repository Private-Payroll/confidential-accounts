/** A company the service made, given its signers as a roster record one of its seats filed, for tests that read the roster on a device. */
import { identityFromSecret } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { openAccount } from 'vaults-core/core/account.js';
import { type Hex, signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import { sealRoster } from 'vaults-core/core/roster-record.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import { signVaultKeys } from 'vaults-core/core/vault-keys.js';
import { type SealedCompanyRecord, signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';

import {
  type CompanyWithADirectory,
  directorySeats,
  leavesOfTheContract,
  noRetirementOnChain
} from './directory-seats.js';
import { invitedSeatsOfTheTestChain, proposalIdentityOfTheContract } from './invitation-approved.js';
import { aCompanysRecords, barOnATestChain } from './record-tree-double.js';

/**
 * Files `seats`' entries in `accountId`'s directory, each under the signing key its secret makes, and the company's signers as a roster record the first of them filed.
 * @returns the company as a device is served it, and what a device reads to believe it.
 */
export async function aRosterASeatFiled(
  at: CompanyWithADirectory,
  accountId: string,
  viewingKey: Hex,
  seats: readonly {
    readonly signerId: string;
    readonly person: string;
    readonly signingSecret: string;
    readonly n: number;
  }[]
) {
  const dir = directorySeats();
  /* Each entry's proof sealed under the company's own viewing key, which every member's device here opens it with. */
  const held: string[] = [];
  for (const s of seats) held.push(await dir.claimOn(at, accountId, s.person, s.signingSecret, s.n, viewingKey));
  const rec0 = (await at.read((r) => r.getAccount()))!;
  if (rec0.companyLabel == null || rec0.contractAddress == null)
    throw new Error('the company has no label or address yet');
  const label = rec0.companyLabel;
  const address = accountAddressFrom(rec0.contractAddress);
  const opened = openAccount(rec0, viewingKey, null);
  const signers = opened.signers.map((x) => {
    const i = seats.findIndex((s) => s.signerId === x.id);
    if (i < 0) return x;
    const s = seats[i]!;
    const identity = identityFromSecret(new Uint8Array(32).fill(s.n));
    const committeeKey = committeeKeyFor(identity, label);
    const statement = signRecordsKey(identity, label, address, new Uint8Array(32).fill((s.n + 100) % 256), held[i]!);
    return {
      ...x,
      leafCommitment: held[i]! as Hex,
      vaultKeys: signVaultKeys(
        accountId,
        x.id,
        {
          committeeKey,
          recordsKey: statement.recordsKey as Hex,
          recordsKeyStatement: statement.signature as Hex,
          recordsKeySeat: held[i]! as Hex
        },
        s.signingSecret as Hex
      )
    };
  });
  const roster: SealedCompanyRecord = signCompanyFiling(
    sealRoster(accountId, { name: opened.name, signers }, 1, rec0.keyEpoch, viewingKey),
    seats[0]!.signingSecret as Hex
  );
  /* The company's records: what each seat files is entered here by that seat, after the first batch the first seat anchored with the roster in it. */
  /* The first seat's own committee key, which held the account from its deploy on that seat's device. */
  const foundingCommittee = committeeKeyFor(identityFromSecret(new Uint8Array(32).fill(seats[0]!.n)), label);
  const records = aCompanysRecords(accountId, {
    seat: held[0]!,
    signingSecret: seats[0]!.signingSecret as Hex,
    records: [roster],
    committee: [foundingCommittee],
    /* The first seat's own entry, the directory version anchored with that batch: the one that lets a device judge who anchored it. */
    directory: (await at.read((r) => r.directoryFilingsOf())).slice(0, 1)
  });
  return {
    records,
    /** The company as the service serves it to a page: its account record, and its roster record beside it. */
    served: async (): Promise<SealedAccount & { roster: SealedCompanyRecord }> => ({
      ...(await at.read((r) => r.getAccount()))!,
      roster
    }),
    roster,
    seats: held,
    /** The directory as filed, and the stand-in for the chain's read: the account holds every seat claimed. */
    reads: {
      anchored: records.anchored,
      filings: () => at.read((r) => r.directoryFilingsOf()),
      /* What a device's vault worker makes of each entry's opening, with the account's own compiled `signerLeaf`. */
      leaves: leavesOfTheContract,
      /* The account carried no removal: no seat here is retired. */
      retiredOnChain: noRetirementOnChain,
      /* A seat invitation's proposal, as a device's vault worker makes it with the account's own functions. */
      proposalIdentity: proposalIdentityOfTheContract,
      invitedSeats: invitedSeatsOfTheTestChain,
      holders: async () => {
        const c = (await dir.directoryChain(accountId, held))!;
        /*
         * The approvals a change of who is seated needs, as the test's chain holds them: refused where it names none. A bar
         * above the threshold is the policy bar the chain stores; at the threshold, none is stored.
         */
        const seatBar = barOnATestChain(c);
        return {
          ...c.seats,
          approvals: c.approvals,
          vaultThresholds: [],
          policyBar: seatBar > c.approvals ? seatBar : null,
          seatBar,
          adoptedVaults: [],
          founding: held[0]!,
          foundingCommittee: [c.seats.committee[0]!],
          account: address
        };
      }
    },
    filer: signingPublicKeyOf(seats[0]!.signingSecret as Hex)
  };
}
