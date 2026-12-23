/**
 * A test builder for a company's runs and proposals as a signer's device reads them from its records.
 * Only the runs, the proposals and where each round stands are read: asking for anything else throws.
 */
import { pureCircuits } from 'vaults-contracts/account';
import type { AssetRegistry } from 'vaults-core/core/assets.js';
import { newSigningKeypair, type Sealed } from 'vaults-core/core/crypto.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import type { SealedProposal, SealedRun } from 'vaults-core/core/types.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { runsFiledBy } from 'vaults-core/testing/runs-a-seat-filed.js';

import type { CompanyRecordsHere } from '../run-rebuilt-here.js';
import type { DirectoryHere } from '../vault-page-doors.js';
import { noOneOffsHere } from './no-one-offs.js';
import { everyRunAndProposalEntered, heldEntering, roundsOnATestChain } from './record-tree-double.js';

/** A company as it is read here: its runs and its proposals. */
interface RunsAndProposalsKept {
  read<T>(
    fn: (reads: { listRuns(): Promise<SealedRun[]>; listProposals(): Promise<SealedProposal[]> }) => Promise<T>
  ): Promise<T>;
}

/** The seat that holds the account in a one-seat directory, and its committee key. */
export const ONE_SEAT = '4e'.repeat(32);
export const ONE_SEATS_COMMITTEE = { tag: 'schnorr', value: '7a'.repeat(32) };

/** A company's directory as a device reads it when its one seat, `person`'s signing with `signingKey`, holds the account. */
export const aOneSeatDirectory = async (
  company: string,
  person: string,
  signingKey: string,
  seat: string = ONE_SEAT
): Promise<DirectoryHere> => ({
  dir: {
    company,
    version: 1,
    seats: [
      {
        seat,
        person,
        signingKey,
        wrappingKey: 'ab'.repeat(32),
        committeeKey: ONE_SEATS_COMMITTEE,
        role: 'admin' as const,
        retired: null
      }
    ]
  },
  holders: {
    ...holdersAdopting([]),
    committee: [ONE_SEATS_COMMITTEE],
    seats: [seat],
    account: accountAddressFrom('ac'.repeat(32))
  },
  another: new Set<string>(),
  at: () => null,
  leafOf: () => null,
  retiredOnChain: () => null,
  records: await heldEntering(company)
});

/** The records of `company`, founded with `sealedState`, whose one seat is `person`'s, over what `kept` reads now. */
export const aCompanysRecordsReadHere = async (c: {
  readonly company: string;
  readonly person: string;
  readonly sealedState: Sealed;
  readonly registry: AssetRegistry;
  readonly kept: () => RunsAndProposalsKept;
  readonly openOnChain: () => Promise<readonly { readonly id: string; readonly approvals: number }[]>;
  readonly closedBy?: (chainId: string) => readonly string[];
}): Promise<CompanyRecordsHere> => {
  const founder = newSigningKeypair();
  const unread = async (): Promise<never> => {
    throw new Error("only the company's runs and proposals are read here");
  };
  const state = signedFoundingState(c.company, { keyEpoch: 0, sealed: c.sealedState }, founder.secret);
  return everyRunAndProposalEntered(
    {
      oneOffs: noOneOffsHere(),
      directory: () => aOneSeatDirectory(c.company, c.person, founder.publicKey),
      people: unread,
      state: async (id) => (id === '0' ? state : null),
      policy: unread,
      roundIdentity: pureCircuits,
      payments: {
        payKeyCircuits: pureCircuits,
        paidOnceOf: () => {
          throw new Error('not read here');
        },
        paidMovementOf: () => {
          throw new Error('not read here');
        },
        read: unread
      },
      runs: async () => runsFiledBy(await c.kept().read((r) => r.listRuns()), c.company, founder.secret),
      proposals: () => c.kept().read((r) => r.listProposals()),
      roundsOnChain: roundsOnATestChain(async () => [...(await c.openOnChain())], c.closedBy),
      registry: c.registry
    },
    c.company,
    [founder.secret],
    { seat: ONE_SEAT, signingSecret: founder.secret, records: [state], committee: [ONE_SEATS_COMMITTEE] }
  );
};
