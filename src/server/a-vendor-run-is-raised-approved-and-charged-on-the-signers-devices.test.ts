/**
 * A vendor run is raised, approved and charged on the signers' devices as payroll is, and nothing the service is sent or keeps names a vendor.
 * A vendor's terms changed under a raised run make it refused at the approval. Over real HTTP, on a chain stand-in that runs none of the contract's circuits.
 */
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { describe, expect, it, vi } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { signJoinCode } from 'midnight-identity/profile/join-code';
import { canonical, type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import { openSealedRun } from 'vaults-core/core/run-legs.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { buildRetryRun, buildRun, rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { aVaultHolding } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import type { RoundOnThePage } from 'vaults-web-shared/governed-call-on-device.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { legPaymentsHere } from 'vaults-web-shared/material-made-here.js';
import { periodsPastDraftHere } from 'vaults-web-shared/payees-here.js';
import { legToPayHere } from 'vaults-web-shared/payments-made-here.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { withdrawOnDevice } from 'vaults-web-shared/proposal-withdrawn-on-device.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { chargeTheRunHere } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import { type CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { anchoredOver } from 'vaults-web-shared/testing/record-tree-double.js';
import { listsOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import { admitVendorHere, changeVendorHere, readVendorsHere } from 'vaults-web-shared/vendors-on-device.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  acmeDirectoryDeps,
  fromAda,
  ORIGIN,
  readCompany,
  wire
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
  CO,
  CY,
  deviceOf,
  KEY,
  LABEL,
  oneOffRecordsOf,
  type Seat,
  sendAs,
  VAULT
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import { chargingOn } from './a-run-charged-on-a-signers-device.test-support.js';

const { pureCircuits } = await import('vaults-contracts/account');

aCompanyWhoseSignersChange();

const NOW = BigInt(Math.floor(Date.now() / 1000));
const NETWORK = theNetwork();
const addressOf = (n: number) => payeeFor(n.toString(16).padStart(2, '0').repeat(32), NETWORK).bech32;
const MONTHLY = { kind: 'monthly' as const, asset: TEST_NETWORK_COLOUR, amount: 90000n };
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
/** A vendor paid monthly, added by `address` (paid at it at once, no payslip key) or invited by link and admitted on their fingerprint. */
const aVendor = async (n: number, how: 'address' | 'link'): Promise<string> => {
  const made = await inviteHere(
    ACME,
    ADA,
    'vendor',
    {
      name: `Vendor ${n}`,
      email: `vendor${n}@vendors.co`,
      startDate: '2026-10-01',
      terms: MONTHLY,
      network: NETWORK,
      ...(how === 'address' ? { address: addressOf(n) } : {})
    },
    ORIGIN,
    writesOver(fromAda),
    { vendors: () => readVendorsHere(peopleOn(ADA)) }
  );
  if (how === 'link') {
    const code = signJoinCode(identityFromSecret(new Uint8Array(32).fill(n)), LABEL, made.person!, {
      kind: 'payee',
      address: addressOf(n),
      payslipKey: 'cd'.repeat(32)
    });
    const { fingerprint } = await acceptAsPayeeHere(
      await openInvitationHere(made.link, sendAs(null)),
      code,
      sendAs(`usr_v${n}`)
    );
    const read = await readVendorsHere(peopleOn(ADA));
    await admitVendorHere(
      peopleOn(ADA),
      [...read.vendors, ...read.notPayable.map((x) => x.here)].find((v) => v.vendor.id === made.person)!,
      fingerprint
    );
  }
  return made.person!;
};
const checkedBy = new Map<string, ReturnType<typeof checkedHeadsInMemory>>();
/** `s`'s device's whole company records: its directory, its people, its vendors and runs, and the one-offs and payments it reads. */
const recordsOf = (s: Seat): CompanyRecordsHere & { readonly proposals: () => Promise<SealedProposal[]> } => {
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
    vendors: () => readVendorsHere(peopleOn(s)),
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
const drawingOn = (s: Seat) => ({
  view: viewOver(api(s.person), CO),
  accountId: CO,
  viewingKey: KEY,
  keyEpoch: 0,
  signingSecret: s.signingSecret as Hex,
  company: { account: ADDRESS, label: LABEL },
  records: recordsOf(s),
  by: s.person,
  entered: s.entered
});
const raisingOn = (s: Seat): LegRaiseDoors => {
  const device = deviceOf(s);
  return {
    service: device.service,
    builder: device.builder,
    material: device.material,
    handOver: device.handOver,
    accountId: CO,
    records: recordsOf(s),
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
/** The vault's policy for the settlement currency: one period holding every window here, and two approvals a run. */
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
const raiseOn = (s: Seat, runId: string) =>
  raiseRunOnDevice(raisingOn(s), {
    runId,
    viewingKey: KEY,
    vault: VAULT,
    opensAt: String(NOW + 3_600n),
    closesAt: String(NOW + 7_200n)
  });

let byAddress: string;
let byLink: string;

describe("A VENDOR RUN IS RAISED, APPROVED AND CHARGED THROUGH THE SIGNERS' OWN DOORS", () => {
  it("drawn on Ada's device, raised there, approved on Bo's and charged there, paying each vendor their terms, the one added by address with no payslip", async () => {
    await aPolicyFiledBy(ADA, [ADA, BO, CY], { terms: TWO_APPROVALS, asset: TEST_NETWORK_COLOUR });
    byAddress = await aVendor(85, 'address');
    byLink = await aVendor(86, 'link');
    const from = wire.length;
    const run = await drawRunHere(drawingOn(ADA), { period: '2031-03', list: 'vendors' });
    expect(run.employees.map((e) => e.id).sort()).toEqual([byAddress, byLink].sort());
    /* RED WHEN: the payments a vendor run's leg would make are worked out from the employees, before it is raised. */
    expect((await legPaymentsHere(recordsOf(ADA), CO, run.id, KEY)).payments).toHaveLength(2);
    /* RED WHEN: the raise checks a vendor run against the employees, where its vendors are nobody. */
    const round = await raiseOn(ADA, run.id);
    expect(round.approvalCount).toBe(1);
    const bos = recordsOf(BO);
    /* RED WHEN: the approval checks a vendor run against the employees, or does not read its vendors' terms. */
    const approved = await approveOnDevice({ ...deviceOf(BO), records: bos }, { round, viewingKey: KEY });
    expect(approved.approvalCount).toBe(2);
    /* RED WHEN: the payout material is made for a vendor run from the employees, or a vendor with no payslip key stops it. */
    const toPay = await legToPayHere(bos, CO, run.id, KEY, PAYING);
    expect(toPay.order.payments.map((p) => p.amount)).toEqual(['90000', '90000']);
    expect((await chargeTheRunHere(chargingOn(BO, bos), toPay)).state).toBe('charged');
    /* RED WHEN: a vendor run's filing, raise, approval or charge sends or keeps a vendor's id, address or name where the service reads it. */
    /* A device reads a vendor's entry by its record's name, as every record is read; the run's filing and its proposal's name none. */
    const sent = wire
      .slice(from)
      .filter((w) => / \/api\/(accounts\/[^/ ]+\/runs|proposals\/|accounts\/[^/ ]+\/proposals)/u.test(w))
      .join('\n');
    const kept = canonical({
      run: await readCompany((reads) => reads.getRun(run.id)),
      proposals: await readCompany((reads) => reads.listProposals())
    });
    for (const said of [
      byAddress,
      byLink,
      addressOf(85),
      addressOf(86),
      addressOf(85).slice(-24),
      addressOf(86).slice(-24),
      'Vendor 85',
      'Vendor 86',
      'vendor85@vendors.co'
    ]) {
      expect(sent, said).not.toContain(said);
      expect(kept, said).not.toContain(said);
    }
    expect(openSealedRun((await readCompany((reads) => reads.getRun(run.id)))!, KEY).list).toBe('vendors');
  }, 170_000);

  it("RED WHEN: a raised vendor run is approved after the vendor's terms changed; withdrawn and drawn again as its repeat, it is raised and approved at the new terms", async () => {
    /* March's run is still open on the test's chain, so the vendor whose terms change is on April's run only. */
    const changing = await aVendor(87, 'address');
    const PAID_IN_MARCH_ONLY = { employeeIds: [byAddress, byLink], reason: 'Paid on the March run, still open' };
    const run = await drawRunHere(drawingOn(ADA), {
      period: '2031-04',
      list: 'vendors',
      employeeIds: [changing],
      skipPending: PAID_IN_MARCH_ONLY
    });
    const round: RoundOnThePage = await raiseOn(ADA, run.id);
    const pastDraft = () => periodsPastDraftHere(recordsOf(ADA), CO, KEY, new Date(), 'vendors');
    const read = await readVendorsHere(peopleOn(ADA));
    await changeVendorHere(
      peopleOn(ADA),
      read.vendors.find((v) => v.vendor.id === changing)!,
      { terms: { ...MONTHLY, amount: 95000n } },
      pastDraft
    );
    await expect(
      approveOnDevice({ ...deviceOf(BO), records: recordsOf(BO) }, { round, viewingKey: KEY })
    ).rejects.toThrow(/their terms are 95000 a month/u);
    /* The test's chain keeps this machine's time, the time the run's window was set an hour ahead of. */
    await withdrawOnDevice(
      { ...deviceOf(ADA), records: recordsOf(ADA) },
      { round, viewingKey: KEY, chainTime: async () => Date.now() }
    );
    const again = await drawRunHere(drawingOn(ADA), {
      period: '2031-04',
      list: 'vendors',
      employeeIds: [changing],
      skipPending: PAID_IN_MARCH_ONLY,
      repeats: { runIds: [run.id], reason: "Vendor 87's terms changed" }
    });
    expect(again.employees.find((e) => e.id === changing)?.amount).toBe(95000n);
    const second = await raiseOn(ADA, again.id);
    expect(
      (await approveOnDevice({ ...deviceOf(BO), records: recordsOf(BO) }, { round: second, viewingKey: KEY }))
        .approvalCount
    ).toBe(2);
  }, 170_000);
});
