/** Approval thresholds per vault, and the reserved signer scope that a seat's rights are read from. */
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it } from 'vitest';

import { contractSourceText } from '../../scripts/contract-sources.mjs';
import { fromHex, toHex } from '../../src/core/crypto.js';
import { pureCircuits } from '../managed/contract/index.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, sumArgsOf } from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

type Device = ReturnType<typeof privateStateFor>;

const payload = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** Two vault addresses. Any 32 bytes will do — the contract never dereferences them. */
const PAYROLL = new Uint8Array(32).fill(0xa1);
const TREASURY = new Uint8Array(32).fill(0xb2);
const NO_VAULT = pureCircuits.noVault();

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: Device, c: Change) => sim.applying(d, c);

/* The window every run here is approved for: the clock is pinned and stays out of the way. */
const RUN_NOW = 1_800_000_000;
const RUN_OPENS = BigInt(RUN_NOW - 3_600);
const RUN_CLOSES = BigInt(RUN_NOW + 3_600);

/** A live two-signer account. */
const liveAccount = async (threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount([A, B], threshold);
  sim.at(RUN_NOW);
  return sim;
};

/** Raises a one-payee run for `vault` and takes it to the threshold: these tests are about how many approvals a vault
 * demands, so one payee is enough. */

const approvedFor = async (sim: AccountSimulator, vault: Uint8Array, p: Uint8Array, c: Change) => {
  await sim.adoptVault(vault, [A, B]);
  const payee = { details: toHex(p), nonce: toHex(payload(0x5a)) };
  const tree = payoutTreeOf([payee]);
  const runPayload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, RUN_OPENS, RUN_CLOSES, 0n);
  await sim.as(carrying(sim, A, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: RUN_OPENS,
    until: RUN_CLOSES,
    vault
  });
  const id = sim.proposalId(runPayload, c.salt, vault);
  await sim.as(carrying(sim, B, c)).approve(id);
  return {
    id,
    claim: {
      proposal: id,
      vault,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: RUN_OPENS,
      until: RUN_CLOSES,
      salt: c.salt,
      details: fromHex(payee.details),
      nonce: fromHex(payee.nonce),
      ...sumArgsOf(tree, 0)
    }
  };
};

