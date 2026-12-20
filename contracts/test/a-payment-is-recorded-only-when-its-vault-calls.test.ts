/** A payment is recorded only when a vault really paid it: the account takes the vault's steps only from the vault
 * itself, as the ledger names the contract that made the call. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { contractSources, contractSourceText } from '../../scripts/contract-sources.mjs';
import { fromHex, toHex } from '../../src/core/crypto.js';
import type { buildPayoutTree, PayoutLeafInput } from '../../src/midnight/payout-tree.js';
import { Contract, pureCircuits } from '../managed/contract/index.js';
import { witnesses } from '../src/witnesses.js';
import {
  AccountSimulator,
  type Change,
  change,
  payoutTreeOf,
  privateStateFor,
  retirePayloadOf,
  sumArgsOf
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

const bytes = (n: number) => new Uint8Array(32).fill(n);

const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);

const PAYROLL = bytes(0xa1);
const TREASURY = bytes(0xb2);
const STRANGER = bytes(0xc3);

/* The account's main file; its text is read with every file it brings in (scripts/contract-sources.mjs). */
const CONTRACT_SOURCE = 'contracts/src/ConfidentialAccount.compact';

/** Raises and approves a run of `payments` naming `vault`, with `approvers` voting; the first raises it, which counts as its approval. */
const approvedRun = async (
  sim: AccountSimulator,
  vault: Uint8Array,
  payments: PayoutLeafInput[],
  c: Change,
  approvers: ReturnType<typeof privateStateFor>[] = [A, B]
) => {
  const tree = payoutTreeOf(payments);
  const by = approvers[0]!;
  await sim.as(sim.applying(by, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: OPENS,
    until: CLOSES,
    vault
  });
  const id = sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n), c.salt, vault);
  for (const a of approvers.filter((d) => d !== by)) await sim.as(sim.applying(a, c)).approve(id);
  return { tree, id };
};

const claim = (
  run: { tree: ReturnType<typeof buildPayoutTree>; id: Uint8Array },
  payments: PayoutLeafInput[],
  vault: Uint8Array,
  c: Change,
  i: number,
  payingVault?: Uint8Array,
  caller?: Uint8Array | null
) => ({
  proposal: run.id,
  vault,
  payingVault,
  caller,
  root: fromHex(run.tree.root),
  payees: run.tree.payees,
  from: OPENS,
  until: CLOSES,
  salt: c.salt,
  details: fromHex(payments[i]!.details),
  nonce: fromHex(payments[i]!.nonce),
  ...sumArgsOf(run.tree, i)
});

const oneRun = (seed: number): PayoutLeafInput[] => [{ details: toHex(bytes(seed)), nonce: toHex(bytes(seed + 100)) }];

const live = async (devices = [A, B], threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount(devices, threshold);
  sim.at(NOW);
  return sim;
};

/** A governance proposal over `payload`, raised by A and approved by B; returns its id and salt. */
const approvedChange = async (sim: AccountSimulator, payload: Uint8Array, seed: number) => {
  const c = change(0n, seed);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  await sim.as(sim.applying(B, c)).approve(id);
  return { id, salt: c.salt };
};

const ONLY_THAT_VAULT = /only that vault can make this call to the account/;

