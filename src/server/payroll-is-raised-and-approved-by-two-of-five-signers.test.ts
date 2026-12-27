/**
 * Payroll is drawn, raised, approved and charged by two of a company's five signers, and no request is sent to the service as any of the other three.
 * Over real HTTP on the chain's stand-in, which runs none of the contract's circuits; the two comes from the vault's spending policy.
 */
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import { type Hex, newWrappingKeypair, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { buildRetryRun, buildRun, rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { aVaultHolding } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { legToPayHere } from 'vaults-web-shared/payments-made-here.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { admitHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { chargeTheRunHere } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { anchoredOver } from 'vaults-web-shared/testing/record-tree-double.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { directoryHere } from 'vaults-web-shared/vault-page-doors.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  acmeDirectoryDeps,
  askedBy,
  fromAda,
  offline,
  ORIGIN,
  readCompany
} from './a-company-of-two-seats.test-support.js';
import {
  acmeChain,
  aCompanyWhoseSignersChange,
  ADA,
  ADDRESS,
  anchorDoorsOf,
  api,
  apiAs,
  aPolicyFiledBy,
  attestedByTheRoster,
  BO,
  chargedOnChain,
  CO,
  CY,
  deviceOf,
  KEY,
  LABEL,
  oneOffRecordsOf,
  type Seat,
  seatOf,
  seatsOnTheChain,
  sendAs,
  VAULT
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import { chargingOn } from './a-run-charged-on-a-signers-device.test-support.js';

const { pureCircuits } = await import('vaults-contracts/account');

const DEE = seatOf('dee', 4, LABEL, ADDRESS, CO, ADA);
const ELI = seatOf('eli', 5, LABEL, ADDRESS, CO, ADA);
aCompanyWhoseSignersChange(2, [DEE, ELI]);

const NOW = BigInt(Math.floor(Date.now() / 1000));
const NETWORK = theNetwork();
const peopleOn = (s: Seat): PeopleDevice => ({
  company: ACME,
  signingSecret: s.signingSecret,
  signedInAs: s.person,
  view: listsOver(sendAs(s.person), ACME.id),
  writes: writesOver(sendAs(s.person)),
  directory: acmeDirectory,
  network: NETWORK,
  claimRefusal: signedClaimRefusal,
  entered: s.entered
});
/** A payee invited by Ada, who accepts and is admitted. */
const aPayee = async (n: number): Promise<void> => {
  const address = payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
  const code: JoinCode = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, `usr_${n}`, {
    kind: 'payee',
    address,
    payslipKey: newWrappingKeypair().publicKey
  });
  const made = await inviteHere(
    ACME,
    ADA,
    'employee',
    {
      name: `Payee ${n}`,
      email: `payee${n}@acme.co`,
      title: 'Engineer',
      asset: TEST_NETWORK_COLOUR,
      baseAmount: 700000n + BigInt(n),
      classification: 'full-time' as const,
      startDate: '2026-10-01'
    },
    ORIGIN,
    writesOver(fromAda)
  );
  const accepted = await acceptAsPayeeHere(await openInvitationHere(made.link, sendAs(null)), code, sendAs(`usr_${n}`));
  const here = (await readPeopleHere(peopleOn(ADA))).people.find((p) => p.person.id === made.person)!;
  await admitHere(peopleOn(ADA), here, accepted.fingerprint);
};
const checkedBy = new Map<string, ReturnType<typeof checkedHeadsInMemory>>();
/** `s`'s device's whole company records: its directory, its people and runs, and the one-offs and payments it reads. */
const payrollRecordsOf = (s: Seat): CompanyRecordsHere & { readonly proposals: () => Promise<SealedProposal[]> } => {
  const checked = checkedBy.get(s.seat) ?? checkedBy.set(s.seat, checkedHeadsInMemory()).get(s.seat)!;
  const directory = (asked?: RecordsAsked) =>
    directoryHere(
      {
        ...acmeDirectoryDeps(),
        attested: attestedByTheRoster(s),
        anchored: anchoredOver(apiAs(s.person), CO, acmeChain.read, undefined, undefined, checked)
      },
      asked
    );
  return {
    ...oneOffRecordsOf(s),
    directory,
    people: () => readPeopleHere(peopleOn(s)),
    runs: async () => await readCompany((reads) => reads.listRuns()),
    proposals: async () => await readCompany((reads) => reads.listProposals()),
    checked: async () => {
      await directory();
      return checked.read(CO);
    },
    roundIdentity: pureCircuits,
    policy: async () => ({ threshold: 1, limitsByRole: {} })
  };
};
const raisingOn = (s: Seat): LegRaiseDoors => {
  const device = deviceOf(s);
  return {
    service: device.service,
    builder: device.builder,
    material: device.material,
    handOver: device.handOver,
    accountId: CO,
    records: payrollRecordsOf(s),
    holdings: aVaultHolding(),
    filing: { seat: s.seat, keyEpoch: 0, salt: () => toHex(randomBytes(32)), newId: () => newProposalId() },
    company: { account: ADDRESS, label: LABEL },
    runs: {
      detailsOf: vaultDetails,
      runPayload: pureCircuits.runPayload,
      proposalIdOf: pureCircuits.proposalIdOf,
      noVault: pureCircuits.noVault,
      retrySaltOf: pureCircuits.retrySaltOf,
      buildRun,
      buildRetryRun,
      rootOfPayments
    },
    waitMs: 50,
    everyMs: 10,
    sleep: async () => undefined,
    recorded: { entered: s.entered, anchor: () => anchorTheRecordsHere(throughAView(anchorDoorsOf(s))) }
  };
};
const PAYING = {
  detailsOf: vaultDetails,
  runPayload: pureCircuits.runPayload,
  proposalIdOf: pureCircuits.proposalIdOf,
  paidAmong: async () => null
};
/** The vault's policy for the settlement currency: one period holding the run's window, and two approvals a run. */
const TWO_APPROVALS = {
  bands: [
    { ceiling: '1000000000', approvals: '2' },
    { ceiling: '2000000000', approvals: '2' },
    { ceiling: '3000000000', approvals: '2' },
    { ceiling: '4000000000', approvals: '2' }
  ],
  periodLimit: '100000000000',
  periodStart: String(NOW - 3_600n),
  periodLength: '864000'
};

describe('TWO OF FIVE SIGNERS RUN THE PAYROLL, AND THE SERVICE IS SENT NOTHING AS THE OTHER THREE', () => {
  it('Ada draws and raises the run, Bo approves and charges it, at two approvals, with no request sent as Cy, Dee or Eli', async () => {
    expect(seatsOnTheChain()).toHaveLength(5);
    await aPolicyFiledBy(ADA, [ADA, BO, CY, DEE, ELI], { terms: TWO_APPROVALS, asset: TEST_NETWORK_COLOUR });
    await aPayee(81);
    await aPayee(82);
    const from = askedBy.length;
    for (const s of [CY, DEE, ELI]) offline.add(s.person);
    try {
      const run = await drawRunHere(
        {
          view: viewOver(api(ADA.person), CO),
          accountId: CO,
          viewingKey: KEY,
          keyEpoch: 0,
          signingSecret: ADA.signingSecret as Hex,
          company: { account: ADDRESS, label: LABEL },
          records: payrollRecordsOf(ADA),
          by: ADA.person,
          entered: ADA.entered
        },
        { period: '2031-02' }
      );
      const round = await raiseRunOnDevice(raisingOn(ADA), {
        runId: run.id,
        viewingKey: KEY,
        vault: VAULT,
        opensAt: String(NOW + 3_600n),
        closesAt: String(NOW + 7_200n)
      });
      /* RED WHEN: the device stops reporting the raised run with the one approval the stand-in chain recorded for the raiser. The chain's own
       * counting of the raiser's approval is pinned against the contract in contracts/test/payroll-is-approved-by-two-of-five-seats.test.ts. */
      expect(round.approvalCount).toBe(1);
      const bos = payrollRecordsOf(BO);
      const approved = await approveOnDevice({ ...deviceOf(BO), records: bos }, { round, viewingKey: KEY });
      expect(approved.approvalCount).toBe(2);
      const toPay = await legToPayHere(bos, CO, run.id, KEY, PAYING);
      const charged = await chargeTheRunHere(chargingOn(BO, bos), toPay);
      expect(charged.state).toBe('charged');
      expect(chargedOnChain.has(String(toPay.order.proposal).toLowerCase())).toBe(true);
    } finally {
      for (const s of [CY, DEE, ELI]) offline.delete(s.person);
    }
    /* RED WHEN: any step of drawing, raising, approving or charging the payroll sends anything as a signer who took no part. */
    expect(new Set(askedBy.slice(from))).toEqual(new Set(['ada', 'bo']));
  }, 170_000);
});
