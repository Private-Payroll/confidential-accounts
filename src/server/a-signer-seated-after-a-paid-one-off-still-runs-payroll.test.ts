import type { OneOff } from 'vaults-core/midnight/one-off-record.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import {
  anEmptyRun,
  factsReadingOnly,
  nothingPaidOf
} from 'vaults-web-shared/testing/a-round-as-a-one-off-test-reads-it.js';
import { throughAView } from 'vaults-web-shared/testing/anchor-doors-through-a-view.js';
import { describe, expect, it, vi } from 'vitest';

import type { CompanyReads } from '../db/company-at.js';
import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
vi.mock('midnight-identity/network', async (original) =>
  (await import('../testing/a-test-network.js')).aBuildForTheTestNetwork(original)
);
import { identityFromSecret } from 'midnight-identity';
import { type JoinCode, signJoinCode } from 'midnight-identity/profile/join-code';
import { type AssetId, assetIdHex } from 'vaults-core/core/assets.js';
import { canonical, type Hex, newWrappingKeypair, randomBytes, seal, toHex } from 'vaults-core/core/crypto.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import { purposeKey } from 'vaults-core/core/sealed-records.js';
import {
  newOneOffSeed,
  ONE_OFF_KIND,
  ONE_OFF_PURPOSE,
  ONE_OFF_SEALED_BYTES
} from 'vaults-core/midnight/one-off-record.js';
import {
  buildRetryRun,
  buildRun,
  paidMovementOfLeaf,
  paidOnceOfNonce,
  rootOfPayments
} from 'vaults-core/midnight/payout-tree.js';
import { companyRecordEntry, signedWithItsEntry } from 'vaults-core/midnight/record-manifest.js';
import type { RecordsAsked } from 'vaults-core/midnight/records-held.js';
import { type SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { aVaultHolding, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { HttpCompanyRecordStore } from 'vaults-web-shared/http-company-record-store.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { acceptAsPayeeHere, openInvitationHere } from 'vaults-web-shared/invitation-taken-on-device.js';
import { oneOffHere, oneOffsHere } from 'vaults-web-shared/one-off-here.js';
import { raiseOneOffHere } from 'vaults-web-shared/one-off-raised-here.js';
import { legToPayHere } from 'vaults-web-shared/payments-made-here.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { admitHere, type PeopleDevice, readPeopleHere } from 'vaults-web-shared/people-on-device.js';
import { approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { RAISE_CHECKS } from 'vaults-web-shared/raise-checks-here.js';
import { anchorTheRecordsHere } from 'vaults-web-shared/records-anchored-here.js';
import { chargeTheRunHere } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import { checkedAgainstTheRecordsAndTheWallet, type CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { signedClaimRefusal } from 'vaults-web-shared/signed-claim-refusal.js';
import { anchoredOver } from 'vaults-web-shared/testing/record-tree-double.js';
import { listsOver, storeReachOver, viewOver, writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { directoryHere, judgeIn } from 'vaults-web-shared/vault-page-doors.js';

import { theNetwork } from '../network-setting.js';
import {
  ACME,
  acmeDirectory,
  acmeDirectoryDeps,
  fromAda,
  keptNow,
  ORIGIN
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
  directoryOf,
  KEY,
  LABEL,
  oneOffRaiseDoorsOf,
  oneOffRecordsOf,
  paidOnChain,
  type Seat,
  sendAs,
  VAULT
} from './a-company-whose-signers-change-on-the-chain.test-support.js';
import { chargingOn, type ClearRunAsked } from './a-run-charged-on-a-signers-device.test-support.js';

const { pureCircuits } = await import('vaults-contracts/account');

/**
 * A one-off paid while the directory the raising device read did not yet hold Cy's seat is still the company's on Cy's own device.
 * The chain is the test's: it counts approvals and records a relayed charge, and neither proves a charge nor sums the vault's period.
 */

aCompanyWhoseSignersChange();

const NOW = BigInt(Math.floor(Date.now() / 1000));

/** A one-off from the vault, raised by Ada's device reading a directory that does not yet hold Cy's seat, then paid on the test's chain. */
const aOneOffPaidBeforeCyWasSeated = async (asset: AssetId, reason: string) => {
  const before = oneOffRaiseDoorsOf(ADA);
  const withoutCy: typeof before.records.directory = async (asked) => {
    const here = await before.records.directory(asked);
    return { ...here, dir: { ...here.dir, seats: here.dir.seats.filter((x) => x.seat !== CY.seat) } };
  };
  const round = await raiseOneOffHere(
    { ...before, records: { ...before.records, directory: withoutCy } },
    {
      vault: VAULT,
      asset,
      amount: 77n,
      form: 'private',
      payee: { ref: null, name: null, address: payeeFor('c9'.repeat(32), 'undeployed').bech32, network: 'undeployed' },
      reason,
      opensAt: NOW - 60n,
      closesAt: NOW + 86_400n,
      viewingKey: KEY
    }
  );
  const raised = (await oneOffsHere(oneOffRecordsOf(ADA), CO)).believed.find((o) => o.oneOff.proposal.id === round.id)!;
  /* The one-off is paid: the account records its once-mark and its leaf's movement. */
  paidOnChain.add(paidOnceOfNonce(raised.secrets.nonce).toLowerCase());
  paidOnChain.add(paidMovementOfLeaf(raised.tree.tree.leaves[0]!).toLowerCase());
  return raised;
};

/* ── payroll on the same company: its people, its runs, and a device's records of both ── */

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
/** A payee invited by Ada, who accepts and is admitted: paid in the test's settlement currency, as payroll pays. */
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
/** Where each seat's device keeps the heads of the company's records it checked. */
const checkedBy = new Map<string, ReturnType<typeof checkedHeadsInMemory>>();
/** `s`'s device's whole company records: its directory, its people and runs, and the one-offs and payments it reads. */
const payrollRecordsOf = (
  s: Seat
): CompanyRecordsHere & { readonly proposals: () => ReturnType<CompanyReads['listProposals']> } => {
  const checked = checkedBy.get(s.seat) ?? checkedBy.set(s.seat, checkedHeadsInMemory()).get(s.seat)!;
  const directory = (asked?: RecordsAsked) =>
    directoryHere(
      {
        ...acmeDirectoryDeps(),
        attested: attestedByTheRoster(s),
        anchored: anchoredOver(apiAs('ada'), CO, acmeChain.read, undefined, undefined, checked)
      },
      asked
    );
  return {
    ...oneOffRecordsOf(s),
    directory,
    people: () => readPeopleHere(peopleOn(s)),
    runs: async () => await keptNow.at(CO).read((r) => r.listRuns()),
    proposals: async () => await keptNow.at(CO).read((r) => r.listProposals()),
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
/** What a device builds a charge of a run with: the contract's own circuits, and nobody yet recorded paid. */
const PAYING = {
  detailsOf: vaultDetails,
  runPayload: pureCircuits.runPayload,
  proposalIdOf: pureCircuits.proposalIdOf,
  paidAmong: async () => null
};
/** Every charge `s`'s vault worker was asked to build, as it was asked. */
const clearRunsAsked: ClearRunAsked[] = [];

/**
 * A version 2 of the one-off filed as `id`, put by `by`'s seat: what it seals is made as the record's own seal makes a
 * one-off, with its label naming version 2, another amount and another seed - so it opens as a one-off of its own.
 */
const aSecondVersionPutBy = async (
  by: Seat,
  id: string,
  first: { readonly oneOff: OneOff }
): Promise<SealedCompanyRecord> => {
  const o = first.oneOff;
  const text = canonical({
    vault: o.vault,
    asset: o.asset,
    amount: '5',
    payee: { ref: null, name: o.payee.name, address: o.payee.address, network: o.payee.network },
    reason: o.reason,
    proposal: o.proposal,
    run: {
      opensAt: o.run.opensAt.toString(),
      closesAt: o.run.closesAt.toString(),
      required: o.run.required.toString()
    },
    seed: newOneOffSeed(),
    $label: { record: ONE_OFF_KIND, company: CO, id, version: 2 }
  });
  const rec: SealedCompanyRecord = {
    company: CO,
    kind: ONE_OFF_KIND,
    id,
    version: 2,
    keyEpoch: 0,
    wrapped: [],
    sealed: seal(
      text + ' '.repeat(ONE_OFF_SEALED_BYTES - new TextEncoder().encode(text).length),
      purposeKey(KEY, CO, ONE_OFF_PURPOSE)
    )
  };
  await new HttpCompanyRecordStore(
    CO,
    storeReachOver((path, init) => sendAs(by.person)(path, init), CO),
    by.signingSecret as Hex,
    async (asked) => judgeIn(await directoryOf(by)(asked))
  ).put(rec);
  const signed = signedWithItsEntry(rec, by.signingSecret as Hex);
  await by.entered.enter([companyRecordEntry(signed)]);
  await anchorTheRecordsHere(throughAView(anchorDoorsOf(by)));
  return signed;
};

/** The vault's policy for the settlement currency: one period holding both the one-off's window and the run's, and two approvals a run. */
const ONE_PERIOD = {
  bands: [
    { ceiling: '1000000000', approvals: '2' },
    { ceiling: '2000000000', approvals: '2' },
    { ceiling: '3000000000', approvals: '2' },
    { ceiling: '4000000000', approvals: '3' }
  ],
  periodLimit: '100000000000',
  periodStart: String(NOW - 3_600n),
  periodLength: '864000'
};

describe('A SIGNER SEATED AFTER A ONE-OFF WAS PAID STILL RAISES, APPROVES AND CHARGES PAYROLL', () => {
  it("CY'S DEVICE OPENS THE ONE-OFF RAISED BEFORE CY WAS SEATED, COUNTS ITS ENTRIES AS THE COMPANY'S, AND SUMS IT IN ITS PERIOD", async () => {
    const raised = await aOneOffPaidBeforeCyWasSeated(TEST_TOKEN, 'Invoice 2026-120');

    const cys = oneOffRecordsOf(CY);
    const read = await oneOffsHere(cys, CO);
    /* RED WHEN: a signer seated after a one-off cannot open it, so their device cannot say what the company paid from its vault in the period. */
    expect(read.unread).toEqual([]);
    expect(read.believed.find((o) => o.id === raised.id)?.tree.tree.root).toBe(raised.tree.tree.root);

    const made = await checkedAgainstTheRecordsAndTheWallet(
      cys,
      CO,
      anEmptyRun(CO, '2026-10'),
      KEY,
      nothingPaidOf(CO, TEST_TOKEN)
    );
    const unaccounted = RAISE_CHECKS.find((c) => c.name === 'unaccounted')!;
    /* RED WHEN: the paid one-off's two entries are unaccounted on Cy's device, which then refuses every payroll raise and approval. */
    expect(() =>
      unaccounted.check(
        { run: anEmptyRun(CO, '2026-10'), leg: `${TEST_TOKEN}:shielded`, made, filedBy: '', vault: '' },
        factsReadingOnly(cys.payments)
      )
    ).not.toThrow();
  }, 170_000);

  it("CY APPROVES ON ITS OWN DEVICE A PAYROLL RUN ADA RAISED FROM THAT VAULT, AND BUILDS ITS CHARGE AGAINST A PERIOD THAT HOLDS THE ONE-OFF AND RELAYS IT; THE TEST'S CHAIN ONLY RECORDS THE CHARGE, AND NEITHER PROVES IT NOR SUMS THE PERIOD", async () => {
    /* The vault's policy, sealed to the seats before Cy's; the one-off is raised and paid under it. */
    await aPolicyFiledBy(ADA, [ADA, BO], { terms: ONE_PERIOD, asset: TEST_NETWORK_COLOUR });
    const raised = await aOneOffPaidBeforeCyWasSeated(TEST_NETWORK_COLOUR, 'Invoice 2026-121');
    /* Cy is seated: the policy is filed again, sealed to Cy's seat too, so Cy's device reads it. */
    await aPolicyFiledBy(ADA, [ADA, BO, CY], { terms: ONE_PERIOD, asset: TEST_NETWORK_COLOUR });
    await aPayee(61);
    await aPayee(62);
    const runId = (
      await drawRunHere(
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
        { period: '2031-01' }
      )
    ).id;
    const round = await raiseRunOnDevice(raisingOn(ADA), {
      runId,
      viewingKey: KEY,
      vault: VAULT,
      opensAt: String(NOW + 3_600n),
      closesAt: String(NOW + 7_200n)
    });

    const cys = payrollRecordsOf(CY);
    /* RED WHEN: Cy's device, approving, finds the paid one-off's entries unaccounted (round-opened-here's check of what no round may), and refuses. */
    const approved = await approveOnDevice({ ...deviceOf(CY), records: cys }, { round, viewingKey: KEY });
    expect(approved.approvalCount).toBe(2);

    const toPay = await legToPayHere(cys, CO, runId, KEY, PAYING);
    const charged = await chargeTheRunHere(chargingOn(CY, cys, clearRunsAsked), toPay);
    const asked = clearRunsAsked.find((a) => a.run.proposal === toPay.order.proposal)!;
    /* RED WHEN: the period Cy's device charges the run against leaves the paid one-off out, so the chain would sum less than the vault paid. */
    expect(asked.runs.map((r) => r.root)).toContain(raised.tree.tree.root);
    expect(asked.run.asset).toBe(assetIdHex(TEST_NETWORK_COLOUR).toLowerCase());
    /* RED WHEN: the charge Cy's device built is not relayed to the chain through the service's charge route. */
    expect(chargedOnChain.has(String(toPay.order.proposal).toLowerCase())).toBe(true);
    expect(charged.state).toBe('charged');
  }, 170_000);

  it('A ONE-OFF IS FILED ONCE: A VERSION 2 ANOTHER SEAT PUTS OVER A PAID ONE-OFF IS NOT BELIEVED, AND PAYROLL FROM THAT VAULT STILL RAISES, APPROVES AND CHARGES', async () => {
    await aPolicyFiledBy(ADA, [ADA, BO, CY], { terms: ONE_PERIOD, asset: TEST_NETWORK_COLOUR });
    /* Cy's device raises and files the one-off, enters it and anchors it; it is paid. */
    const round = await raiseOneOffHere(oneOffRaiseDoorsOf(CY), {
      vault: VAULT,
      asset: TEST_NETWORK_COLOUR,
      amount: 88n,
      form: 'private',
      payee: { ref: null, name: null, address: payeeFor('ca'.repeat(32), 'undeployed').bech32, network: 'undeployed' },
      reason: 'Invoice 2026-122',
      opensAt: NOW - 60n,
      closesAt: NOW + 86_400n,
      viewingKey: KEY
    });
    const first = (await oneOffsHere(oneOffRecordsOf(CY), CO)).believed.find((o) => o.oneOff.proposal.id === round.id)!;
    paidOnChain.add(paidOnceOfNonce(first.secrets.nonce).toLowerCase());
    paidOnChain.add(paidMovementOfLeaf(first.tree.tree.leaves[0]!).toLowerCase());
    /* Bo's seat, which may file one-offs, puts a version 2 under its id, enters it and anchors it. */
    await aSecondVersionPutBy(BO, first.id, first);

    const adas = oneOffRecordsOf(ADA);
    const read = await oneOffHere(
      {
        accountId: CO,
        directory: adas.directory,
        records: adas.oneOffs,
        keys: KEY,
        registry: adas.oneOffs.registry!,
        open: adas.oneOffs.open
      },
      first.id
    );
    /* RED WHEN: a device believes a later version of a one-off, so another seat can change what a paid one-off paid. */
    expect(read).toMatchObject({ state: 'read', version: 1, oneOff: { amount: 88n, seed: first.oneOff.seed } });
    expect((await oneOffsHere(adas, CO)).believed.find((o) => o.id === first.id)?.tree.tree.root).toBe(
      first.tree.tree.root
    );

    await aPayee(63);
    const runId = (
      await drawRunHere(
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
      )
    ).id;
    /* RED WHEN: the paid version 1's two entries are unaccounted once a version 2 is put, and every payroll raise from the vault is refused. */
    const raised = await raiseRunOnDevice(raisingOn(ADA), {
      runId,
      viewingKey: KEY,
      vault: VAULT,
      opensAt: String(NOW + 7_200n),
      closesAt: String(NOW + 10_800n)
    });
    const cys = payrollRecordsOf(CY);
    expect(
      (await approveOnDevice({ ...deviceOf(CY), records: cys }, { round: raised, viewingKey: KEY })).approvalCount
    ).toBe(2);
    const toPay = await legToPayHere(cys, CO, runId, KEY, PAYING);
    expect((await chargeTheRunHere(chargingOn(CY, cys, clearRunsAsked), toPay)).state).toBe('charged');
    /* RED WHEN: the period the run is charged against holds the later version's tree in place of the one-off that was paid. */
    expect(clearRunsAsked.find((a) => a.run.proposal === toPay.order.proposal)!.runs.map((r) => r.root)).toContain(
      first.tree.tree.root
    );
  }, 170_000);
});
