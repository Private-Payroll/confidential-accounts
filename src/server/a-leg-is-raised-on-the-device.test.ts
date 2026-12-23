/**
 * A leg of a run is raised on a signer's device, which builds, signs and proves it; the service only files the proposal and
 * the run together for the seat that signed both, and relays the call. Over real HTTP; the chain is the test's.
 */
import './a-leg-is-raised-on-the-device.test-support.js';

import { pureCircuits } from 'vaults-contracts/account';
import { NIGHT } from 'vaults-core/core/assets.js';
import { assetIdHex } from 'vaults-core/core/assets.js';
import { canonical, commit, fromHex, type Hex, HEX64, toHex } from 'vaults-core/core/crypto.js';
import {
  paymentChecked,
  paymentsCheckedDigest,
  WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED
} from 'vaults-core/core/device-raise.js';
import { paysCommitmentOf, signProposalFiling } from 'vaults-core/core/proposal-filing.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { openSealedRun, sealedRunOf } from 'vaults-core/core/run-legs.js';
import { openRecord } from 'vaults-core/core/sealed-records.js';
import { VaultCannotPayThisProposal } from 'vaults-core/core/vault-holdings.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { proposalEntry, runEntry } from 'vaults-core/midnight/record-manifest.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { signCompanyFiling } from 'vaults-core/midnight/sealed-record-wire.js';
import { sealSpendingPolicy } from 'vaults-core/midnight/spending-policy-record.js';
import { unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { spendingPolicyKeysOf } from 'vaults-web-shared/governed-call-builder.js';
import { openTheRoundHere, SentAndNotYetSeen } from 'vaults-web-shared/governed-call-on-device.js';
import { LegNotRaisedHere, type LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { legToPayHere, privatePaymentsHere } from 'vaults-web-shared/payments-made-here.js';
import {
  raiseRetryOnDevice,
  raiseRunOnDevice,
  sendRaiseFromDevice,
  sendRetryFromDevice
} from 'vaults-web-shared/payroll-run-on-device.js';
import { readPeopleHere, setStatusHere } from 'vaults-web-shared/people-on-device.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import { type CompanyRecordsHere, keptRunHere, runRebuiltHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { headsCheckedHere, heldServing } from 'vaults-web-shared/testing/record-tree-double.js';
import { onlyReads } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { refuseWhatThisDeviceDidNotMake } from 'vaults-web-shared/what-this-device-made.js';
import { describe, expect, vi } from 'vitest';

import { CompanyWritesAt } from '../db/company-at.js';
import type { CompanyOps } from '../db/postgres-store.js';
import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
import {
  acmeDirectory,
  ADA,
  BO,
  CO,
  entriesHeld,
  keptNow,
  KEY,
  LABEL,
  OTHER,
  readCompany,
  recordsUnder,
  type Seat,
  sendAs,
  served,
  wire
} from './a-company-of-two-seats.test-support.js';
import {
  addressOf,
  AFTER,
  anchorsAsked,
  aPayee,
  approvingOn,
  atTime,
  checkedHere,
  drawingOn,
  enteredAsTheDeviceEntersIt,
  errorOf,
  filedNow,
  type FiledRaise,
  it,
  knobs,
  LEFT,
  MARK,
  movements,
  NETWORK,
  nextPeriod,
  NOW,
  open,
  P,
  PAYING,
  peopleOn,
  period,
  policyVersions,
  postedRaiseOf,
  proved,
  RAISE,
  raisingOn,
  recordsOn,
  RETRY,
  roles,
  rolesAsked,
  runId,
  STATE_BLINDING,
  storedFor,
  theChainNow,
  VAULT,
  vaultAsks,
  WINDOW,
  withThePolicies
} from './a-leg-is-raised-on-the-device.test-support.js';

describe("A LEG IS RAISED ON THE SIGNER'S DEVICE, AND THE SERVICE FILES AND RELAYS IT", () => {
  it("THE RUN AS RAISED AND ITS PROPOSAL ARE FILED SIGNED BY ADA'S SEAT, THE RAISE IS RELAYED, AND ANOTHER SIGNER'S DEVICE BUILDS IT AGAIN", async () => {
    /* The head Ada's device reaches reading the company's records: the one it raises over. */
    await withThePolicies();
    const reached = (await checkedHere.read(CO))!.latest.head;
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const kept = (await readCompany((r) => r.getRun(runId)))!;
    const proposal = (await readCompany((r) => r.getProposal(round.id)))!;
    /* RED WHEN: the run is not re-filed with the raise, or is re-filed without Ada's signature (the raise keeps the filing signature). */
    expect(kept.status).toBe('proposed');
    expect(kept.proposalIds).toEqual([round.id]);
    expect(kept.filedBy?.publicKey).toBe(ADA.statement.signingKey);
    /* RED WHEN: the proposal is filed under another key, or not raised on the chain the call was relayed to. */
    expect(proposal.filedBy?.publicKey).toBe(ADA.statement.signingKey);
    expect(open.has(proposal.chainId)).toBe(true);
    expect(round.raisedAt).toBeTruthy();
    /* RED WHEN: the vault's money is not asked on the raising device, or is asked for other payments than the leg's two. */
    expect(vaultAsks).toHaveLength(1);
    const asked = vaultAsks[0]!;
    expect(asked.vault).toBe(VAULT);
    expect(asked.payments.map((p) => p.amount).sort()).toEqual(['700061', '700062']);
    /* RED WHEN: the raise files the run without its seat's signature over the run as raised, which a reader refuses. */
    const read = await keptRunHere(recordsOn(BO), CO, runId, KEY);
    expect(Object.values(read.run.payout!)[0]?.vault).toBe(VAULT);
    /* RED WHEN: the run raised is not the one another signer's device builds again and would approve. */
    const { made } = await runRebuiltHere(recordsOn(BO), CO, round.id, KEY);
    /* The salt the raising device made the proposal's identity with, as it was proved. */
    const { salt } = proved.find((p) => p.order.circuit === 'propose' && p.order.proposal === proposal.chainId)!.opened;
    /* RED WHEN: a leg is raised with a salt that names a leg, or that is not made from the fresh half its proposal seals. */
    const { vouched } = await openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO));
    /* RED WHEN: the raiser seals another head than the one it checked last. */
    expect(vouched).toMatchObject({ head: reached, checkedHere: true });
    expect(salt).toBe(
      toHex(pureCircuits.retrySaltOf(new Uint8Array(32), fromHex(vouchedFreshOf(vouched!.head, vouched!.r))))
    );
    /* RED WHEN: the fresh half, or what it is made from, is written on the run's record too: one fact, held in two records that could disagree. */
    const legKept = Object.values(read.run.payout!)[0]!;
    expect(Object.keys(legKept)).not.toContain('fresh');
    expect(Object.keys(legKept)).not.toContain('vouched');
    expect(() =>
      refuseWhatThisDeviceDidNotMake(
        {
          runPayload: pureCircuits.runPayload,
          vaultDetails,
          payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
          retrySaltOf: pureCircuits.retrySaltOf
        },
        { chainId: proposal.chainId, digest: proposal.digest, salt, vouched, made },
        theChainNow()
      )
    ).not.toThrow();
    /* RED WHEN: another signer's device does not open, as the run it builds again pays, what the filing committed to paying. */
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))).resolves.toMatchObject({
      vault: VAULT
    });
    /* RED WHEN: a device is told it checked the head the run was raised over when its own record of what it checked names another, or none. */
    const elsewhere = { ...recordsOn(BO), checked: async () => headsCheckedHere('1c'.repeat(32) as Hex) };
    expect((await openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, elsewhere)).vouched?.checkedHere).toBe(
      false
    );
    expect(
      (await openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, { ...recordsOn(BO), checked: async () => null }))
        .vouched?.checkedHere
    ).toBe(false);
    /* RED WHEN: the worker approves over that head regardless. */
    expect(() =>
      refuseWhatThisDeviceDidNotMake(
        {
          runPayload: pureCircuits.runPayload,
          vaultDetails,
          payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
          retrySaltOf: pureCircuits.retrySaltOf
        },
        {
          chainId: proposal.chainId,
          digest: proposal.digest,
          salt,
          vouched: { ...vouched!, checkedHere: false },
          made
        },
        theChainNow()
      )
    ).toThrow(/has not checked itself/);
    /* RED WHEN: the viewing key crosses to the service on any request of the raise. */
    expect(wire.some((w) => w.includes(KEY))).toBe(false);
  });

  it('NO AMOUNT, PAYEE, NAME OR CURRENCY OF A PAYMENT REACHES THE SERVICE WHEN A LEG IS RAISED, AND WHAT THE SERVICE KEEPS OF IT IS A COMMITMENT IT CANNOT OPEN', async () => {
    const from = wire.length;
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const sent = wire.slice(from);
    const raised = sent.filter((w) => w.startsWith(`POST /api/accounts/${CO}/proposals `));
    expect(raised).toHaveLength(1);
    const body = postedRaiseOf(raised[0]!.slice(`POST /api/accounts/${CO}/proposals `.length));
    /* RED WHEN: the raise writes its raiser's role into the proposal, a second copy of the role the company's directory holds. */
    const proposal = openRecord<Record<string, unknown>>('proposals', CO, body.proposal.sealed, KEY);
    expect(proposal['proposedBy']).toBeTypeOf('string');
    expect(proposal).not.toHaveProperty('proposerRole');
    /* What the raise pays, as the raising device opens it from the company's sealed run. */
    const { run } = await keptRunHere(recordsOn(ADA), CO, runId, KEY);
    const leg = Object.values(run.payout!)[0]!;
    const amounts = new Set(leg.facts!.map((f) => String(f.amount)));
    const tokens = new Set(leg.facts!.map((f) => String(f.token).toLowerCase()));
    const names = run.employees.map((e) => e.name);
    const addresses = [addressOf(61), addressOf(62)];
    expect(amounts.size).toBeGreaterThan(0);
    expect(names).toEqual(expect.arrayContaining(['Payee 61', 'Payee 62']));
    const people = run.employees.map((e) => e.id);
    const payslipKeys = run.employees.map((e) => e.wrappingPublicKey).filter((k): k is Hex => k !== null);
    expect(people.length).toBeGreaterThan(0);
    expect(payslipKeys.length).toBe(people.length);
    const leaves: string[] = [];
    /** Every value a request carries, reading again any text that is itself JSON. */
    const walk = (v: unknown): void => {
      if (v === null || v === undefined) return;
      if (typeof v === 'object') {
        for (const x of Object.values(v as object)) walk(x);
        return;
      }
      const text = String(v);
      if (/^\s*[[{]/u.test(text)) {
        try {
          walk(JSON.parse(text));
          return;
        } catch {
          /* not JSON: kept as it is */
        }
      }
      leaves.push(text.toLowerCase());
    };
    for (const w of sent) {
      const at = w.indexOf(' ', w.indexOf(' ') + 1);
      const text = at < 0 ? '' : w.slice(at + 1);
      if (text === '') continue;
      try {
        walk(JSON.parse(text));
      } catch {
        leaves.push(text.toLowerCase());
      }
    }
    /** An amount as text: in decimal, or in hex with or without 0x, or as 32 bytes of hex, never as part of a longer number. */
    const writtenIn = (leaf: string, amount: string): boolean => {
      const n = BigInt(amount);
      const alone = (form: string) => new RegExp(`(?<![0-9a-fx])${form}(?![0-9a-f])`, 'u').test(leaf);
      return (
        alone(n.toString(10)) ||
        alone(`0x${n.toString(16)}`) ||
        alone(n.toString(16).padStart(64, '0')) ||
        leaf === n.toString(16)
      );
    };
    /* RED WHEN: the raise sends what it pays beside the proposal, as the service once asked to check the vault's public money. */
    expect(Object.keys(body)).not.toContain('pays');
    /* RED WHEN: anything the raise files names a person, or any request names the payslip key a slip is sealed to, in the clear. */
    const filed = sent.filter((w) => !onlyReads(w));
    for (const v of people) expect(filed.filter((w) => w.toLowerCase().includes(v.toLowerCase()))).toEqual([]);
    for (const v of payslipKeys) expect(sent.filter((w) => w.toLowerCase().includes(v.toLowerCase()))).toEqual([]);
    /* RED WHEN: the raise's run filing carries a payslip with anything beside its ciphertext, or anything it files names the company's label. */
    const filedRun = body.run;
    expect(filedRun.payslips.length).toBeGreaterThan(0);
    for (const p of filedRun.payslips) expect(Object.keys(p).sort()).toEqual(['receipt', 'slip', 'wrapped']);
    expect(filed.filter((w) => w.toLowerCase().includes(LABEL.toLowerCase()))).toEqual([]);
    /* RED WHEN: any request of the raise carries a payment's amount in any written form, its token or its currency's name in the clear. */
    expect(leaves.filter((l) => [...amounts].some((a) => writtenIn(l, a)))).toEqual([]);
    expect(leaves.filter((l) => tokens.has(l))).toEqual([]);
    expect(leaves.filter((l) => l === String(TEST_NETWORK_COLOUR).toLowerCase())).toEqual([]);
    /* RED WHEN: any request of the raise carries a payee's name or address in the clear. */
    for (const n of [...names, ...addresses])
      expect(sent.filter((w) => w.toLowerCase().includes(n.toLowerCase()))).toEqual([]);
    /* The service gets the salt with the filing. RED WHEN the commitment it keeps is one it can make from that salt alone (it could try amounts). */
    const stored = (await readCompany((r) => r.getProposal(round.id)))!.pays!;
    const payments = leg.facts!.map((f) => paymentChecked(f));
    const fromTheSalt = commit(
      canonical({
        domain: 'confidential-accounts/proposal-filing/v1/pays',
        vault: VAULT.toLowerCase(),
        asset: String(TEST_NETWORK_COLOUR).toLowerCase(),
        payments: paymentsCheckedDigest(payments)
      }),
      String(body.salt).toLowerCase() as Hex
    );
    expect(stored).not.toBe(fromTheSalt);
    /* RED WHEN: the commitment is not keyed with the company's asset blinding, which every signer's device holds. */
    expect(stored).toBe(
      paysCommitmentOf(
        { vault: VAULT, asset: TEST_NETWORK_COLOUR, payments },
        String(body.salt),
        STATE_BLINDING.assetBlinding
      )
    );
  });

  it("THE RUN AS RAISED AND ITS PROPOSAL ARE ENTERED IN THE COMPANY'S RECORDS BY ADA'S SEAT, AND HER DEVICE ANCHORS ONCE FOR THE RUN", async () => {
    anchorsAsked.length = 0;
    const before = (await entriesHeld(CO)).length;
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const entered = (await entriesHeld(CO)).slice(before);
    const proposal = (await readCompany((r) => r.getProposal(round.id)))!;
    const drawn = (await entriesHeld(CO)).filter((e) => e.store === 'run' && e.id === runId);
    /* RED WHEN: the raise does not enter the run as raised and its proposal, as the digests of what Ada's seat signed. */
    expect(entered.map(({ filedBy: _f, ...body }) => body)).toEqual([
      runEntry(CO, (await readCompany((r) => r.getRun(runId)))!, 2),
      proposalEntry(CO, proposal)
    ]);
    /* RED WHEN: the run's version is not counted from its entries: the drawn run is version one, the raised run two. */
    expect(drawn.map((e) => e.version)).toEqual([1, 2]);
    /* RED WHEN: an entry is signed by another key than the seat that filed it. */
    expect(entered.every((e) => e.filedBy.publicKey === ADA.statement.signingKey)).toBe(true);
    /* RED WHEN: a raise does not anchor, or anchors more than once. */
    expect(anchorsAsked).toEqual(['ada']);
    expect(round.recordsAnchored).toBe(true);
  });

  it('AN ANCHOR THAT FAILS AFTER A RAISE UNDOES NOTHING: THE RAISE IS ANSWERED, SAYING WHY ITS RECORDS ARE NOT ANCHORED', async () => {
    const doors = raisingOn(ADA);
    const round = await raiseRunOnDevice(
      {
        ...doors,
        recorded: {
          ...doors.recorded,
          anchor: async () => {
            throw new Error('another device anchored first');
          }
        }
      },
      { runId, ...RAISE }
    );
    /* RED WHEN: a failed anchor is thrown as though the raise failed, though the chain holds the raise. */
    expect(open.has((await readCompany((r) => r.getProposal(round.id)))!.chainId)).toBe(true);
    expect(round.recordsAnchored).toMatch(/another device anchored first/u);
  });

  it('A RUN THE SERVICE CHANGED AFTER A SEAT FILED IT, OR ONE FILED BY A SEAT THAT MAY NOT FILE A RUN, IS NOT RAISED: NO ENTRY NAMES IT', async () => {
    const kept = (await readCompany((r) => r.getRun(runId)))!;
    await keptNow.run({ ...kept, period: '2026-12' });
    const before = await filedNow();
    /* RED WHEN: a run served as other bytes than the entry the company's records name for it is raised (refused at the list, before any reader). */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      /the service gave it as other bytes than the company's records name: no entry in the company's records names it/
    );
    expect(await filedNow()).toEqual(before);
    /* Bo's seat is an approver, which files proposals and not runs. */
    await keptNow.run({
      ...signRunFiling(CO, sealedRunOf(openSealedRun(kept, KEY), KEY, 0), BO.signingSecret as Hex),
      wiring: 'simulated'
    });
    /* RED WHEN: a run filed by a seat that may not file one, which no entry names since the records refuse to enter it, is raised. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      /the service gave it as other bytes than the company's records name: no entry in the company's records names it/
    );
    await keptNow.run(kept);
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).resolves.toBeTruthy();
  });

  it('A LEG OR A RETRY THE SERVICE SAYS THE CHAIN HOLDS, AND THE CHAIN DOES NOT, IS SENT AND NOT YET SEEN', async () => {
    knobs.theChainTookOnly = new Set();
    /* RED WHEN: a leg's raise is taken as seen on the chain because the service's answer says so. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toBeInstanceOf(SentAndNotYetSeen);
    /* The leg reached the chain after all; a retry of it is then raised, and the chain takes nothing more. */
    const raised = (await readCompany((r) => r.getRun(runId)))!;
    const leg = (await readCompany((r) => r.listProposals())).find((p) => (raised.proposalIds ?? []).includes(p.id))!;
    knobs.theChainTookOnly = new Set([leg.chainId.toLowerCase()]);
    /* RED WHEN: a retry's raise is taken as seen on the chain because the service's answer says so. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] })).rejects.toBeInstanceOf(
      SentAndNotYetSeen
    );
  });

  it("A LEG ALREADY PROPOSED, A WINDOW NO PAYMENT CAN FALL IN, AND THE COMPANY'S OWN CEILING ARE REFUSED ON THE DEVICE, AND NOTHING IS FILED", async () => {
    const pastClose = { ...RAISE, opensAt: String(NOW - 7200), closesAt: String(NOW - 3600) };
    const backwards = { ...RAISE, opensAt: WINDOW.closesAt, closesAt: WINDOW.opensAt };
    for (const [asked, says] of [
      [pastClose, /window closed at/],
      [backwards, /opens at .* and closes at/]
    ] as const) {
      const before = await filedNow();
      /* RED WHEN: the device raises a window that has closed, or one that opens after it closes. */
      await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...asked })).rejects.toThrow(says);
      await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...asked })).rejects.toBeInstanceOf(LegNotRaisedHere);
      expect(await filedNow()).toEqual(before);
    }
    knobs.policy = {
      limitsByRole: { admin: { [TEST_NETWORK_COLOUR]: { perTransaction: 1000n, perPeriod: null, periodDays: 1 } } }
    };
    /* RED WHEN: the device does not apply the company's own ceilings the service applied when it raised runs. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(/per-transaction/);
    knobs.policy = { limitsByRole: {} };
    /* RED WHEN: a run is raised by a device that has checked no head of the company's records, so its salt binds none. */
    const unchecked = await filedNow();
    await expect(
      raiseRunOnDevice(
        { ...raisingOn(ADA), records: { ...recordsOn(ADA), checked: async () => null } },
        { runId, ...RAISE }
      )
    ).rejects.toThrow(/has not checked the company's records against the anchor on the chain yet/);
    await expect(
      raiseRunOnDevice({ ...raisingOn(ADA), records: { ...recordsOn(ADA), checked: undefined } }, { runId, ...RAISE })
    ).rejects.toThrow(/cannot read which of the company's records this device has checked/);
    expect(await filedNow()).toEqual(unchecked);
    const first = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const before = await filedNow();
    /* RED WHEN: a leg already proposed is raised again as a second round over the same people. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      new RegExp(`already proposed, as ${first.id}`)
    );
    expect(await filedNow()).toEqual(before);
  });

  it('A VAULT UNDER A SPENDING POLICY FOR ANOTHER CURRENCY ONLY, AND A CHAIN HOLDING WHAT THE RECORDS CANNOT ACCOUNT FOR, AS THE WALLET READS IT, ARE REFUSED BEFORE ANYTHING IS WRITTEN', async () => {
    const proposalsBefore = (await readCompany((r) => r.listProposals())).length;
    roles.set(toHex(pureCircuits.policyOnKeyOf(fromHex(VAULT))), MARK);
    /* RED WHEN: a raise goes ahead from a vault the chain will charge no run of in this currency. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      /has a spending policy, but none for the currency this run pays in/
    );
    roles.clear();
    open.set('ee'.repeat(32), 0);
    /* The service serves an account state holding nothing open and nothing paid: the wallet's read is what the check reads. */
    knobs.servedLies = true;
    /* RED WHEN: a raise goes ahead while the chain holds a round the company's records do not, or the open rounds are read from the state the service serves, or the refusal does not say why a device cannot confirm over it. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      /1 open round .* cannot be confirmed as repeating these/
    );
    open.clear();
    movements.add('ab'.repeat(32));
    movements.add('cd'.repeat(32));
    /* RED WHEN: payments the chain counts and the records cannot name are not counted, or are counted from the state the service serves. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(
      /2 unexplained payment entries/
    );
    knobs.servedLies = false;
    expect(await readCompany((r) => r.listProposals())).toHaveLength(proposalsBefore);
    expect(proved).toHaveLength(0);
  });

  it("THE VAULT'S PRIVATE MONEY IS ASKED BEFORE ANYTHING IS PROVED OR FILED, AND A RAISE WHOSE PROOF FAILS FILES NOTHING", async () => {
    const stages: string[] = [];
    const short: LegRaiseDoors = {
      ...raisingOn(ADA),
      holdings: { held: async () => ({ of: 'held', amount: 5n }), fits: async () => ({ of: 'fits' }) }
    };
    const before = await filedNow();
    const refused = await raiseRunOnDevice(short, { runId, ...RAISE }).catch((e: Error) => e);
    /* RED WHEN: a leg is raised from this device without the vault's private money asked here first. */
    expect(refused).toBeInstanceOf(VaultCannotPayThisProposal);
    if (!(refused instanceof VaultCannotPayThisProposal)) throw refused;
    expect(refused.why).toBe('short');
    expect(await filedNow()).toEqual(before);
    expect(proved).toHaveLength(0);
    const failing: LegRaiseDoors = {
      ...raisingOn(ADA),
      progress: (st) => stages.push(st),
      builder: {
        governedCall: async () => {
          throw new Error('you are not a signer');
        }
      }
    };
    /* RED WHEN: anything is filed for a raise this device could not prove. */
    await expect(raiseRunOnDevice(failing, { runId, ...RAISE })).rejects.toThrow('you are not a signer');
    expect(await filedNow()).toEqual(before);
    /* RED WHEN: the order changes - above all, the chain read or the proof before the vault is asked and the records are written. */
    expect(stages).toEqual(['checking-the-vault', 'writing-down', 'reading-the-chain', 'building']);
  });

  it('A SECOND RUN FOR THE MONTH OVER THE SAME PEOPLE IS NOT RAISED BESIDE THE FIRST', async () => {
    const second = (await drawRunHere(drawingOn(ADA), { period })).id;
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const before = await filedNow();
    /* RED WHEN: the device raises a run over people another run for the month was raised to pay. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId: second, ...RAISE })).rejects.toThrow(
      new RegExp(`run ${runId} has already been raised for ${period} to pay some of the same people`)
    );
    expect(await filedNow()).toEqual(before);
  });

  it('THE SERVICE FILES THE RUN ONLY WITH ITS PROPOSAL, SIGNED BY THE SAME SEAT, ADDING THAT ONE PROPOSAL, AND COMMITTING TO WHAT IT PAYS', async () => {
    let filed: FiledRaise | undefined;
    const capture = raisingOn(ADA);
    const caught: LegRaiseDoors = {
      ...capture,
      service: {
        ...capture.service,
        file: async (_a, body) => {
          filed = body;
          throw new Error('held');
        }
      }
    };
    await expect(raiseRunOnDevice(caught, { runId, ...RAISE })).rejects.toThrow('held');
    const body = filed!;
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    const before = await filedNow();
    const bosRun = signRunFiling(CO, sealedRunOf(openSealedRun(body.run!, KEY), KEY, 0), BO.signingSecret as Hex);
    const twoAdded = signRunFiling(
      CO,
      {
        ...sealedRunOf(openSealedRun(body.run!, KEY), KEY, 0),
        proposalIds: [...(body.run!.proposalIds ?? []), 'prp_another0000']
      },
      ADA.signingSecret as Hex
    );
    const { filedBy: _signature, ...unsigned } = body.proposal;
    const uncommitted = signProposalFiling(CO, { ...unsigned, pays: undefined }, ADA.signingSecret as Hex);
    for (const [b, says] of [
      [{ ...body, run: bosRun }, /signed by two different keys/],
      [{ ...body, run: twoAdded }, /does not add exactly this proposal/],
      [{ ...body, proposal: uncommitted }, /does not commit to what it pays/]
    ] as const) {
      /* RED WHEN: the service files a run raised with another seat's key, one naming proposals it did not raise, or one whose proposal commits to no payments a device could hold it to. */
      const r = await post(b);
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(errorOf(r.body)).toMatch(says);
      expect(await filedNow()).toEqual(before);
    }
    const r = await post(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await readCompany((reads) => reads.getRun(runId)))!.status).toBe('proposed');
    await enteredAsTheDeviceEntersIt(body);
  });

  /** Two raises of this test's run, each made and held on Ada's device before anything is filed. */
  const twoRaisesHeld = async (): Promise<FiledRaise[]> => {
    const bodies: FiledRaise[] = [];
    for (let i = 0; i < 2; i++) {
      const capture = raisingOn(ADA);
      const caught: LegRaiseDoors = {
        ...capture,
        service: {
          ...capture.service,
          file: async (_a, b) => {
            bodies.push(b);
            throw new Error('held');
          }
        }
      };
      await expect(raiseRunOnDevice(caught, { runId, ...RAISE })).rejects.toThrow('held');
    }
    return bodies;
  };
  it("A RAISE THAT NAMES WHAT IT PAYS IS NOT TAKEN: THE SERVICE IS NEVER HANDED A PAYMENT'S AMOUNT, PAYEE OR CURRENCY", async () => {
    const [body] = await twoRaisesHeld();
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    const before = await filedNow();
    const named = {
      vault: VAULT,
      asset: TEST_NETWORK_COLOUR,
      payments: [{ kind: 'shielded', token: '11'.repeat(32), amount: '700061' }]
    };
    /* RED WHEN: the service takes a raise beside a list of its payments, as it once did to check the vault's public money. */
    const declaring = await post({ ...body, pays: named });
    expect(declaring.status).toBe(400);
    expect(await filedNow()).toEqual(before);
    expect((await post(body)).status).toBe(200);
    await enteredAsTheDeviceEntersIt(body!);
  });

  it('A RAISE FILED AGAIN AFTER IT WAS WRITTEN DOWN IS ANSWERED AS WRITTEN, AND NOTHING MORE IS WRITTEN', async () => {
    const [held] = await twoRaisesHeld();
    /* The filing alone, before its send: what a device files again when the answer to its filing was lost. */
    const { tx: _send, ...body } = held!;
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    expect((await post(body)).status).toBe(200);
    const kept = await filedNow();
    /* RED WHEN: a raise filed again after it was written down, its answer lost, is refused as though nothing were written. */
    const again = await post(body);
    expect(again.status).toBe(200);
    expect(await filedNow()).toEqual(kept);
    await enteredAsTheDeviceEntersIt(held!);
  });

  it('A RAISE FILED AGAIN WITH ANOTHER RUN THAN THE ONE WRITTEN DOWN IS REFUSED, AND NOTHING MORE IS WRITTEN', async () => {
    const [held, other] = await twoRaisesHeld();
    const { tx: _send, ...body } = held!;
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    expect((await post(body)).status).toBe(200);
    const kept = await filedNow();
    /* RED WHEN: a filing written down already is answered as written for a retry carrying another run than the one kept. */
    const again = await post({ ...body, run: other!.run });
    expect(again.status, JSON.stringify(again.body)).toBe(422);
    expect(errorOf(again.body)).toMatch(/already written down with another run/u);
    expect(await filedNow()).toEqual(kept);
    await enteredAsTheDeviceEntersIt(held!);
  });

  it('A RAISE IS CHECKED FOR A LIVE PROPOSAL OF ITS CHANGE WITHOUT READING EVERY PROPOSAL THE COMPANY FILED', async () => {
    const written = CompanyWritesAt.prototype.write;
    const spied = vi.spyOn(CompanyWritesAt.prototype, 'write').mockImplementation(function <T>(
      this: CompanyWritesAt,
      fn: (ops: CompanyOps) => Promise<T>
    ): Promise<T> {
      return written.bind(this)((ops) =>
        fn({ ...ops, listProposals: () => Promise.reject(new Error('every proposal of the company was read')) })
      );
    });
    try {
      /* RED WHEN: the raise's check for another live proposal of its change reads the company's whole list of proposals. */
      const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
      expect((await readCompany((r) => r.getRun(runId)))!.proposalIds).toEqual([round.id]);
    } finally {
      spied.mockRestore();
    }
  });

  it('TWO RAISES OF ONE RUN FILED AT ONCE: ONE IS WRITTEN DOWN, AND THE OTHER IS REFUSED BY NAME WITHOUT DROPPING IT', async () => {
    const [first, second] = await twoRaisesHeld();
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    const [a, b] = await Promise.all([post(first), post(second)]);
    const statuses = [a!.status, b!.status].sort();
    /* RED WHEN: the run is written back with no condition, so the second raise is filed over the first and drops its proposal. */
    expect(statuses).toEqual([200, 422]);
    const loser = (a!.status === 422 ? a : b)!;
    expect(errorOf(loser.body)).toMatch(
      new RegExp(
        `another raise of run ${runId} was written down while this one was checked|this run does not add exactly this proposal|already holds proposal ${(a!.status === 200 ? first! : second!).proposal.id} open for the same change`
      )
    );
    const winner = a!.status === 200 ? first! : second!;
    expect((await readCompany((r) => r.getRun(runId)))!.proposalIds).toEqual([winner.proposal.id]);
    /* RED WHEN: the refused raise's proposal is written down though its run was not. */
    expect(await readCompany((r) => r.getProposal((winner === first ? second : first)!.proposal.id))).toBeNull();
    expect(open.size).toBe(1);
    await enteredAsTheDeviceEntersIt(winner);
  });

  it('THE RUN AS RAISED AND ITS PROPOSAL ARE WRITTEN IN ONE WRITE: NO WRITE EVER HOLDS A RUN NAMING A PROPOSAL THE STORE DOES NOT', async () => {
    /* What the store held after each of its writes during the raise: the run's proposals that the store did not hold. */
    const unwritten: string[][] = [];
    const noteUnwritten = async (): Promise<void> => {
      const kept = await readCompany((r) => r.getRun(runId));
      const held = await Promise.all(
        (kept?.proposalIds ?? []).map(async (id) =>
          (await readCompany((r) => r.getProposal(id))) === null ? [id] : []
        )
      );
      unwritten.push(held.flat());
    };
    const scopedWrite = CompanyWritesAt.prototype.write;
    const writes = [
      vi.spyOn(CompanyWritesAt.prototype, 'write').mockImplementation(async function <T>(
        this: CompanyWritesAt,
        fn: (ops: CompanyOps) => Promise<T>
      ): Promise<T> {
        const done = await scopedWrite.bind(this)(fn);
        await noteUnwritten();
        return done;
      })
    ];
    try {
      const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
      expect((await readCompany((r) => r.getRun(runId)))!.proposalIds).toEqual([round.id]);
    } finally {
      for (const w of writes) w.mockRestore();
    }
    /* RED WHEN: the run as raised is written in a write of its own before its proposal, so a failure between leaves a run naming a proposal never written. */
    expect(unwritten.length).toBeGreaterThan(0);
    expect(unwritten.filter((ids) => ids.length > 0)).toEqual([]);
  });

  it('A RAISE SENT AGAIN IS HELD TO WHAT ITS PROPOSAL COMMITS TO PAYING: A RUN RE-FILED TO PAY OTHERWISE AFTER IT WAS WRITTEN DOWN IS NOT SENT', async () => {
    knobs.dropTheSend = true;
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow();
    knobs.dropTheSend = false;
    const kept = (await readCompany((r) => r.getRun(runId)))!;
    const run = openSealedRun(kept, KEY);
    const leg = Object.keys(run.payout!)[0] as keyof NonNullable<typeof run.payout>;
    const proposalId = run.proposalIds[leg]!;
    expect((await readCompany((r) => r.getProposal(proposalId)))?.txRef).toBeUndefined();
    /* A believed seat re-files the run with the leg's first payment one unit more, after its proposal was written down. */
    const recorded = run.payout![leg]!;
    const changed = {
      ...run,
      payout: {
        ...run.payout,
        [leg]: { ...recorded, facts: recorded.facts.map((f, i) => (i === 0 ? { ...f, amount: f.amount + 1n } : f)) }
      }
    };
    const refiled = signRunFiling(CO, sealedRunOf(changed, KEY, 0), ADA.signingSecret as Hex);
    await keptNow.run({ ...refiled, wiring: 'simulated' });
    await ADA.entered.enter([{ store: 'run', run: refiled }]);
    const sends = proved.length;
    const sending = raisingOn(ADA);
    const again = {
      ...sending,
      service: { ...sending.service, sealedProposals: () => readCompany((r) => r.listProposals()) }
    };
    /* RED WHEN: what a send again checks is compared with a value made from the same record, so it cannot differ, rather than with the proposal's own commitment. */
    await expect(sendRaiseFromDevice(again, { viewingKey: KEY, runId })).rejects.toThrow(
      WRITTEN_DOWN_IS_NOT_WHAT_IS_CHECKED
    );
    expect(proved).toHaveLength(sends);
    /* The seat files the run again as its proposal was written down, sealed afresh and entered, and it is sent. */
    const asWrittenDown = signRunFiling(CO, sealedRunOf(run, KEY, 0), ADA.signingSecret as Hex);
    await keptNow.run({ ...asWrittenDown, wiring: 'simulated' });
    await ADA.entered.enter([{ store: 'run', run: asWrittenDown }]);
    await expect(sendRaiseFromDevice(again, { viewingKey: KEY, runId })).resolves.toMatchObject({ id: proposalId });
    expect(proved).toHaveLength(sends + 1);
  });

  it('THE FILING ROUTE FILES NOTHING FOR A RUN IT DOES NOT KEEP OR KEEPS FOR ANOTHER COMPANY OR MONTH, OR A RUN NOT RAISED, AND JUDGES NO KEY EPOCH', async () => {
    const [body] = await twoRaisesHeld();
    const raisedRun = openSealedRun(body!.run!, KEY);
    const asFiled = (r: Record<string, unknown>, by: Seat = ADA) =>
      signRunFiling(CO, { ...sealedRunOf(raisedRun, KEY, 0), ...r }, by.signingSecret as Hex);
    const post = (b: unknown, as = 'ada') =>
      sendAs(as)(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    const kept = (await readCompany((r) => r.getRun(runId)))!;
    /* Another company keeps a run under a name this one's filing names. */
    await keptNow.run({ ...kept, id: 'run_heldbyothers', accountId: OTHER });
    const before = await filedNow();
    for (const [why, b, as, says] of [
      /* Whether a seat's role may raise a run is every member's device's to judge, never the service's: `seat-directory.test.ts`. */
      [
        'a run this company does not keep',
        { ...body, run: asFiled({ id: 'run_notkepthere1' }) },
        'ada',
        /keeps no payroll run by that name/u
      ],
      [
        'a run kept for another company',
        { ...body, run: asFiled({ id: 'run_heldbyothers' }) },
        'ada',
        /keeps no payroll run by that name/u
      ],
      [
        'another month',
        { ...body, run: asFiled({ period: '2026-12' }) },
        'ada',
        /not the run this company keeps under that name, for the period it keeps it for/u
      ],
      [
        'a run not raised',
        { ...body, run: asFiled({ status: 'draft' }) },
        'ada',
        /a run is raised while it is unpaid, and is kept as raised/u
      ],
      /* RED WHEN: a raise's run whose payslips name a person, a key or a label beside the seal, or that carries its people beside it, is filed. */
      [
        'payslips naming a person, a key and a label',
        {
          ...body,
          run: asFiled({
            payslips: sealedRunOf(raisedRun, KEY, 0).payslips.map((p) => ({
              ...p,
              employeeId: 'emp_aaaaaaaaaaaaaaaaaaaa',
              sealedTo: 'ab'.repeat(32),
              issuedBy: `co_${'ab'.repeat(32)}`
            }))
          })
        },
        'ada',
        /not a run this company can keep: a payslip/u
      ],
      [
        'the people beside the seal',
        { ...body, run: asFiled({ employees: raisedRun.employees.map((e) => ({ id: e.id })) }) },
        'ada',
        /not a run this company can keep: it carries employees/u
      ]
    ] as const) {
      const r = await post(b, as);
      /* RED WHEN: the filing route files a raise that refusal names, or refuses it for any other reason. */
      expect(r.status, why).toBe(422);
      expect(errorOf(r.body), why).toMatch(says);
      expect(await filedNow(), why).toEqual(before);
    }
    /* RED WHEN: a raise is filed over a run the company already holds as settled. */
    await keptNow.run({ ...kept, status: 'settled' });
    const settled = await post(body);
    expect([settled.status, errorOf(settled.body)]).toEqual([
      422,
      expect.stringMatching(/a run is raised while it is unpaid/u)
    ]);
    await keptNow.run(kept);
    /* The run is sealed at another key epoch than the service holds. RED WHEN: the filing route refuses a run for its key epoch. */
    const atAnotherEpoch = { ...body!, run: asFiled({ keyEpoch: 1 }) };
    expect((await post(atAnotherEpoch)).status).toBe(200);
    await enteredAsTheDeviceEntersIt(atAnotherEpoch);
  });

  it('A RAISE THAT DROPS A PROPOSAL STILL OPEN FROM ITS RUN IS NOT FILED, AND ONE THAT DROPS A WITHDRAWN ONE IS', async () => {
    /* Two raises of the leg, made on Ada's device before either is filed, over two windows: two proposals of their own. */
    const held: FiledRaise[] = [];
    for (const closesAt of [RAISE.closesAt, String(Number(RAISE.closesAt) + 60)]) {
      const capture = raisingOn(ADA);
      const caught: LegRaiseDoors = {
        ...capture,
        service: {
          ...capture.service,
          file: async (_a, b) => {
            held.push(b);
            throw new Error('held');
          }
        }
      };
      await expect(raiseRunOnDevice(caught, { runId, ...RAISE, closesAt })).rejects.toThrow('held');
    }
    const [first, second] = held;
    const post = (b: unknown) =>
      sendAs('ada')(`/api/accounts/${CO}/proposals`, { method: 'POST', body: JSON.stringify(b) });
    expect((await post(first)).status).toBe(200);
    await enteredAsTheDeviceEntersIt(first!);
    const before = await filedNow();
    /* The second raise was made before the first was filed: its run names its own proposal and not the first, which is open. */
    const dropped = await post(second);
    /* RED WHEN: a raise is filed whose run lets go of a proposal that is still open, which can then never be withdrawn from the run. */
    expect(dropped.status).toBe(422);
    expect(errorOf(dropped.body)).toMatch(/does not add exactly this proposal/u);
    expect(await filedNow()).toEqual(before);
    /* Withdrawn, the first may leave the run, and the leg is raised again as the second. */
    const firstKept = (await readCompany((r) => r.getProposal(first!.proposal.id)))!;
    await keptNow.proposal({ ...firstKept, status: 'cancelled' });
    expect((await post(second)).status).toBe(200);
    expect((await readCompany((r) => r.getRun(runId)))!.proposalIds).toEqual([second!.proposal.id]);
    await enteredAsTheDeviceEntersIt(second!);
  });

  it('A WINDOW THAT IS NOT WHOLE SECONDS SINCE THE UNIX EPOCH IS REFUSED ON THE DEVICE, FOR A LEG AND A RETRY, AND NOTHING IS FILED', async () => {
    const before = await filedNow();
    for (const bound of ['1800000000.5', '1.8e9', ' 1800000000', '-1', '']) {
      for (const window of [
        { ...RAISE, opensAt: bound },
        { ...RAISE, closesAt: bound }
      ]) {
        /* RED WHEN: a window bound that is not whole seconds is taken, read as another time, or reaches the chain. */
        await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...window }), JSON.stringify(window)).rejects.toThrow(
          /a window bound is whole seconds since the Unix epoch/u
        );
        await expect(
          raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...window, indices: [0] }),
          JSON.stringify(window)
        ).rejects.toThrow(/a window bound is whole seconds since the Unix epoch/u);
      }
    }
    expect(await filedNow()).toEqual(before);
    expect(proved).toHaveLength(0);
  });

  it("ANOTHER SIGNER'S DEVICE DOES NOT OPEN A PAYROLL PROPOSAL WHOSE FILING COMMITS TO PAYING OTHER THAN THE RUN IT BUILDS AGAIN", async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const kept = (await readCompany((r) => r.getProposal(round.id)))!;
    const asFiled = {
      id: kept.id,
      digest: kept.digest,
      chainId: kept.chainId,
      keyEpoch: kept.keyEpoch,
      createdAt: kept.createdAt,
      sealed: kept.sealed
    };
    /* Ada's seat signs a filing of the same proposal committing to one payment of 1, as a filer misleading the service would. */
    const offBy = signProposalFiling(CO, { ...asFiled, pays: '5a'.repeat(32) as Hex }, ADA.signingSecret as Hex);
    const misled = served({ ...kept, pays: offBy.pays, filedBy: offBy.filedBy });
    /* RED WHEN: a filing of the proposal other than the one its raiser entered is opened - the anchor would vouch for neither. */
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))).rejects.toThrow(
      /no entry in the company's records names it/u
    );
    /* The company's records as though its raiser had filed and entered this filing from the start: what the approver checks then. */
    const founded = {
      seat: ADA.seat,
      signingSecret: ADA.signingSecret as Hex,
      records: [(await (await recordsUnder()).get('state', '0'))!],
      directory: (await readCompany((r) => r.directoryFilingsOf())).slice(0, 1),
      committee: [ADA.committeeKey]
    };
    const asFiledSo = (): CompanyRecordsHere => ({
      ...recordsOn(BO),
      directory: async () => {
        const here = await acmeDirectory();
        return {
          ...here,
          records: await heldServing(
            CO,
            { runs: await readCompany((r) => r.listRuns()), proposals: await readCompany((r) => r.listProposals()) },
            [ADA.signingSecret as Hex],
            founded,
            here
          )
        };
      }
    });
    /* RED WHEN: an approver's device does not hold the filing's commitment to the run it builds again. */
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, asFiledSo())).rejects.toThrow(
      /says it pays is not what this device builds the run to pay/u
    );
    /* RED WHEN: a payroll proposal a seat filed with no commitment to what it pays is opened as if it had one. */
    const none = signProposalFiling(CO, asFiled, ADA.signingSecret as Hex);
    misled.stop();
    const unpaid = served({ ...kept, pays: undefined, filedBy: none.filedBy });
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, asFiledSo())).rejects.toThrow(
      /says it pays is not what this device builds the run to pay/u
    );
    unpaid.stop();
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))).resolves.toBeTruthy();
  });
});