describe('a threshold per vault', () => {
  let sim: AccountSimulator;
  /* Three seats at two of three: a vault threshold may not exceed the signers seated, so a vault
   * at three needs a third seat to be set at all. */
  beforeEach(async () => {
    sim = await AccountSimulator.liveAccount([A, B, C], 2n);
    sim.at(RUN_NOW);
    /* Adopted first: a threshold above the bar is refused on bytes the company does not hold. */
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 392);
  });

  it('a vault with no rule of its own inherits the account threshold', async () => {
    const c = govChange(21);
    const run = await approvedFor(sim, PAYROLL, payload(7), c);
    // Two approvals against an account threshold of two: payable.
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(run.claim);
    // Open until its window shuts; the payment is what proves it went through.
    expect(
      sim.ledger.movements.member(
        pureCircuits.paidMovementOf(pureCircuits.payoutLeaf(run.claim.details, run.claim.nonce))
      )
    ).toBe(true);
  });

  it('a vault given a higher threshold demands it, and the account is unaffected', async () => {
    // Raise the treasury to 3 through governance.
    const g = govChange(22);
    const raisePayload = pureCircuits.setVaultThresholdPayload(TREASURY, 3n);
    await sim.as(carrying(sim, A, g)).propose(raisePayload, NO_VAULT);
    const gid = sim.proposalId(raisePayload, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);
    await sim.as(carrying(sim, A, g)).setVaultThreshold(TREASURY, 3n, gid);

    // Two approvals is no longer enough for the treasury…
    const c = govChange(23);
    const run = await approvedFor(sim, TREASURY, payload(8), c);
    await expect(sim.as(carrying(sim, A, c)).recordPaymentFromVault(run.claim)).rejects.toThrow(
      /not enough approvals/i
    );

    // …while payroll, which has no rule of its own, still needs only two.
    const c2 = govChange(24);
    const run2 = await approvedFor(sim, PAYROLL, payload(9), c2);
    await sim.as(carrying(sim, A, c2)).recordPaymentFromVault(run2.claim);
    expect(
      sim.ledger.movements.member(
        pureCircuits.paidMovementOf(pureCircuits.payoutLeaf(run2.claim.details, run2.claim.nonce))
      )
    ).toBe(true);
  });

  it('refuses a vault threshold of zero, which would authorise anything', async () => {
    const g = govChange(25);
    const p = pureCircuits.setVaultThresholdPayload(PAYROLL, 0n);
    await sim.as(carrying(sim, A, g)).propose(p, NO_VAULT);
    const gid = sim.proposalId(p, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);

    await expect(sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 0n, gid)).rejects.toThrow(
      /zero would authorise anything/i
    );
  });

  it('refuses a vault threshold above the signers seated, which no approval could ever meet', async () => {
    const g = govChange(26);
    const p = pureCircuits.setVaultThresholdPayload(PAYROLL, 4n);
    await sim.as(carrying(sim, A, g)).propose(p, NO_VAULT);
    const gid = sim.proposalId(p, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);

    /* RED WHEN the circuit takes a vault threshold above the three seats, stranding the vault. */
    await expect(sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 4n, gid)).rejects.toThrow(
      /a vault cannot need more approvals than the company has signers/
    );
    expect(sim.ledger.thresholds.member(PAYROLL)).toBe(false);
  });

  it('refuses a vault threshold change bound to a DIFFERENT proposal', async () => {
    /* An approved proposal is authority for one change, not for its circuit: the payload commits to the vault and the
     * number, so either drifting is refused. */
    const g = govChange(28);
    const p = pureCircuits.setVaultThresholdPayload(PAYROLL, 3n);
    await sim.as(carrying(sim, A, g)).propose(p, NO_VAULT);
    const gid = sim.proposalId(p, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);

    // Same number, different vault.
    await expect(sim.as(carrying(sim, A, g)).setVaultThreshold(TREASURY, 3n, gid)).rejects.toThrow(
      /does not authorise this vault threshold/i
    );
    // Same vault, different number.
    await expect(sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 9n, gid)).rejects.toThrow(
      /does not authorise this vault threshold/i
    );

    // And the proposal it really authorises still goes through.
    await sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 3n, gid);
    expect(sim.isOpen(gid)).toBe(false);
  });

  it('refuses a vault threshold change before the account threshold is met', async () => {
    /* A vault rule is governance: one signer lowering a vault's threshold to one would give themselves the account. */
    const g = govChange(30);
    const p = pureCircuits.setVaultThresholdPayload(PAYROLL, 1n);
    await sim.as(carrying(sim, A, g)).propose(p, NO_VAULT);
    const gid = sim.proposalId(p, g.salt, NO_VAULT);
    /* A's raise counted A: one approval of two. */

    await expect(sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 1n, gid)).rejects.toThrow(
      /not enough approvals/i
    );
    expect(sim.isOpen(gid)).toBe(true);
  });

  it('refuses a vault threshold change from someone who is not a signer', async () => {
    /* A vault rule is governance and keeps `requireSigner`: `mallory` is nobody and carries the right salt, so the salt is
     * not what refuses her. */
    const g = govChange(29);
    const p = pureCircuits.setVaultThresholdPayload(PAYROLL, 3n);
    await sim.as(carrying(sim, A, g)).propose(p, NO_VAULT);
    const gid = sim.proposalId(p, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);

    const mallory = privateStateFor(99);
    /* RED WHEN somebody not seated can change it: her device offers a path for her own leaf beside a signer's
     * siblings, so the witness answers and the circuit refuses. */
    const offering = sim.dishonest(sim.applying(mallory, g), { ...sim.pathFor(A), leaf: sim.leafOf(mallory) });
    await expect(sim.as(offering).setVaultThreshold(PAYROLL, 3n, gid)).rejects.toThrow(
      /(?<!you are )not a signer on this account/
    );
    expect(sim.isOpen(gid)).toBe(true);
  });

  it('governance still answers to the ACCOUNT threshold, not to any vault rule', async () => {
    /* Governance proposals name `noVault()`, which no vault address can equal, so they never pick up a vault's rule. */
    const g = govChange(26);
    const raise = pureCircuits.setVaultThresholdPayload(PAYROLL, 3n);
    await sim.as(carrying(sim, A, g)).propose(raise, NO_VAULT);
    const gid = sim.proposalId(raise, g.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g)).approve(gid);
    await sim.as(carrying(sim, A, g)).setVaultThreshold(PAYROLL, 3n, gid);

    // A later governance action still needs two, not three. A change of who is seated is the
    // exception: PAYROLL's three raised the bar it needs (vault-threshold-recovery.test.ts).
    const g2 = govChange(27);
    const p2 = pureCircuits.setVaultThresholdPayload(TREASURY, 2n);
    await sim.as(carrying(sim, A, g2)).propose(p2, NO_VAULT);
    const gid2 = sim.proposalId(p2, g2.salt, NO_VAULT);
    await sim.as(carrying(sim, B, g2)).approve(gid2);
    await sim.as(carrying(sim, A, g2)).setVaultThreshold(TREASURY, 2n, gid2);
    expect(sim.isOpen(gid2)).toBe(false);
  });
});

