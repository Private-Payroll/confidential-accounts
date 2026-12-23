/** Any seat with the hold right pauses every run of the company that has not begun paying, once between removals, for
 * at most 72 hours; a run already paying finishes, and the signers together lift or extend the pause. */
import { toHex } from 'vaults-core/core/crypto.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import type { AccountPrivateState } from '../src/witnesses.js';
import { AccountSimulator, change, privateStateFor, removalPayloadFor, seatedAs } from './simulator.js';

type Device = AccountPrivateState;

const fill = (n: number) => new Uint8Array(32).fill(n);
const PAYROLL = fill(0xa1);
const TREASURY = fill(0xb2);
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 7 * 3_600);
const HOUR = 3_600n;
const LIMIT = pureCircuits.brakeLimit();
const PAUSED = /the brake is on, so a run that has not begun paying waits/;

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

const live = async (devices: Device[] = [A, B, C], threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount(devices, threshold);
  sim.at(NOW);
  await sim.adoptVault(PAYROLL, [A, B]);
  await sim.adoptVault(TREASURY, [A, B], 392);
  return sim;
};

/** Who raises and approves a run here, and its window. */
const RUN = { raiser: A, approver: B, opensAt: OPENS, closesAt: CLOSES };

/** A change to the brake as it stands, raised by A and approved by B; returns its carry. */
const approvedBrakeChange = async (sim: AccountSimulator, until: bigint, seed: number) => {
  const now = sim.ledger.brake;
  const payload = pureCircuits.setBrakePayload(until, now.until, now.by);
  const c = change(0n, seed);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(sim.applying(B, c)).approve(id);
  return () => sim.as(sim.applying(A, c)).setBrake(until, id);
};

describe('a pull of the brake', () => {
  it('pauses every run that has not begun paying, on every vault, and shows which seat pulled it', async () => {
    const sim = await live();
    const payroll = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 10 });
    const treasury = await sim.approvedRun({ ...RUN, vault: TREASURY, seed: 20 });
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN the pull records any end but the one asked, or any seat but the puller's leaf. */
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + HOUR);
    expect(toHex(sim.ledger.brake.by)).toBe(toHex(sim.leafOf(A)));
    /* RED WHEN a payment stops reading the brake, or reads it only for the vault the puller named. */
    await expect(payroll.pay(0)).rejects.toThrow(PAUSED);
    await expect(treasury.pay(0)).rejects.toThrow(PAUSED);
  });

  it('ENDS BY THE CHAIN CLOCK ALONE: at its end the runs pay again', async () => {
    const sim = await live();
    const run = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 11 });
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    sim.at(NOW + Number(HOUR));
    /* RED WHEN the brake is read as on at or after its end. */
    await expect(run.pay(0)).resolves.toEqual([]);
  });

  it('A RUN ALREADY PAYING FINISHES: its next payment goes through the brake', async () => {
    const sim = await live();
    const run = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 12 });
    await run.pay(0);
    /* RED WHEN a first payment does not mark its run as paying. */
    expect(sim.ledger.paying.member(run.id)).toBe(true);
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN a run that began paying is paused: a half-paid run would strand its payees. */
    await expect(run.pay(1)).resolves.toEqual([]);
    /* RED WHEN the closer leaves a closed run in `paying`. */
    expect(sim.ledger.proposals.member(run.id)).toBe(false);
    expect(sim.ledger.paying.member(run.id)).toBe(false);
  });

  it('A CHANGE PASSES THE BRAKE but never makes its run paying, so the payment after it still waits', async () => {
    const sim = await live();
    const run = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 13, amounts: [0n, 100n] });
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN a change (a split or a secret run) is paused by the brake. */
    await expect(run.changeAt(0)).resolves.toBe(0n);
    /* RED WHEN a change marks its run as paying: a split would let the run's payments pass the brake. */
    expect(sim.ledger.paying.member(run.id)).toBe(false);
    await expect(run.pay(1)).rejects.toThrow(PAUSED);
  });

  it("is refused while the brake is on, so no seat can shorten or lengthen another seat's pause", async () => {
    const sim = await live();
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN a second seat may pull over a pause: it could end it a second from now. */
    await expect(sim.as(B).pullBrake(PAYROLL, BigInt(NOW) + 1n)).rejects.toThrow(/the brake is already on/);
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + HOUR);
  });

  it('lasts at most 72 hours, and ends after now', async () => {
    const sim = await live();
    /* RED WHEN a pull may last past the limit. */
    await expect(sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + LIMIT + 1n)).rejects.toThrow(/at most 72 hours/);
    /* RED WHEN a pull may end at or before now, and so spend the seat's one pull on nothing. */
    await expect(sim.as(A).pullBrake(PAYROLL, BigInt(NOW))).rejects.toThrow(/at most 72 hours/);
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + LIMIT);
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + LIMIT);
  });

  it('ONCE BETWEEN REMOVALS for each seat: a second pull waits for a removal', async () => {
    const sim = await live();
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    sim.at(NOW + Number(HOUR));
    /* RED WHEN one seat may pull again with no removal between: it could keep the company paused for good. */
    await expect(sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + 2n * HOUR)).rejects.toThrow(/already pulled the brake/);
    const r = change(0n, 14);
    const removal = removalPayloadFor(sim.leafOf(C));
    await sim.as(sim.applying(A, r)).propose(removal);
    const rid = sim.proposalId(removal, r.salt);
    await sim.as(B).approve(rid);
    await sim.as(sim.applying(A, r)).removeSignerAndSetThreshold(sim.leafOf(C), 0n, rid);
    /* RED WHEN the pull's nullifier stops counting removals: a seat could never pull again. */
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + 2n * HOUR);
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + 2n * HOUR);
  });

  it('needs the hold right on the vault the seat names, and then pauses every vault', async () => {
    const initiator = seatedAs(31, 'initiator', [PAYROLL]);
    const approver = seatedAs(32, 'approver', [PAYROLL]);
    const sim = await live([A, B, initiator, approver]);
    const treasury = await sim.approvedRun({ ...RUN, vault: TREASURY, seed: 15 });
    /* RED WHEN a seat without the hold right may pull. */
    await expect(sim.as(initiator).pullBrake(PAYROLL, BigInt(NOW) + HOUR)).rejects.toThrow(
      /does not let you hold runs on that vault/
    );
    /* RED WHEN a seat may pull on a vault its rights do not cover. */
    await expect(sim.as(approver).pullBrake(TREASURY, BigInt(NOW) + HOUR)).rejects.toThrow(
      /does not let you hold runs on that vault/
    );
    await sim.as(approver).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    await expect(treasury.pay(0)).rejects.toThrow(PAUSED);
  });
});

