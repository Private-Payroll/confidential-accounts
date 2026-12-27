/**
 * A retry is raised on a signer's device, and every approver of a round runs the checks its raiser ran; the company, its server and
 * the chain are the ones a leg is raised over.
 */
import './a-leg-is-raised-on-the-device.test-support.js';

import { pureCircuits } from 'vaults-contracts/account';
import { fromHex, type Hex, randomBytes, toHex } from 'vaults-core/core/crypto.js';
import { signRunFiling } from 'vaults-core/core/run-filing.js';
import { openSealedRun, sealedRunOf } from 'vaults-core/core/run-legs.js';
import { payKeyCommitmentOf } from 'vaults-core/midnight/pay-key-commitment.js';
import { buildRun, paidMovementOfLeaf, paidOnceOfNonce } from 'vaults-core/midnight/payout-tree.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { payRecordNonceOf } from 'vaults-core/midnight/run-keys.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { openTheRoundHere } from 'vaults-web-shared/governed-call-on-device.js';
import { inviteHere } from 'vaults-web-shared/invitation-on-device.js';
import { type InvitingCompany } from 'vaults-web-shared/invitation-refusals.js';
import { privatePaymentsHere } from 'vaults-web-shared/payments-made-here.js';
import { raiseRetryOnDevice, raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { readPeopleHere, setStatusHere } from 'vaults-web-shared/people-on-device.js';
import { RAISE_CHECKS, type RaiseCheck } from 'vaults-web-shared/raise-checks-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import {
  believedProposalIdsOnChainHere,
  type CompanyRecordsHere,
  keptRunHere,
  runRebuiltHere,
  signedStateHere
} from 'vaults-web-shared/run-rebuilt-here.js';
import { writesOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { payKeyMadeWith, refuseWhatThisDeviceDidNotMake } from 'vaults-web-shared/what-this-device-made.js';
import { describe, expect } from 'vitest';

import { TEST_NETWORK_COLOUR } from '../testing/a-test-network.js';
import {
  ACME,
  ADA,
  BO,
  CO,
  fromAda,
  keptNow,
  KEY,
  ORIGIN,
  recordsUnder,
  wire
} from './a-company-of-two-seats.test-support.js';
import {
  AFTER,
  approvingOn,
  atTime,
  drawingOn,
  filedNow,
  it,
  KEY1,
  knobs,
  LEFT,
  legOf,
  movements,
  neverHeld,
  nextPeriod,
  NOW,
  oneCheck,
  open,
  pay,
  PAY_RECORD_KEY,
  PAYING,
  peopleOn,
  proved,
  RAISE,
  raisingOn,
  recordsOn,
  RETRY,
  runId,
  storedFor,
  theChainNow,
  VAULT,
  vaultAsks,
  walletReads
} from './a-leg-is-raised-on-the-device.test-support.js';

/* ── A RETRY OF SOME OF A LEG'S PEOPLE ────────────────────────────────────── */

describe("A RETRY IS RAISED ON THE SIGNER'S DEVICE, OVER A TREE OF ONLY THE PEOPLE IT NAMES", () => {
  it("IS FILED WITH THE RUN AS RAISED, OVER ITS OWN TREE, AND ANOTHER SIGNER'S DEVICE BUILDS IT AGAIN", async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const leg = await legOf(runId);
    const round = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
    const retry = (await legOf(runId)).retries!.find((r) => r.proposalId === round.id)!;
    /* RED WHEN: the retry is raised over the leg's whole tree - its approval then lets anybody on the leg be paid. */
    expect(retry.originalIndices).toEqual([1]);
    expect(retry.payees).toBe(1n);
    expect(retry.root).not.toBe(leg.root);
    /* RED WHEN: the retry is not filed with the run, or the run loses the seat's signature. */
    expect((await keptNow.at(CO).read((r) => r.getRun(runId)))!.proposalIds).toContain(round.id);
    expect((await keptNow.at(CO).read((r) => r.getRun(runId)))!.filedBy?.publicKey).toBe(ADA.statement.signingKey);
    expect(open.has((await keptNow.at(CO).read((r) => r.getProposal(round.id)))!.chainId)).toBe(true);
    /* RED WHEN: the retry another signer's device builds again is not the one raised. */
    const { made } = await runRebuiltHere(recordsOn(BO), CO, round.id, KEY);
    expect(made.retry).toEqual([1]);
    const proposal = (await keptNow.at(CO).read((r) => r.getProposal(round.id)))!;
    /* The salt the raising device made the proposal's identity with, as it was proved. */
    const { salt } = proved.find((p) => p.order.circuit === 'propose' && p.order.proposal === proposal.chainId)!.opened;
    /* RED WHEN: a retry is raised with a salt not made over the root of the leg it pays again, from the fresh half its proposal seals. */
    const { vouched } = await atTime(AFTER, () =>
      openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))
    );
    expect(salt).toBe(
      toHex(pureCircuits.retrySaltOf(fromHex(leg.root), fromHex(vouchedFreshOf(vouched!.head, vouched!.r))))
    );
    /* RED WHEN: the fresh half, or what it is made from, is written on the retry's record too. */
    expect(Object.keys(retry)).not.toContain('fresh');
    expect(Object.keys(retry)).not.toContain('vouched');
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
    /* RED WHEN: the vault's money is asked on the raising device about the leg's people rather than the retry's one. */
    expect(vaultAsks.at(-1)!.payments.map((p) => p.amount)).toEqual([String(leg.facts![1]!.amount)]);
    /* RED WHEN: an approver holds a retry's commitment to the leg's whole list of payments rather than the people it names. */
    await expect(
      atTime(AFTER, () => openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO)))
    ).resolves.toMatchObject({ vault: VAULT });
  });

  it('A RETRY THAT NAMES NOBODY, SOMEBODY TWICE OR NOBODY ON THE LEG, OR OF A LEG NOT RAISED, IS REFUSED AND NOTHING IS FILED', async () => {
    const before = await filedNow();
    /* RED WHEN: a retry of a leg with no round on the chain is raised. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] })).rejects.toThrow(
      /has not been raised/
    );
    expect(await filedNow()).toEqual(before);
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const raised = await filedNow();
    for (const [indices, says] of [
      [[], /names nobody/],
      [[0, 0], /named twice/],
      [[5], /there is no person 5/]
    ] as const) {
      /* RED WHEN: a retry naming nobody, somebody twice or somebody not on the leg is raised. */
      await expect(
        raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [...indices] })
      ).rejects.toThrow(says);
      expect(await filedNow()).toEqual(raised);
    }
  });

  it('A RETRY OF A LEG THE CHAIN WAS NEVER SEEN TO HOLD, OR OF A LEG WHOSE RECORD DOES NOT BUILD ITS LEAVES AGAIN, IS REFUSED', async () => {
    knobs.dropTheSend = true;
    await expect(raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE })).rejects.toThrow(/dropped the connection/);
    knobs.dropTheSend = false;
    /* RED WHEN: a retry is raised on a leg whose own round never reached the chain. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] })).rejects.toThrow(
      /has no round the chain has been seen to hold/
    );
    const other = (await drawRunHere(drawingOn(ADA), { period: '2026-12' })).id;
    await raiseRunOnDevice(raisingOn(ADA), { runId: other, ...RAISE });
    const kept = openSealedRun((await keptNow.at(CO).read((r) => r.getRun(other)))!, KEY);
    const [leg, firstLeg] = Object.entries(kept.payout!)[0]!;
    const swapped = {
      ...kept,
      payout: { ...kept.payout!, [leg]: { ...firstLeg, leaves: ['ee'.repeat(32), ...firstLeg.leaves.slice(1)] } }
    };
    /* Ada's seat files the run again with the leg's first leaf swapped, and enters it. */
    const swappedRun = signRunFiling(CO, sealedRunOf(swapped, KEY, 0), ADA.signingSecret as Hex);
    await keptNow.run({ ...swappedRun, wiring: 'simulated' });
    await ADA.entered.enter([{ store: 'run', run: swappedRun }]);
    /* RED WHEN: a retry is built from leaves its leg's record holds without building them again here - it would pay at other leaves. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId: other, ...RETRY, indices: [0] })).rejects.toThrow(
      /does not build its own leaves again/
    );
  });

  it('A RETRY OF A LEG WHOSE RECORD HOLDS MORE LEAVES THAN ITS PEOPLE IS REFUSED BEFORE ANYTHING IS BUILT OR SENT', async () => {
    const other = (await drawRunHere(drawingOn(ADA), { period: nextPeriod() })).id;
    await raiseRunOnDevice(raisingOn(ADA), { runId: other, ...RAISE });
    const kept = openSealedRun((await keptNow.at(CO).read((r) => r.getRun(other)))!, KEY);
    const [leg, firstLeg] = Object.entries(kept.payout!)[0]!;
    const longer = {
      ...kept,
      payout: { ...kept.payout!, [leg]: { ...firstLeg, leaves: [...firstLeg.leaves, 'ee'.repeat(32)] } }
    };
    const longerRun = signRunFiling(CO, sealedRunOf(longer, KEY, 0), ADA.signingSecret as Hex);
    await keptNow.run({ ...longerRun, wiring: 'simulated' });
    await ADA.entered.enter([{ store: 'run', run: longerRun }]);
    const built = proved.length;
    const held = open.size;
    /* RED WHEN: a retry is built over a leg whose leaves outnumber its people, so a leaf is paid that belongs to nobody named. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId: other, ...RETRY, indices: [0] })).rejects.toThrow(
      /lists \d+ people and was raised over \d+ leaves.*Nothing was written down or sent, and no fee was spent\./u
    );
    expect(proved.length).toBe(built);
    expect(open.size).toBe(held);
  });

  it('WHILE THE LEG CAN STILL PAY, OR ANOTHER RETRY CAN, OR ONE WRITTEN DOWN IS NOT YET SENT, A RETRY OF THE SAME PEOPLE IS REFUSED', async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    /* RED WHEN: a retry is raised while the leg's own round can still pay the same people. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, NOW), { runId, ...RETRY, indices: [0] })).rejects.toThrow(
      /can still pay everybody on it until/
    );
    const first = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] });
    /* RED WHEN: a second retry covers somebody a live retry can still pay. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0, 1] })).rejects.toThrow(
      new RegExp(`#1 is already on retry ${first.id}`)
    );
    knobs.dropTheSend = true;
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] })).rejects.toThrow(
      /dropped the connection/
    );
    knobs.dropTheSend = false;
    /* RED WHEN: a retry written down and not sent is raised again as a second round, rather than sent as itself. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] })).rejects.toThrow(
      /already written down, as prp_/
    );
    /* RED WHEN: one the chain never held still stands in the way after its window has closed, when no payment against it can land. */
    const later = await raiseRetryOnDevice(raisingOn(ADA, NOW + 9000), { runId, ...RETRY, indices: [1] }).catch(
      (e: Error) => e
    );
    expect(later instanceof Error ? later.message : '').not.toMatch(/already written down, as prp_/);
  });

  it('A RETRY OF SOMEBODY THE CHAIN RECORDS PAID FOR THE MONTH IS REFUSED WHERE IT IS PROVED', async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const record = (await legOf(runId)).records![0]!;
    movements.add(paidOnceOfNonce(payRecordNonceOf(PAY_RECORD_KEY, record)));
    /* Paid by the leg's own round: both entries a payment leaves, each known to the company's records. */
    movements.add(paidMovementOfLeaf((await legOf(runId)).leaves[0]!));
    const before = await filedNow();
    /* RED WHEN: a retry is proved over somebody the chain already records paid for the month. */
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] })).rejects.toThrow(
      /already recorded as paid/
    );
    expect(await filedNow()).toEqual(before);
    /* RED WHEN: who is paid is read from the account state the service serves, which here says nobody is, and not by the wallet. */
    knobs.servedLies = true;
    await expect(raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] })).rejects.toThrow(
      /already recorded as paid/
    );
    expect(await filedNow()).toEqual(before);
  });

  it("A SERVED STATE THAT LIES ABOUT THE PAY-RECORD KEY OR WHO IS PAID CHANGES NOTHING: THE WALLET'S READ IS WHAT IS CHECKED", async () => {
    knobs.servedLies = true;
    /* RED WHEN: the pay-record key is held to the commitment the service served rather than the one the wallet read. */
    const sent = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    expect(sent.raisedAt).toBeTruthy();
    /* RED WHEN: the wallet is not asked about the payments of everybody the run pays. It is asked about the company's other
     * runs' payments too, since every run the company filed is listed. */
    const record = (await legOf(runId)).records!;
    expect(walletReads.at(-1)).toEqual(
      expect.arrayContaining(record.map((r) => paidOnceOfNonce(payRecordNonceOf(PAY_RECORD_KEY, r))))
    );
  });
});