describe('the reserved signer scope', () => {
  it('a signer seated without rights is seated with the all-vaults sentinel', async () => {
    /* The sentinel means every right on every vault; a seat with rights carries its rights record's hash instead
     * (`rights-live-in-each-signers-leaf.test.ts`). */
    const sim = await liveAccount();
    expect(hex(A.scope)).toBe(hex(pureCircuits.allVaults()));
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(A))).toBeDefined();
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(B))).toBeDefined();
  });

  /** The scope is read into the leaf where a seat is opened or taken, and compared only inside `grants`, for runs:
   * never for governance, so rights can never block the re-seat that repairs them. Read off the source. */
  it('the scope is read where a seat is opened and where an invitee takes one, into the leaf, and compared only where a run asks for a right', () => {
    const source = contractSourceText(
      fileURLToPath(new URL('../..', import.meta.url)),
      'contracts/src/ConfidentialAccount.compact'
    );
    /* Comments stripped first, so prose explaining the rule is not read as code. */
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ')
      .replace(/\s+/gu, ' ')
      .replace(/\( /gu, '(');

    /* RED WHEN another reader of the witness appears: the declaration, the seat's one read, and the
       invitee's, which binds the scope it reads into both the invitation it takes and the leaf it seats. */
    expect(code.match(/signerScope/g) ?? []).toHaveLength(3);
    expect(code).toContain(
      'governanceIdOf(signerInvitePayload(address, scope, newThreshold), proposalSalt()) == proposal'
    );
    expect(code).toContain(
      'const newSignerLeaf = signerLeaf(signerPublicKey(localSecretKey()), signerBlinding(), scope);'
    );
    expect(code).toMatch(/witness signerScope\(\)\s*:\s*Bytes<32>;/);
    expect(code).toContain('const scope = signerScope();');
    /* RED WHEN the seat proves membership of a leaf built from anything but the scope it read. */
    expect(code).toContain('const leaf = signerLeaf(pk, blinding, scope);');
    expect(code).toContain('const pk = signerPublicKey(sk);');
    expect(code).toContain('const blinding = signerBlinding();');

    /* RED WHEN a seat with every right stops being granted everything without a record. */
    expect(code).toMatch(/return scope == allVaults\(\) \|\|/);

    /* The four places a right is asked for: raising a run (with the approve right, from one opening), approving a run,
       holding a run, and pulling the brake with the hold right on a vault the seat names. */
    const asks = code.match(/grants\(caller\.scope, [012],|raisesAndApproves\(caller\.scope,/g) ?? [];
    /* RED WHEN another circuit starts asking for a right, which must be said here. */
    expect(asks).toEqual([
      'raisesAndApproves(caller.scope,',
      'grants(caller.scope, 1,',
      'grants(caller.scope, 2,',
      'grants(caller.scope, 2,'
    ]);
    /* RED WHEN the approve right is asked outside the branch a run's window opens. */
    expect(code).toMatch(
      /if \(isRunRecord\(record\)\) \{\s*const opened = runOpening\(id\);\s*assert\(grants\(caller\.scope, 1,/
    );
    /* RED WHEN the raiser's rights are read for a governance proposal, or the raise right is asserted outside `propose`'s run branch. */
    expect(code).toContain('const raiser = run ? raisesAndApproves(caller.scope, forVault) : [true, true];');
    expect(code).toMatch(/if \(run\) \{[^}]*assert\(raiser\[0\],/);
  });

  it('a signer whose scope differs has a DIFFERENT leaf, and is not on the account', async () => {
    /* The scope is inside the identity: same key and blinding, another scope, another leaf. */
    const sim = await liveAccount();
    const odd = { ...A, scope: new Uint8Array(32).fill(0x77) };
    expect(hex(sim.leafOf(odd))).not.toBe(hex(sim.leafOf(A)));
    expect(sim.ledger.signers.findPathForLeaf(sim.leafOf(odd))).toBeUndefined();
  });
});