/* ── A RUN FROM A VAULT UNDER A SPENDING POLICY ───────────────────────────── */

/** The vault's policy for the leg's currency, as a seat filed it and the chain holds it: four bands, a limit and the periods. */
const aPolicyOnTheVault = (terms: {
  bands: { ceiling: string; approvals: string }[];
  periodLimit: string;
  periodStart: string;
  periodLength: string;
}): void => {
  const asset = assetIdHex(TEST_NETWORK_COLOUR);
  const opening = { terms, blinding: 'b5'.repeat(32) };
  const keys = spendingPolicyKeysOf(
    { accountPure: P },
    { vault: VAULT, asset, assetBlinding: STATE_BLINDING.assetBlinding, policy: opening }
  );
  const signers = [ADA, BO].map((x) => ({
    id: x.seat,
    wrappingPublicKey: recordsKeypairFrom(new Uint8Array(32).fill(x.n + 100)).publicKey
  }));
  policyVersions.push(
    signCompanyFiling(
      sealSpendingPolicy({
        company: CO,
        id: keys.policyKey as Hex,
        version: 1,
        keyEpoch: 0,
        secrets: { vault: VAULT, asset: asset as Hex, opening },
        signers
      }),
      ADA.signingSecret as Hex
    )
  );
  roles.set(keys.onKey, MARK);
  roles.set(keys.policyKey, keys.commitment!);
};
/* The leg pays 700061 and 700062: 1400123 in all, in the second band, which needs two approvals. */
const BANDS = [
  { ceiling: '1000', approvals: '1' },
  { ceiling: '2000000', approvals: '2' },
  { ceiling: '3000000', approvals: '2' },
  { ceiling: '4000000', approvals: '3' }
];
const ONE_LONG_PERIOD = { bands: BANDS, periodLimit: '1000000000', periodStart: '0', periodLength: '10000000000' };