/* ── THE RAISE CHECKS: ONE LIST, RUN BY THE RAISER AND BY EVERY APPROVER ──── */

/** Bo's device, reading the company's people with `p` of them as people it does not believe. */
const doubting = (...people: string[]): CompanyRecordsHere => ({
  ...recordsOn(BO),
  people: async () => {
    const read = await readPeopleHere(peopleOn(BO));
    return { ...read, notBelieved: [...read.notBelieved, ...people] };
  }
});

describe('THE RAISE CHECKS ARE ONE LIST, RUN WHERE A ROUND IS RAISED AND AGAIN WHEREVER IT IS APPROVED', () => {
  it('EVERY CHECK ON THE LIST RUNS WHERE A LEG IS RAISED, WHERE A RETRY IS RAISED, AND WHERE EACH IS APPROVED', async () => {
    const ran: string[] = [];
    const list: readonly RaiseCheck[] = RAISE_CHECKS;
    if (!Array.isArray(list)) throw new Error('the raise checks are not a list');
    const watched: RaiseCheck = {
      name: 'watched',
      check: (r) => {
        ran.push(r.made.retry === undefined ? 'leg' : `retry ${r.made.retry.join()}`);
      }
    };
    list.push(watched);
    try {
      const leg = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
      await approvingOn(recordsOn(BO), leg.id);
      const retry = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
      await atTime(AFTER, () => approvingOn(recordsOn(BO), retry.id));
    } finally {
      list.pop();
    }
    /* RED WHEN: a raise, a retry or an approval of either skips the list, or runs a list of its own. */
    expect(ran).toEqual(['leg', 'leg', 'retry 1', 'retry 1']);
  });

  it("AN APPROVER REFUSES A LEG OVER THE COMPANY'S CEILING, AND THE REFUSAL DOES NOT SAY THE SERVICE APPLIES IT", async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    /* The company's own ceiling, as the approving device reads it now, is lower than the leg pays. */
    knobs.policy = {
      limitsByRole: { admin: { [TEST_NETWORK_COLOUR]: { perTransaction: 1000n, perPeriod: null, periodDays: 1 } } }
    };
    const refused = await approvingOn(recordsOn(BO), round.id).catch((e: Error) => e);
    /* RED WHEN: an approver does not run the ceiling the raiser ran, judged for the seat that filed the proposal. */
    expect(refused).toBeInstanceOf(Error);
    if (!(refused instanceof Error)) throw refused;
    expect(refused.message).toMatch(
      /this company's own policy, which the chain does not apply: .* per-transaction .* for role "admin"/u
    );
    /* RED WHEN: the ceiling's refusal still says the service applies it. */
    expect(refused.message).not.toMatch(/applied by this service/u);
    knobs.policy = { limitsByRole: {} };
    await expect(approvingOn(recordsOn(BO), round.id)).resolves.toMatchObject({ vault: VAULT });
  });

  it("AN APPROVER REFUSES WHILE THE CHAIN, AS ITS OWN WALLET READS IT, HOLDS A ROUND THE COMPANY'S RECORDS DO NOT", async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    open.set('ef'.repeat(32), 0);
    /* RED WHEN: an approver does not run the check the raiser ran, or runs it on the account state the service serves. */
    knobs.servedLies = true;
    await expect(approvingOn(recordsOn(BO), round.id)).rejects.toThrow(
      /1 open round .* that this company's records cannot account for/u
    );
    knobs.servedLies = false;
    open.delete('ef'.repeat(32));
    await expect(approvingOn(recordsOn(BO), round.id)).resolves.toMatchObject({ vault: VAULT });
  });

  it('AN APPROVER REFUSES A LEG PAYING SOMEBODY IT WOULD NOT PAY', async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const second = openSealedRun((await keptNow.at(CO).read((r) => r.getRun(runId)))!, KEY).employees[1]!;
    /* RED WHEN: an approver of a leg does not hold everybody on it to the people it believes. */
    await expect(approvingOn(doubting(second.id), round.id)).rejects.toThrow(
      new RegExp(`${second.name} is on this run, and this device does not believe`, 'u')
    );
  });

  it('A RETRY IS APPROVED WHEN SOMEBODY IT DOES NOT NAME HAS LEFT, AND REFUSED WHEN SOMEBODY IT NAMES HAS', async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const round = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
    const [first, second] = openSealedRun((await keptNow.at(CO).read((r) => r.getRun(runId)))!, KEY).employees;
    /* RED WHEN: an approver of a retry holds everybody on the leg to the people it believes, so one who left blocks every retry. */
    await expect(atTime(AFTER, () => approvingOn(doubting(first!.id), round.id))).resolves.toMatchObject({
      vault: VAULT
    });
    /* RED WHEN: an approver of a retry does not hold the people it names to the people it believes. */
    await expect(atTime(AFTER, () => approvingOn(doubting(second!.id), round.id))).rejects.toThrow(
      new RegExp(`${second!.name} is on this run, and this device does not believe`, 'u')
    );
  });
});