describe("the vault's steps, called by anybody but the vault, are refused", () => {
  it("A PERSON'S OWN CALL records no payment, approves no change and retires no vault", async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const payments = oneRun(1);
    const c = change(0n, 11);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    /* RED WHEN the payment step stops asking the ledger who called it: a signer could mark a person paid alone. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0, undefined, null))
    ).rejects.toThrow(ONLY_THAT_VAULT);
    /* RED WHEN the change step stops asking: one change could be approved with no vault changing anything. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange(claim(run, payments, PAYROLL, c, 0, undefined, null))
    ).rejects.toThrow(ONLY_THAT_VAULT);
    const retire = await approvedChange(sim, retirePayloadOf(PAYROLL), 12);
    /* RED WHEN `vaultGovernance` stops asking the ledger who called it: a person could retire a vault from the account alone. */
    await expect(sim.retireVault(retire.id, PAYROLL, retire.salt, null)).rejects.toThrow(ONLY_THAT_VAULT);
    expect(sim.ledger.movements.size()).toBe(0n);
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('ANOTHER CONTRACT, even an adopted vault, cannot make a call that names the paying vault', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const payments = oneRun(2);
    const c = change(0n, 21);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    /* RED WHEN the step reads only that some contract called, not that it is the vault named. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0, PAYROLL, TREASURY))
    ).rejects.toThrow(ONLY_THAT_VAULT);
    const retire = await approvedChange(sim, retirePayloadOf(PAYROLL), 22);
    await expect(sim.retireVault(retire.id, PAYROLL, retire.salt, TREASURY)).rejects.toThrow(ONLY_THAT_VAULT);
    expect(sim.ledger.movements.size()).toBe(0n);
  });
});

/* ------------------------------------------------------------------ */

describe('the roads a payment could be recorded on without a vault paying, each refused', () => {
  it('A CALL THROUGH noVault(): a governance proposal carrying a run payload pays nobody, even with noVault() adopted', async () => {
    /* A governance proposal's payload can be any 32 bytes, so one can be a run's and recompute as a run naming
       `noVault()`; with `noVault()` adopted too, this step's own refusal is the only one left. */
    const sim = await live();
    const noVault = pureCircuits.noVault();
    await sim.adoptVault(noVault, [A, B]);
    const payments = oneRun(2);
    const tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n);
    const c = change(0n, 21);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    await sim.as(sim.applying(B, c)).approve(id);

    /* RED WHEN the step stops refusing `noVault()` as the run's vault. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim({ tree, id }, payments, noVault, c, 0))
    ).rejects.toThrow(/a governance proposal pays or changes nothing/);
  });

  it('A CONTRACT THE ACCOUNT NEVER ADOPTED: a run naming it is approved, and the payment is still refused', async () => {
    /* Anybody can deploy a contract that calls the account, so the caller proves only that the named contract took
       part; a run approved naming such a contract must pay nobody. */
    const sim = await live();
    const payments = oneRun(3);
    const c = change(0n, 31);
    const run = await approvedRun(sim, STRANGER, payments, c);

    /* RED WHEN the step stops checking that the paying contract was ever adopted. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, STRANGER, c, 0))
    ).rejects.toThrow(/not a vault this company holds/);
    expect(sim.ledger.movements.size()).toBe(0n);
  });

  it('THE SEATED ROAD: one signer alone, at a threshold of one, raises and approves a run and still records nobody paid without a vault', async () => {
    const sim = await live([A], 1n);
    const payments = oneRun(4);
    const c = change(0n, 41);
    const run = await approvedRun(sim, STRANGER, payments, c, [A]);
    /* RED WHEN the step stops checking adoption: one signer would mark a person paid alone. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, STRANGER, c, 0))
    ).rejects.toThrow(/not a vault this company holds/);
    /* And the person's month is untouched, so a real payment can still be made. */
    expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(payments[0]!.nonce)))).toBe(false);
  });

  it('THE OLD STEP IS GONE: the account compiles no `recordPayment`, only the step its vault calls', () => {
    const circuits = Object.keys(new Contract(witnesses).impureCircuits);
    /* RED WHEN a `recordPayment` circuit is added back beside the new one. */
    expect(circuits).not.toContain('recordPayment');
    expect(circuits).toContain('recordPaymentFromVault');
    expect(contractSourceText(join(import.meta.dirname, '..', '..'), CONTRACT_SOURCE)).not.toMatch(
      /circuit recordPayment\s*\(/
    );
  });
});

/* ------------------------------------------------------------------ */

describe('adopting and retiring a vault', () => {
  it('each is carried out only for the vault, and with the salt, its approved proposal names', async () => {
    const sim = await live();
    const c = change(0n, 71);
    const adopt = pureCircuits.adoptVaultPayload(PAYROLL);
    await sim.as(sim.applying(A, c)).propose(adopt);
    const id = sim.proposalId(adopt, c.salt);
    await sim.as(B).approve(id);
    /* RED WHEN `adopt` stops rebuilding its proposal from the vault it adopts. */
    await expect(sim.as(sim.applying(A, c)).adopt(TREASURY, id)).rejects.toThrow(
      /that proposal does not authorise adopting this vault/
    );
    expect(sim.adopted(TREASURY)).toBe(false);

    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const rc = change(0n, 72);
    const retire = retirePayloadOf(PAYROLL);
    await sim.as(sim.applying(A, rc)).propose(retire);
    const rid = sim.proposalId(retire, rc.salt);
    await sim.as(B).approve(rid);
    /* RED WHEN `vaultGovernance` stops rebuilding its proposal from the vault it retires and the salt it is given. */
    await expect(sim.retireVault(rid, TREASURY, rc.salt)).rejects.toThrow(
      /that proposal does not authorise this change to this vault/
    );
    await expect(sim.retireVault(rid, PAYROLL, change(0n, 73).salt)).rejects.toThrow(
      /that proposal does not authorise this change to this vault/
    );
    expect(sim.adopted(TREASURY)).toBe(true);
    expect(sim.adopted(PAYROLL)).toBe(true);
  });

  it('an adoption is carried only by a signer, and only once for a vault', async () => {
    const sim = await live();
    const { id } = await approvedChange(sim, pureCircuits.adoptVaultPayload(PAYROLL), 74);
    const offering = sim.dishonest(sim.applying(C, change(0n, 74)), { ...sim.pathFor(A), leaf: sim.leafOf(C) });
    /* RED WHEN `adopt` stops asking that whoever carries it holds a seat. */
    await expect(sim.as(offering).adopt(PAYROLL, id)).rejects.toThrow(/(?<!you are )not a signer on this account/);
    expect(sim.adopted(PAYROLL)).toBe(false);

    await sim.adoptVault(PAYROLL, [A, B]);
    const again = await approvedChange(sim, pureCircuits.adoptVaultPayload(PAYROLL), 75);
    /* RED WHEN a second adoption of the same vault is taken, spending its round for nothing. */
    await expect(sim.as(sim.applying(A, change(0n, 75))).adopt(PAYROLL, again.id)).rejects.toThrow(
      /already adopted that vault/
    );
  });

  it('a retirement is carried only at the threshold, and only for a vault the account adopted', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const short = change(0n, 76);
    await sim.as(sim.applying(A, short)).propose(retirePayloadOf(PAYROLL));
    /* RED WHEN a retirement is carried on its raiser's approval alone, below the threshold of two. */
    await expect(
      sim.retireVault(sim.proposalId(retirePayloadOf(PAYROLL), short.salt), PAYROLL, short.salt)
    ).rejects.toThrow(/not enough approvals yet/);
    expect(sim.adopted(PAYROLL)).toBe(true);

    const never = await approvedChange(sim, retirePayloadOf(TREASURY), 77);
    /* RED WHEN a vault the account never adopted can be retired, writing a retirement for it. */
    await expect(sim.retireVault(never.id, TREASURY, never.salt)).rejects.toThrow(/has not adopted that vault/);
  });
});