describe('A RUN FROM A VAULT UNDER A SPENDING POLICY IS RAISED AT ITS BAND, AND ONLY WHEN THE CHAIN WILL CHARGE IT', () => {
  it("IS RAISED NEEDING THE APPROVALS ITS BAND NEEDS, READ THROUGH THE PERSON'S OWN WALLET, AND ANOTHER SIGNER'S DEVICE BUILDS IT AGAIN AND APPROVES IT", async () => {
    aPolicyOnTheVault(ONE_LONG_PERIOD);
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const proposal = (await readCompany((r) => r.getProposal(round.id)))!;
    const leg = Object.values(openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY).payout!)[0]!;
    /* RED WHEN: the raise binds no approvals into the run, so the chain would refuse to charge it after every approval and fee. */
    expect(proposal.digest).toBe(
      toHex(pureCircuits.runPayload(fromHex(leg.root), leg.payees, leg.opensAt, leg.closesAt, 2n))
    );
    /* RED WHEN: the run as filed does not keep the approvals it was raised needing, so no other device can build it again. */
    expect(leg.required).toBe(2n);
    /* RED WHEN: the vault's marker and the policy's commitment are read anywhere but through the person's own wallet. */
    expect(rolesAsked.flat()).toEqual(expect.arrayContaining([...roles.keys()]));
    /* RED WHEN: another signer's device does not build the same run again, and run the policy check, and approve it. */
    const { made } = await runRebuiltHere(recordsOn(BO), CO, round.id, KEY);
    expect(made.required).toBe('2');
    const asked = rolesAsked.length;
    await expect(approvingOn(recordsOn(BO), round.id)).resolves.toMatchObject({ vault: VAULT });
    /* RED WHEN: the approving device does not read the policy itself. */
    expect(rolesAsked.length).toBeGreaterThan(asked);
    /* RED WHEN: the device that pays it makes its identity again without the approvals it was raised needing, and refuses the approved run after every fee. */
    await expect(privatePaymentsHere(recordsOn(BO), CO, runId, KEY, PAYING)).resolves.toMatchObject({
      proposal: proposal.chainId
    });
    /* RED WHEN: the paying device charges the run as another proposal, or at other approvals than its identity was made again with. */
    await expect(legToPayHere(recordsOn(BO), CO, runId, KEY, PAYING)).resolves.toMatchObject({
      proposalId: round.id,
      order: { required: '2' }
    });
    /* RED WHEN: the charge is handed other than what the proposal's filing seals beside its salt to make its fresh half from. */
    const { vouched } = await openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO));
    expect((await legToPayHere(recordsOn(BO), CO, runId, KEY, PAYING)).vouched).toEqual({
      head: vouched!.head,
      r: vouched!.r
    });
    expect(vouched!.r).toMatch(HEX64);
  });

  it('A RAISE FROM THE VAULT THAT DID NOT REACH THE CHAIN IS SENT AGAIN AT THE APPROVALS IT WAS WRITTEN DOWN NEEDING', async () => {
    aPolicyOnTheVault(ONE_LONG_PERIOD);
    knobs.dropTheSend = true;
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow();
    knobs.dropTheSend = false;
    const run = openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY);
    const proposalId = Object.values(run.proposalIds)[0]!;
    const sending = raisingOn(ADA);
    const again = {
      ...sending,
      service: { ...sending.service, sealedProposals: () => readCompany((r) => r.listProposals()) }
    };
    /* RED WHEN: a raise sent again drops the approvals its band needs, so its identity is not the one written down and it can never be sent. */
    await expect(sendRaiseFromDevice(again, { viewingKey: KEY, runId })).resolves.toMatchObject({ id: proposalId });
    expect(open.has((await readCompany((r) => r.getProposal(proposalId)))!.chainId)).toBe(true);
  });

  it('A RETRY FROM THE VAULT IS RAISED AT THE BAND OF WHAT IT PAYS, KEPT WITH IT, AND APPROVED AT THAT BAND', async () => {
    /* The leg's 1400123 needs two approvals; one person's 700062 needs one. */
    aPolicyOnTheVault({ ...ONE_LONG_PERIOD, bands: [{ ceiling: '1000000', approvals: '1' }, ...BANDS.slice(1)] });
    const leg = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const retry = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
    const recorded = Object.values(openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY).payout!)[0]!;
    /* RED WHEN: a retry is raised at the leg's band, or at none - it is charged on its own total. */
    expect(recorded.required).toBe(2n);
    expect(recorded.retries?.[0]?.required).toBe(1n);
    const r = recorded.retries![0]!;
    expect((await readCompany((reads) => reads.getProposal(retry.id)))!.digest).toBe(
      toHex(pureCircuits.runPayload(fromHex(r.root), r.payees, r.opensAt, r.closesAt, 1n))
    );
    /* RED WHEN: another signer's device does not build the retry again at the approvals it was raised needing. */
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), retry.id))).resolves.toMatchObject({ vault: VAULT });
    expect(leg.id).not.toBe(retry.id);
    /* RED WHEN: the device that pays the retry makes its identity again at the leg's approvals, or at none. */
    await expect(
      privatePaymentsHere(recordsOn(BO), CO, runId, KEY, PAYING, undefined, retry.id)
    ).resolves.toMatchObject({ proposal: (await readCompany((reads) => reads.getProposal(retry.id)))!.chainId });
    /* RED WHEN: the retry is charged as its leg's proposal, or at the leg's approvals. */
    await expect(legToPayHere(recordsOn(BO), CO, runId, KEY, PAYING, undefined, retry.id)).resolves.toMatchObject({
      proposalId: retry.id,
      order: { required: '1' }
    });
  });

  it('A RETRY FROM THE VAULT THAT DID NOT REACH THE CHAIN IS SENT AGAIN AT THE APPROVALS IT WAS WRITTEN DOWN NEEDING', async () => {
    /* One person's 700062 needs one approval: the retry is written down needing one, not none. */
    aPolicyOnTheVault({ ...ONE_LONG_PERIOD, bands: [{ ceiling: '1000000', approvals: '1' }, ...BANDS.slice(1)] });
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    knobs.dropTheSend = true;
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] })).rejects.toThrow();
    knobs.dropTheSend = false;
    const written = Object.values(openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY).payout!)[0]!
      .retries![0]!;
    expect(written.required).toBe(1n);
    const proposalId = written.proposalId!;
    expect(open.has((await readCompany((r) => r.getProposal(proposalId)))!.chainId)).toBe(false);
    const sending = raisingOn(ADA, AFTER);
    const again = {
      ...sending,
      service: { ...sending.service, sealedProposals: () => readCompany((r) => r.listProposals()) }
    };
    /* RED WHEN: a retry sent again drops the approvals its band needs, so its identity is not the one written down and it can never be sent. */
    await expect(
      atTime(AFTER, () => sendRetryFromDevice(again, { viewingKey: KEY, runId, proposalId }))
    ).resolves.toMatchObject({ id: proposalId });
    expect(open.has((await readCompany((r) => r.getProposal(proposalId)))!.chainId)).toBe(true);
  });

  it('A VAULT WITH NO POLICY MARKER IS RAISED AS IT ALWAYS WAS, NEEDING NO APPROVALS BEYOND ITS OWN', async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const leg = Object.values(openSealedRun((await readCompany((r) => r.getRun(runId)))!, KEY).payout!)[0]!;
    /* RED WHEN: a vault with no policy is raised any differently from before. */
    expect((await readCompany((r) => r.getProposal(round.id)))!.digest).toBe(
      toHex(pureCircuits.runPayload(fromHex(leg.root), leg.payees, leg.opensAt, leg.closesAt, 0n))
    );
  });

  it('A WINDOW CROSSING FROM ONE PERIOD INTO THE NEXT, A TOTAL ABOVE EVERY BAND, AND ONE OVER THE LIMIT PER PERIOD ARE REFUSED BEFORE ANYTHING IS WRITTEN OR PROVED', async () => {
    const cases = [
      [
        'a window across two periods',
        { ...ONE_LONG_PERIOD, periodStart: String(NOW), periodLength: '5400' },
        /does not lie inside one period/u
      ],
      [
        'a window before the first period',
        { ...ONE_LONG_PERIOD, periodStart: String(NOW + 4000) },
        /does not lie inside one period/u
      ],
      [
        'a total above every band',
        { ...ONE_LONG_PERIOD, bands: BANDS.map((b) => ({ ...b, ceiling: '1000' })) },
        /this run's total is above every band of the spending policy/u
      ],
      [
        'a total over the limit',
        { ...ONE_LONG_PERIOD, periodLimit: '1400122' },
        /more than the vault it is paid from may pay in one period/u
      ]
    ] as const;
    for (const [why, terms, says] of cases) {
      roles.clear();
      policyVersions.length = 0;
      aPolicyOnTheVault({ ...terms, bands: [...terms.bands] });
      const before = await filedNow();
      /* RED WHEN: a run the chain would never charge is raised, its approvals collected and its fees spent. */
      await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE }), why).rejects.toThrow(says);
      expect(await filedNow(), why).toEqual(before);
      expect(proved, why).toHaveLength(0);
    }
    roles.clear();
    policyVersions.length = 0;
    aPolicyOnTheVault({ ...ONE_LONG_PERIOD, periodLimit: '1400123' });
    /* The control: exactly the limit, inside one period, in a band. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).resolves.toBeTruthy();
  });

  it('AN APPROVER REFUSES A ROUND NEEDING FEWER APPROVALS THAN ITS BAND, AS ITS OWN DEVICE READS THE POLICY NOW', async () => {
    /* Raised from a vault with no policy, needing none; the vault is then put under a policy. */
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    aPolicyOnTheVault(ONE_LONG_PERIOD);
    /* RED WHEN: the policy check runs only where a round is raised, so an approver collects approvals the chain will not charge. */
    await expect(approvingOn(recordsOn(BO), round.id)).rejects.toThrow(
      /raised needing 0 approvals, and its band .* needs 2/u
    );
  });

  it("A RAISE AND A RETRY ARE EACH DECIDED ON ONE READ OF THE COMPANY'S PROPOSALS AND ONE READ OF THE VAULT'S POLICY", async () => {
    aPolicyOnTheVault({ ...ONE_LONG_PERIOD, bands: [{ ceiling: '1000000', approvals: '1' }, ...BANDS.slice(1)] });
    let reads = 0;
    const counted = (at?: number): LegRaiseDoors => {
      const doors = raisingOn(ADA, at);
      return {
        ...doors,
        records: {
          ...doors.records,
          proposals: async () => {
            reads += 1;
            return await readCompany((r) => r.listProposals());
          }
        }
      };
    };
    const policyReads = rolesAsked.length;
    await raiseRunOnDevice(counted(), { runId, ...RAISE });
    /* RED WHEN: the raise checks read the proposals or the policy again, so the raise is decided on two reads that can disagree. */
    expect([reads, rolesAsked.length - policyReads]).toEqual([1, 1]);
    reads = 0;
    const before = rolesAsked.length;
    await raiseRetryOnDevice(counted(AFTER), { runId, ...RETRY, indices: [1] });
    /* RED WHEN: the retry's own refusals and the raise checks each read the proposals for themselves. */
    expect([reads, rolesAsked.length - before]).toEqual([1, 1]);
  });

  it("A DEVICE THAT CANNOT READ THE VAULT'S POLICY RAISES NOTHING, AND NOTHING IS WRITTEN", async () => {
    const before = await filedNow();
    const { spendingPolicies: _none, ...withoutPolicies } = recordsOn(ADA);
    /* RED WHEN: a device that cannot tell whether the vault has a policy raises as if it had none. */
    await expect(
      raiseRunOnDevice({ ...raisingOn(ADA), records: withoutPolicies }, { runId, ...RAISE })
    ).rejects.toThrow(/could not read the spending policy of the vault this run is paid from/u);
    expect(await filedNow()).toEqual(before);
    expect(proved).toHaveLength(0);
  });
});