/* ── THE CHECKS ON A LEG'S ROUNDS AND A RETRY'S, RUN BY EVERY APPROVER ────── */

/** A window for the leg raised again after the first one's has closed. */
const LATER = { viewingKey: KEY, vault: VAULT, opensAt: String(AFTER + 100), closesAt: String(AFTER + 3600) };
/** A round withdrawn (record marked, chain no longer holding it) or held open again by both; the proposal record set to `status`. */
const standing = async (id: string, status: 'open' | 'cancelled') => {
  const kept = (await keptNow.at(CO).read((r) => r.getProposal(id)))!;
  await keptNow.proposal({ ...kept, status });
  if (status === 'cancelled') open.delete(kept.chainId.toLowerCase());
  else open.set(kept.chainId.toLowerCase(), 0);
};

describe("EVERY APPROVER OF A ROUND RUNS THE CHECKS ITS RAISER RAN ON THE LEG'S OTHER ROUNDS", () => {
  it('A LEG RAISED AGAIN IS REFUSED BY AN APPROVER WHILE A RETRY ON IT CAN STILL PAY SOME OF ITS PEOPLE', async () => {
    const first = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const retry = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
    await standing(retry.id, 'cancelled');
    await standing(first.id, 'cancelled');
    const again = await raiseRunOnDevice(raisingOn(ADA, AFTER), { runId, ...LATER });
    /* The company's records hold the retry live after all: its withdrawal did not take. */
    await standing(retry.id, 'open');
    /* RED WHEN: an approver of a leg does not ask whether a retry on it can still pay some of the same people. */
    await expect(approvingOn(recordsOn(BO), again.id)).rejects.toThrow(
      new RegExp(`a retry on it is still live \\(${retry.id}\\)`, 'u')
    );
    await standing(retry.id, 'cancelled');
    /* RED WHEN: an approver refuses the leg's round because the run points at it - the proposal it is approving. */
    await expect(approvingOn(recordsOn(BO), again.id)).resolves.toMatchObject({ vault: VAULT });
  });

  it("A LEG RAISED AGAIN IS REFUSED BY AN APPROVER WHILE THE LEG'S EARLIER ROUND MAY STILL BE ON THE CHAIN", async () => {
    const first = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    await standing(first.id, 'cancelled');
    const again = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    /* The chain holds the first round after all - its withdrawal did not take - while the service's record still says withdrawn. */
    open.set((await keptNow.at(CO).read((r) => r.getProposal(first.id)))!.chainId.toLowerCase(), 0);
    /* RED WHEN: an approver of a leg does not ask whether another round of the leg may still be on the chain, or asks the service. */
    await expect(approvingOn(recordsOn(BO), again.id)).rejects.toThrow(
      new RegExp(`is written down as proposal ${first.id}, which may be on the network`, 'u')
    );
    await standing(first.id, 'cancelled');
    /* RED WHEN: an approver counts the proposal it is approving as another round of the leg. */
    await expect(approvingOn(recordsOn(BO), again.id)).resolves.toMatchObject({ vault: VAULT });
  });

  it("A LEG RAISED AGAIN AFTER ITS EARLIER ROUND'S OWN WINDOW CLOSED, A ROUND THE CHAIN NEVER HELD, IS APPROVED: THAT ROUND IS HELD TO THE WINDOW IT WAS RAISED WITH", async () => {
    const first = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    /* The chain never held it - the service refused it, or it was withdrawn before it was sent - and the service says withdrawn. */
    neverHeld.add((await keptNow.at(CO).read((r) => r.getProposal(first.id)))!.chainId.toLowerCase());
    await standing(first.id, 'cancelled');
    /* After its window, the leg is raised again: the run's record of the leg now names only the second round and its window. */
    const again = await raiseRunOnDevice(raisingOn(ADA, AFTER), { runId, ...LATER });
    expect(again.id).not.toBe(first.id);
    /* RED WHEN: the earlier round's window is read from the run's record of the leg, which no longer names it - it would stay live for good, and no approver would approve the leg's next round. */
    await atTime(AFTER + 200, () =>
      expect(approvingOn(recordsOn(BO), again.id)).resolves.toMatchObject({ vault: VAULT })
    );
    /* RED WHEN: the earlier round is taken as past its window before that window closes - its proof could still be sent. */
    await atTime(NOW + 7_000, () =>
      expect(approvingOn(recordsOn(BO), again.id)).rejects.toThrow(
        new RegExp(`is written down as proposal ${first.id}, which may be on the network`, 'u')
      )
    );
  });

  it("A RETRY IS REFUSED BY AN APPROVER WHILE ITS LEG'S OWN ROUND CAN STILL PAY, OR WAS NEVER SEEN ON THE CHAIN", async () => {
    const leg = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const round = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [1] });
    /* RED WHEN: an approver of a retry does not ask whether the leg's own round can still pay everybody on it, by its own clock. */
    await expect(atTime(NOW, () => approvingOn(recordsOn(BO), round.id))).rejects.toThrow(
      /can still pay everybody on it until/u
    );
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), round.id))).resolves.toMatchObject({ vault: VAULT });
    const chainId = (await keptNow.at(CO).read((r) => r.getProposal(leg.id)))!.chainId.toLowerCase();
    neverHeld.add(chainId);
    /* RED WHEN: an approver of a retry does not ask whether the chain ever held the leg's own round. */
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), round.id))).rejects.toThrow(
      /has no round the chain has been seen to hold/u
    );
    neverHeld.delete(chainId);
    /* RED WHEN: the service's word that it raised the leg's round stands in for the chain's. */
    await keptNow.proposal({
      ...(await keptNow.at(CO).read((r) => r.getProposal(leg.id)))!,
      raisedAt: '2026-10-09T00:00:00.000Z'
    });
    neverHeld.add(chainId);
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), round.id))).rejects.toThrow(
      /has no round the chain has been seen to hold/u
    );
    neverHeld.delete(chainId);
  });

  it('A RETRY IS REFUSED BY AN APPROVER WHILE ANOTHER RETRY OF THE LEG CAN STILL PAY SOMEBODY IT NAMES', async () => {
    await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE });
    const one = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0] });
    await standing(one.id, 'cancelled');
    const both = await raiseRetryOnDevice(raisingOn(ADA, AFTER), { runId, ...RETRY, indices: [0, 1] });
    /* The company's records hold the first retry live after all: its withdrawal did not take. */
    await standing(one.id, 'open');
    /* RED WHEN: an approver of a retry does not ask whether another retry can still pay somebody it names. */
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), both.id))).rejects.toThrow(
      new RegExp(`#1 is already on retry ${one.id}`, 'u')
    );
    await standing(one.id, 'cancelled');
    /* RED WHEN: an approver counts the retry it is approving as another retry over the same people. */
    await expect(atTime(AFTER, () => approvingOn(recordsOn(BO), both.id))).resolves.toMatchObject({ vault: VAULT });
  });
});