describe('which vault may pay', () => {
  it('A RETIRED VAULT STILL PAYS: "ever adopted", never "adopted now"', async () => {
    /* A funded vault can be dropped from `vaults` by a governed retire; if only a vault adopted now could record a
       payment, its money would be frozen until it was adopted again. */
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const payments = oneRun(5);
    const c = change(0n, 51);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    const rc = change(0n, 52);
    const retire = retirePayloadOf(PAYROLL);
    await sim.as(sim.applying(A, rc)).propose(retire);
    const rid = sim.proposalId(retire, rc.salt);
    await sim.as(B).approve(rid);
    await sim.retireVault(rid, PAYROLL, rc.salt);
    expect(sim.adopted(PAYROLL)).toBe(false);

    /* RED WHEN the step accepts only a vault adopted now (`retiredAt` no longer read). */
    await sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0));
    expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(payments[0]!.nonce)))).toBe(true);
  });

  it('A RUN IS PAID BY THE VAULT IT NAMES: another adopted vault cannot pay it', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const payments = oneRun(6);
    const c = change(0n, 61);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    /* RED WHEN the step stops requiring the paying vault to be the run's vault. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0, TREASURY))
    ).rejects.toThrow(/that run is for another vault/);
  });

  it('takes, mints, claims and sends nothing', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const payments = oneRun(8);
    const c = change(0n, 81);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    await sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0));
    const fx = sim.lastEffects;
    /* RED WHEN the step takes, mints, sends or claims anything. */
    expect([...fx.unshieldedInputs]).toEqual([]);
    expect([...fx.unshieldedMints]).toEqual([]);
    expect([...fx.shieldedMints]).toEqual([]);
    expect([...fx.unshieldedOutputs]).toEqual([]);
    expect([...fx.claimedUnshieldedSpends]).toEqual([]);
    expect([...fx.claimedShieldedReceives]).toEqual([]);
    expect([...fx.claimedShieldedSpends]).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */

describe('a company-wide run: any vault ever adopted may pay its own leaf, never a stricter one', () => {
  /** A company-wide run whose one leaf is bound to `boundTo`. */
  const companyRun = async (sim: AccountSimulator, boundTo: Uint8Array, seed: number) => {
    const inner = bytes(seed);
    const payments: PayoutLeafInput[] = [
      {
        details: toHex(pureCircuits.companyWideDetailsOf(inner, boundTo)),
        nonce: toHex(bytes(seed + 100))
      }
    ];
    const c = change(0n, seed);
    const run = await approvedRun(sim, pureCircuits.companyWide(), payments, c);
    /* What the vault hands over is the inner details; the account binds them itself. */
    const args = {
      ...claim(run, payments, pureCircuits.companyWide(), c, 0, boundTo),
      details: inner
    };
    return { args, c, payments };
  };

  const setBar = async (sim: AccountSimulator, vault: Uint8Array, to: bigint, seed: number) => {
    const tc = change(0n, seed);
    const bar = pureCircuits.setVaultThresholdPayload(vault, to);
    await sim.as(sim.applying(A, tc)).propose(bar);
    const bid = sim.proposalId(bar, tc.salt);
    await sim.as(B).approve(bid);
    await sim.as(sim.applying(A, tc)).setVaultThreshold(vault, to, bid);
  };

  it("pays a vault with no bar of its own, on the company's approvals, called by that vault", async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const { args, c, payments } = await companyRun(sim, PAYROLL, 9);
    await sim.as(sim.applying(A, c)).recordPaymentFromVault(args);
    expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(payments[0]!.nonce)))).toBe(true);
  });

  it('A RETIRED VAULT STILL PAYS ITS OWN COMPANY-WIDE LEAF', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const { args, c, payments } = await companyRun(sim, PAYROLL, 13);
    const rc = change(0n, 14);
    const retire = retirePayloadOf(PAYROLL);
    await sim.as(sim.applying(A, rc)).propose(retire);
    const rid = sim.proposalId(retire, rc.salt);
    await sim.as(B).approve(rid);
    await sim.retireVault(rid, PAYROLL, rc.salt);
    expect(sim.adopted(PAYROLL)).toBe(false);
    /* RED WHEN "ever adopted" is read for anything but the paying vault on a company-wide run. */
    await sim.as(sim.applying(A, c)).recordPaymentFromVault(args);
    expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(payments[0]!.nonce)))).toBe(true);
  });

  it("THE STRICTER-VAULT REFUSAL: a vault whose own bar is above the company's is refused", async () => {
    const sim = await live([A, B, C], 2n);
    await sim.adoptVault(TREASURY, [A, B]);
    await setBar(sim, TREASURY, 3n, 94);
    const { args, c } = await companyRun(sim, TREASURY, 10);
    /* RED WHEN the step stops comparing the paying vault's own bar with the company's. */
    await expect(sim.as(sim.applying(A, c)).recordPaymentFromVault(args)).rejects.toThrow(
      /needs more approvals than the company's threshold/
    );
  });

  it("a vault whose own bar EQUALS the company's is not stricter, and is paid", async () => {
    const sim = await live([A, B, C], 2n);
    await sim.adoptVault(TREASURY, [A, B]);
    await setBar(sim, TREASURY, 2n, 95);
    const { args, c } = await companyRun(sim, TREASURY, 11);
    /* RED WHEN "stricter" becomes "at least as strict". */
    await expect(sim.as(sim.applying(A, c)).recordPaymentFromVault(args)).resolves.toBeDefined();
  });

  it('A LEAF NOT BOUND TO A VAULT PAYS NOBODY, so no vault can spend a leaf made for another', async () => {
    /* Without the leaf bound to the vault paying it, any vault ever adopted could spend a company-wide run's leaf, and a
       salt holder, a removed signer among them, could spend every vault's leaf through whichever vault they liked. */
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const payments = oneRun(12);
    const c = change(0n, 12);
    const run = await approvedRun(sim, pureCircuits.companyWide(), payments, c);
    for (const payer of [PAYROLL, TREASURY]) {
      /* RED WHEN the account stops binding a company-wide leaf to the vault paying it. */
      await expect(
        sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, pureCircuits.companyWide(), c, 0, payer))
      ).rejects.toThrow(/that payee is not in the approved run/);
    }
    expect(sim.ledger.movements.size()).toBe(0n);
  });
});