describe('lifting and extending the brake', () => {
  it('the seat that pulled it may lift it alone; no other seat may', async () => {
    const sim = await live();
    const run = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 16 });
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN any seat may lift another's pause. */
    await expect(sim.as(B).liftBrake()).rejects.toThrow(/only the signer who pulled the brake can lift it alone/);
    await sim.as(A).liftBrake();
    /* RED WHEN a lift leaves the pause in force. */
    await expect(run.pay(0)).resolves.toEqual([]);
  });

  it('the signers together extend it, at most 72 hours past the carry, or lift it', async () => {
    const sim = await live();
    const run = await sim.approvedRun({ ...RUN, vault: PAYROLL, seed: 17 });
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    const tooLong = await approvedBrakeChange(sim, BigInt(NOW) + LIMIT + 1n, 18);
    /* RED WHEN an extension may outlast the limit. */
    await expect(tooLong()).rejects.toThrow(/lasts at most 72 hours from when it is carried/);
    const extend = await approvedBrakeChange(sim, BigInt(NOW) + LIMIT, 19);
    await extend();
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + LIMIT);
    /* RED WHEN the seat that pulled it can end the signers' extension alone. */
    expect(sim.ledger.brake.by).toEqual(new Uint8Array(32));
    await expect(sim.as(A).liftBrake()).rejects.toThrow(/only the signer who pulled the brake can lift it alone/);
    const lift = await approvedBrakeChange(sim, 0n, 20);
    await lift();
    /* RED WHEN a lift by the signers leaves the pause in force. */
    await expect(run.pay(0)).resolves.toEqual([]);
  });

  it('a change approved for one pause cannot touch a later one', async () => {
    const sim = await live();
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    const extend = await approvedBrakeChange(sim, BigInt(NOW) + 2n * HOUR, 21);
    await sim.as(A).liftBrake();
    await sim.as(B).pullBrake(PAYROLL, BigInt(NOW) + HOUR);
    /* RED WHEN the proposal stops naming the brake as it stood: a lift approved for one seat's pull would end another's. */
    await expect(extend()).rejects.toThrow(/not for this change to the brake as it stands/);
    expect(sim.ledger.brake.until).toBe(BigInt(NOW) + HOUR);
  });
});