/* Last of all, because the two people it adds stay on the company's roster. */
describe('ONE ADDRESS IS NOT PAID TWICE FOR A MONTH', () => {
  it('TWO PEOPLE PAID AT ONE ADDRESS ARE NOT RAISED, SO THE ADDRESS IS NOT PAID TWICE FOR THE MONTH', async () => {
    const one = await aPayee(63, 70);
    const two = await aPayee(64, 70);
    const both = (await drawRunHere(drawingOn(ADA), { period: nextPeriod() })).id;
    expect(openSealedRun((await readCompany((r) => r.getRun(both)))!, KEY).employees.map((e) => e.id)).toEqual(
      expect.arrayContaining([one, two])
    );
    const before = await filedNow();
    /* Last, because the two stay on the company's roster. RED WHEN: the device raises a run that pays one address twice for one month. */
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId: both, ...RAISE })).rejects.toThrow(
      /are paid at the same address/
    );
    expect(await filedNow()).toEqual(before);
  });
});

/* After the two above, who are made leavers first: a person paid publicly, in a token with a public form. */
describe('A PUBLIC PAYEE IS RAISED FROM THE DEVICE AS PUBLIC', () => {
  it('A LEG PAYING A PUBLIC ADDRESS IS RAISED FROM THE DEVICE, ITS PUBLIC MONEY ASKED AS PUBLIC ON THE DEVICE, AND REFUSED THERE WHEN THE VAULT HOLDS TOO LITTLE PUBLICLY', async () => {
    for (const here of (await readPeopleHere(peopleOn(ADA))).people.filter((p) =>
      ['Payee 63', 'Payee 64'].includes(p.person.name)
    )) {
      await setStatusHere(peopleOn(ADA), here, 'leaver', LEFT);
    }
    await aPayee(65, 65, { address: unshieldedPayeeFor('65'.repeat(32), NETWORK).bech32, asset: NIGHT });
    const drawn = (await drawRunHere(drawingOn(ADA), { period: nextPeriod() })).id;
    const before = await filedNow();
    knobs.heldPublicly = 3n;
    /* RED WHEN: the vault's public money is not read on the raising device, so a run it cannot pay publicly is written down. */
    await expect(
      raiseRunOnDevice(raisingOn(ADA), { runId: drawn, ...RAISE, asset: NIGHT, form: 'unshielded' })
    ).rejects.toThrow(/the vault holds .* publicly and this proposal asks it to pay/u);
    expect(await filedNow()).toEqual(before);
    knobs.heldPublicly = null;
    /* Raised and filed as made, its records entered as the raising device enters them, so the cases after this one read a company whose records name every run. */
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId: drawn, ...RAISE, asset: NIGHT, form: 'unshielded' });
    /* RED WHEN: a public payee's payment is named as anything but public, so the vault is asked for it as private money. */
    expect(vaultAsks.at(-1)).toMatchObject({ vault: VAULT, payments: [{ kind: 'unshielded', amount: '700065' }] });
    expect(await readCompany((r) => r.getProposal(round.id))).not.toBeNull();
  });
});