/* ------------------------------------------------------------------ */

describe('what the payment step publishes', () => {
  it("publishes the payee's leaf value and the person-month value, never the details or the nonce they are made from", async () => {
    const { Transcript } = await import('./transcript.js');
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const payments = oneRun(15);
    const c = change(0n, 15);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    const tape = Transcript.watch(sim.contract).clear();
    await sim.as(sim.applying(A, c)).recordPaymentFromVault(claim(run, payments, PAYROLL, c, 0));
    const t = tape.last;
    tape.stop();
    t.assertNotVacuous();
    const leaf = pureCircuits.payoutLeaf(fromHex(payments[0]!.details), fromHex(payments[0]!.nonce));
    /* The positive control: what the step is meant to publish is found. */
    t.assertPublishes({
      'the leaf value': pureCircuits.paidMovementOf(leaf),
      'the person-month value': pureCircuits.paidOnceOf(fromHex(payments[0]!.nonce)),
      'the paying vault': PAYROLL
    });
    /* RED WHEN the step discloses the details or the nonce themselves. */
    t.assertAbsent({
      "the payee's details": fromHex(payments[0]!.details),
      "the payee's nonce": fromHex(payments[0]!.nonce)
    });
  });
});

describe('the account moves no money of its own', () => {
  /* The account records what its vaults pay; it never takes, sends, mints or claims anything itself. */
  const MONEY =
    /\b(receiveUnshielded|sendUnshielded|mintUnshieldedToken|receiveShielded|sendShielded|sendImmediateShielded|mintShieldedToken|mergeCoin|mergeCoinImmediate|createZswapInput|createZswapOutput|kernel\.(?:mint\w*|claim\w*|inc\w*))\b/g;

  it('no circuit touches money, and only the two payment steps reach the shared payment checks', () => {
    const src = contractSourceText(join(import.meta.dirname, '..', '..'), CONTRACT_SOURCE);
    /* The text read is every file of the list: one module declaration for each file past the main one. */
    expect(src.match(/^module \w+ \{/gm)?.length ?? 0).toBe(
      contractSources(join(import.meta.dirname, '..', '..'), CONTRACT_SOURCE).length - 1
    );
    /* Every top-level block that runs: each circuit, and the constructor. */
    const starts = [...src.matchAll(/^(?:export )?(?:circuit (\w+)\s*\(|(constructor)\s*\()/gm)];
    /* RED WHEN any circuit, or the constructor, gains a line that moves money. */
    expect(src.match(MONEY)).toBeNull();
    /* The scan saw every circuit and the constructor, not a truncated file. */
    expect(starts.length).toBeGreaterThan(40);
    /* RED WHEN any circuit but the two payment steps reaches the shared payment checks. */
    const callers = starts
      .filter(
        (m, i) =>
          /\brequirePayable\(/.test(src.slice(m.index!, starts[i + 1]?.index ?? src.length)) &&
          m[1] !== 'requirePayable'
      )
      .map((m) => m[1]);
    expect(callers.sort()).toEqual(['recordBatchFromVault', 'recordPaymentFromVault']);
  });

  it('and the compiled contract agrees: no send, mint or receive', () => {
    const js = readFileSync(join(import.meta.dirname, '..', 'managed', 'contract', 'index.js'), 'utf8');
    /* RED WHEN the compiled contract gains a send, a mint or a receive. */
    expect(
      js.match(
        /this\._(receiveUnshielded|sendUnshielded|mintUnshieldedToken|receiveShielded|sendShielded|mintShieldedToken)_\d+\(/g
      )
    ).toBeNull();
  });
});
