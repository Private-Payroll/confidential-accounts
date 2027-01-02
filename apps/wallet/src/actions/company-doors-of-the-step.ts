/** What a step reads and changes the company with: its lists, the records it files and its governance calls. */
import { SERVED, servedOr } from 'vaults-core/core/company-records-served.js';
import { type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import type { GovernanceDoors } from 'vaults-web-shared/company-change-on-device.js';
import { withCompanyKeys } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import type { ListsView } from 'vaults-web-shared/people-read-here.js';
import { signerMaterialOf } from 'vaults-web-shared/private-state.js';
import { manifestFollowing, type ManifestService, recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { type RosterDoors } from 'vaults-web-shared/roster-here.js';
import { firstFiledThrough } from 'vaults-web-shared/roster-through-the-view.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';

import { approversHere, runsOutrunHere } from './approvers-here.js';
import type { CompanyReach } from './company-reach.js';
import { type Handed, handOverMarked } from './hand-over-in-the-wallet.js';
import { stopsFor } from './leaving-read-in-the-wallet.js';
import { policiesInTheWallet } from './policy-doors-in-the-wallet.js';

/** The company's lists, records and hand-overs, each read through the step's view as it is when asked. */
export const listsOfTheStep = (r: Pick<CompanyReach, 'stepView'>): ListsView =>
  Object.freeze<ListsView>({
    list: (kind) => r.stepView.current().list(kind),
    records: (asked) => r.stepView.current().records(asked),
    handovers: (people) => r.stepView.current().handovers(people),
    vendorHandovers: (vendors) => r.stepView.current().vendorHandovers(vendors)
  });

/** The company's proposals, as the step's view lists them. */
export const proposalsInTheView = (r: Pick<CompanyReach, 'stepView'>) => async (): Promise<SealedProposal[]> => {
  const listed: unknown = await r.stepView.current().list('proposals');
  return servedOr(
    SERVED.proposals,
    listed,
    (cause) => new Error("the service did not answer with the company's proposals", { cause })
  );
};

/** The company's payroll runs as the service lists them. Refused when the service answers with something else. */
export const runsInTheView = (r: Pick<CompanyReach, 'stepView'>) => async () =>
  servedOr(
    SERVED.runs,
    await r.stepView.current().list('runs'),
    (cause) => new Error("the service did not answer with the company's payroll runs", { cause })
  );

/** Enters records through the view the step holds at that moment, so the view knows about its own writes. */
export const manifestOfTheStep = (r: Pick<CompanyReach, 'stepView'>): ManifestService => manifestFollowing(r.stepView);

/**
 * Enters each record this seat files, signed with the seat's own key. Enters nothing more once a removal of this seat
 * is approved (`stopsFor`).
 */
export const enteredFor = (r: CompanyReach) =>
  recordsEnteredFor(manifestOfTheStep(r), r.accountId, r.seat.signingSecret, stopsFor(r));

/**
 * The records that a change of signers reads. It reads the spending policies and files none, and it refuses to read a
 * payroll run's own records.
 */
export const governanceRecordsFor = (r: CompanyReach): CompanyRecordsHere => {
  const notRead = (what: string) => (): never => {
    throw new Error(`a change to who is seated reads no ${what}.`);
  };
  return {
    directory: r.judges.directoryHereFor(r.accountId, r.label, r.account, r.companyKeys, r.roster),
    people: notRead('person of the company'),
    state: (id) => firstFiledThrough(r.stepView, r.accountId, 'state', id),
    runs: runsInTheView(r),
    proposals: proposalsInTheView(r),
    roundsOnChain: (chainIds) =>
      r.builder.roundsOnChain({ account: r.account, indexer: r.chain.indexer, chainIds, seat: r.seat.signingSecret }),
    payments: {
      paidOnceOf: notRead('payment'),
      paidMovementOf: notRead('payment'),
      read: notRead('payment'),
      payKeyCircuits: {
        earlierSecretOf: notRead('pay key'),
        payKeyCommitmentOf: notRead('pay key'),
        assetBlindingOf: notRead('pay key')
      }
    },
    roundIdentity: { runPayload: notRead('payroll run'), proposalIdOf: notRead('payroll run') },
    policy: notRead('payroll policy'),
    /* A table and not a function, so each entry refuses by itself. */
    oneOffs: {
      at: notRead('one-off payment'),
      keys: r.companyKeys,
      detailsOf: { shielded: notRead('one-off payment'), unshielded: notRead('one-off payment') },
      open: notRead('one-off payment'),
      treeOf: notRead('one-off payment')
    },
    /* Read and never filed: a removal needs the highest band of each vault's policy to count its approvers. */
    spendingPolicies: policiesInTheWallet(r)
  };
};

/**
 * What a change of signers is raised and approved with. The chain is read by this wallet, nothing the page says is
 * believed, and `handed` records that something was sent.
 */
export function governanceDoorsFor(
  r: CompanyReach,
  sleep: (ms: number) => Promise<void>,
  handed: Handed = { over: false },
  o: { readonly waitMs?: number; readonly everyMs?: number } = {}
): GovernanceDoors & { readonly roster: RosterDoors } {
  const entered = enteredFor(r);
  return {
    service: governedCallServiceThrough(r.stepView),
    builder: r.builder,
    material: signerMaterialOf(r.seat),
    accountId: r.accountId,
    records: governanceRecordsFor(r),
    leaves: r.judges.leavesFor(r.account),
    handOver: handOverMarked(r.handOver, handed),
    sleep,
    ...(o.waitMs === undefined ? {} : { waitMs: o.waitMs }),
    ...(o.everyMs === undefined ? {} : { everyMs: o.everyMs }),
    filing: {
      seat: r.leaf,
      keyEpoch: r.companyKeys.epoch,
      salt: () => toHex(randomBytes(32)),
      newId: () => newProposalId(),
      entered
    },
    approvers: () => approversHere(r, () => runsOutrunHere(r)),
    vaultName: (vault) => `the one whose address ends in ${vault.slice(-6)}`,
    roster: withCompanyKeys(
      {
        accountId: r.accountId,
        signingSecret: r.seat.signingSecret as Hex,
        label: r.label,
        account: r.account,
        reads: r.judges.rosterReadsFor(r.accountId, r.label, r.account),
        entered,
        view: r.stepView
      },
      r.companyKeys
    )
  };
}