/* The company's keys after a change, as a staying seat holds them: the new key at epoch 2 and the older ones through it.
 * A case above filed a run at epoch 1 under the founding key, so every run the records name must open here. */
const PAY_KEY_2 = toHex(randomBytes(32));
const AFTER_THE_CHANGE = Object.freeze({
  epoch: 2,
  key: KEY1,
  newest: 2,
  payKeys: new Map([[payKeyCommitmentOf(PAY_KEY_2), PAY_KEY_2]]),
  keyAt: (e: number): Hex => {
    if (e === 0 || e === 1) return KEY;
    if (e === 2) return KEY1;
    throw new Error(`no key of the company at epoch ${e}`);
  },
  sealing: () => ({ key: KEY1, epoch: 2 })
});

describe("AFTER THE COMPANY'S KEY CHANGES, A RUN IS RAISED, BUILT AGAIN AND PAID ON EVERY STAYING DEVICE, AND THE SIGNER WHO LEFT OPENS NOTHING FILED AFTER", () => {
  /* First, while every record of the company is still sealed under the founding key. */
  it("EVERY OLDER RECORD STILL OPENS UNDER ITS OWN EPOCH'S KEY ON A STAYING DEVICE", async () => {
    const before = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, asset: TEST_NETWORK_COLOUR });
    /* RED WHEN: a proposal sealed before the change no longer opens on a device holding the new key. */
    await expect(
      openTheRoundHere(storedFor(BO), CO, before.id, AFTER_THE_CHANGE, false, recordsOn(BO))
    ).resolves.toMatchObject({ vault: VAULT });
    /* RED WHEN: the people, the state or a run sealed before the change are opened with the key in force. */
    expect(
      (await readPeopleHere({ ...peopleOn(BO), company: { ...ACME, viewingKey: AFTER_THE_CHANGE } })).people.length
    ).toBeGreaterThan(0);
    expect((await keptRunHere(recordsOn(BO), CO, runId, AFTER_THE_CHANGE)).run.id).toBe(runId);
  });

  /* Still before any record is sealed under the new key: the pause stops every sealer, and nothing it holds back is filed. */
  it('WHILE THE KEY IS BEING CHANGED, NO RUN IS DRAWN OR RAISED AND NO PERSON IS INVITED OR CHANGED, AND NOTHING IS FILED', async () => {
    const { CompanyKeyBeingChanged } = await import('vaults-web-shared/company-key-here.js');
    /* The company's keys after a signer's removal is carried out on the chain, before the key they held is replaced. */
    const paused = {
      epoch: 0,
      key: KEY,
      newest: 0,
      keyAt: (): Hex => KEY,
      sealing: () => {
        throw new CompanyKeyBeingChanged("the company's key is being changed");
      }
    };
    const before = await filedNow();
    /* RED WHEN: a run is drawn under the key in force without asking whether sealing is paused. */
    await expect(drawRunHere({ ...drawingOn(ADA), viewingKey: paused }, { period: nextPeriod() })).rejects.toThrow(
      CompanyKeyBeingChanged
    );
    /* RED WHEN: a run and its proposal are sealed while sealing is paused, readable by the signer who left. */
    await expect(
      raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, asset: TEST_NETWORK_COLOUR, viewingKey: paused })
    ).rejects.toThrow(CompanyKeyBeingChanged);
    expect(await filedNow()).toEqual(before);
    /* RED WHEN: a person invited while sealing is paused is sealed under the key the signer who left holds. */
    await expect(
      inviteHere(
        { ...ACME, viewingKey: paused } as InvitingCompany,
        ADA,
        'employee',
        pay(78),
        ORIGIN,
        writesOver(fromAda)
      )
    ).rejects.toThrow(CompanyKeyBeingChanged);
    /* RED WHEN: a person's record changed while sealing is paused is sealed under that key. */
    const here = (await readPeopleHere({ ...peopleOn(ADA), company: { ...ACME, viewingKey: paused } })).people[0]!;
    const kept = (await (await recordsUnder()).get('person', here.person.id))!.version;
    await expect(
      setStatusHere({ ...peopleOn(ADA), company: { ...ACME, viewingKey: paused } }, here, 'leaver', LEFT)
    ).rejects.toThrow(CompanyKeyBeingChanged);
    expect((await (await recordsUnder()).get('person', here.person.id))!.version).toBe(kept);
  });

  it('EVERY READER HANDS THE ONE CHECK THE EPOCH ITS RECORD WAS SEALED AT, SO ONE SEALED UNDER AN OLDER KEY THAN THE ONE IN FORCE IS REFUSED', async () => {
    const round = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, asset: TEST_NETWORK_COLOUR });
    oneCheck.inForce = 1;
    try {
      /* RED WHEN: the people's reader hands the check no epoch, so a person sealed under the key the signer who left holds is believed. */
      const read = await readPeopleHere(peopleOn(BO));
      expect(read.people).toEqual([]);
      /* RED WHEN: the run's reader hands the check no epoch. */
      await expect(keptRunHere(recordsOn(BO), CO, runId, KEY)).rejects.toThrow(
        /sealed under an older key than the one in force/u
      );
      /* RED WHEN: the reader of the proposals the chain holds hands the check no epoch. */
      expect((await believedProposalIdsOnChainHere(recordsOn(BO), CO)).has(round.id)).toBe(false);
      /* RED WHEN: a proposal opened to be approved is judged without its epoch. */
      await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))).rejects.toThrow(
        /does not believe the company's record of this proposal \(it is sealed under an older key/u
      );
    } finally {
      oneCheck.inForce = null;
    }
    /* The control: with no newer key in force, the same records are believed. */
    expect((await readPeopleHere(peopleOn(BO))).people.length).toBeGreaterThan(0);
    expect((await believedProposalIdsOnChainHere(recordsOn(BO), CO)).has(round.id)).toBe(true);
  });

  it('A LEG RAISED BEFORE THE KEY CHANGED IS BUILT AGAIN AND RETRIED AFTER IT UNDER THE SEED IT WAS RAISED UNDER, AND THE PAY RECORD KEY STAYS THE SAME', async () => {
    const before = await raiseRunOnDevice(raisingOn(ADA), { runId, ...RAISE, asset: TEST_NETWORK_COLOUR });
    const leg = await legOf(runId);
    expect(leg.payKeyEpoch).toBe(0);
    /* RED WHEN: another staying device builds a leg raised before the change again under the seed in force now, so every leaf differs and no payment of the approved leg is accepted. */
    const { made } = await runRebuiltHere(recordsOn(BO), CO, before.id, AFTER_THE_CHANGE);
    expect(made.identity.payKeyEpoch).toBe(0);
    const rebuilt = buildRun(
      made.identity,
      [...made.facts],
      vaultDetails,
      { key: payKeyMadeWith(made, 0), records: [...made.records] },
      made.asset
    );
    expect(rebuilt.tree.root).toBe(leg.root);
    expect(rebuilt.tree.leaves).toEqual(leg.leaves);
    /* Its control: the same leg built under another pay key is another tree. */
    const underTheNewSeed = buildRun(
      made.identity,
      [...made.facts],
      vaultDetails,
      { key: '6f'.repeat(32) as Hex, records: [...made.records] },
      made.asset
    );
    expect(underTheNewSeed.tree.root).not.toBe(leg.root);

    /* RED WHEN: a change of the company's key brings a new pay record key, so a month paid before it would be paid again under another nonce. */
    const was = await signedStateHere(recordsOn(BO), CO, KEY);
    const now = await signedStateHere(recordsOn(BO), CO, AFTER_THE_CHANGE);
    expect(now.payKey).toBe(was.payKey);

    /* The retry is raised after the change, so its leg's seed epoch and its record's sealing epoch differ. RED WHEN: its leaves come
     * from the seed in force now rather than the leg's own, or a device rebuilding it takes the seed epoch from the sealing epoch. */
    const round = await raiseRetryOnDevice(raisingOn(ADA, AFTER), {
      runId,
      ...RETRY,
      asset: TEST_NETWORK_COLOUR,
      viewingKey: AFTER_THE_CHANGE,
      indices: [1]
    });
    expect((await keptNow.at(CO).read((r) => r.getRun(runId)))!.keyEpoch).toBe(2);
    const { made: again } = await runRebuiltHere(recordsOn(BO), CO, round.id, AFTER_THE_CHANGE);
    expect(again.identity.payKeyEpoch).toBe(0);
    expect(again.retry).toEqual([1]);
  });

  it('A RUN DRAWN UNDER THE OLD KEY IS RAISED UNDER THE NEW ONE, ANOTHER STAYING DEVICE BUILDS IT AGAIN AND PAYS IT, THE OLD KEY OPENS NONE OF IT, AND A PERSON INVITED AFTER IS SEALED UNDER THE NEW KEY', async () => {
    /* The run drawn before the change, under the founding key, as every older record is. */
    expect((await keptNow.at(CO).read((r) => r.getRun(runId)))!.keyEpoch).toBe(0);
    const round = await raiseRunOnDevice(raisingOn(ADA), {
      runId,
      ...RAISE,
      asset: TEST_NETWORK_COLOUR,
      viewingKey: AFTER_THE_CHANGE
    });
    const kept = (await keptNow.at(CO).read((r) => r.getRun(runId)))!;
    const proposal = (await keptNow.at(CO).read((r) => r.getProposal(round.id)))!;
    /* RED WHEN: a run or its proposal is sealed at the epoch of a key the signer who left still holds. */
    expect([kept.keyEpoch, proposal.keyEpoch]).toEqual([2, 2]);
    expect(openSealedRun(kept, KEY1).id).toBe(runId);
    /* RED WHEN: the run as raised opens under the founding key, so the signer who left reads who it pays. */
    expect(() => openSealedRun(kept, KEY)).toThrow();
    /* RED WHEN: another staying device opens the run or its proposal with the key in force rather than the key of its own epoch, or
     * takes the run's pay key epoch from the directory's: the chain's pay key has not changed, so the run is under its epoch 0. */
    const { made } = await runRebuiltHere(recordsOn(BO), CO, round.id, AFTER_THE_CHANGE);
    expect(made.identity.payKeyEpoch).toBe(0);
    await expect(
      openTheRoundHere(storedFor(BO), CO, round.id, AFTER_THE_CHANGE, false, recordsOn(BO))
    ).resolves.toMatchObject({ vault: VAULT });
    /* RED WHEN: the paying device cannot make the run again from the records after the change. */
    await expect(
      privatePaymentsHere(recordsOn(BO), CO, runId, AFTER_THE_CHANGE, PAYING, { asset: TEST_NETWORK_COLOUR })
    ).resolves.toMatchObject({ proposal: proposal.chainId });
    /* RED WHEN: the signer who left, holding only the founding key, opens the proposal raised after the change. */
    await expect(openTheRoundHere(storedFor(BO), CO, round.id, KEY, false, recordsOn(BO))).rejects.toThrow(
      /cannot read the company's record of this proposal/u
    );
    /* RED WHEN: the company's keys cross to the service on any request of the raise. */
    expect(wire.some((w) => w.includes(KEY1))).toBe(false);
    /* RED WHEN: a run drawn after the change is sealed at the epoch of a key the signer who left still holds. */
    const readsAfter = {
      ...recordsOn(ADA),
      people: () => readPeopleHere({ ...peopleOn(ADA), company: { ...ACME, viewingKey: AFTER_THE_CHANGE } })
    };
    const drawn = await drawRunHere(
      { ...drawingOn(ADA), viewingKey: AFTER_THE_CHANGE, records: readsAfter },
      { period: nextPeriod() }
    );
    expect((await keptNow.at(CO).read((r) => r.getRun(drawn.id)))!.keyEpoch).toBe(2);
    /* A person invited after the change. Last in this file: a device holding only the founding key now reads no run. */
    const invited = await inviteHere(
      { ...ACME, viewingKey: AFTER_THE_CHANGE } as InvitingCompany,
      ADA,
      'employee',
      pay(77),
      ORIGIN,
      writesOver(fromAda)
    );
    /* RED WHEN: a person's record made after the change is sealed at the epoch of a key the signer who left still holds. */
    expect((await (await recordsUnder()).get('person', invited.person!))!.keyEpoch).toBe(2);
    /* RED WHEN: a staying device opens a person sealed after the change under the founding key. */
    const read = await readPeopleHere({ ...peopleOn(BO), company: { ...ACME, viewingKey: AFTER_THE_CHANGE } });
    expect(read.people.some((p) => p.person.id === invited.person)).toBe(true);
  });
});
