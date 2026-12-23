/**
 * A helper raises and approves a run under the signers' grant, paying only the payees it approved, each paid the way
 * it was approved, charged to the vault's period like any run; one signer ends the grant at once.
 */
import { fromHex } from 'vaults-core/core/crypto.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { type GrantTerms, PayeeKind, pureCircuits } from '../managed/contract/index.js';
import {
  A,
  ANA,
  B,
  BLINDING,
  BO,
  bytes,
  C,
  CLOSES,
  CY,
  D,
  DAY,
  detailsOf,
  grant,
  type GrantRun,
  grantTreeOf,
  H,
  HELPER,
  live,
  nonceOf,
  NOW,
  OPENS,
  payOf,
  PAYROLL,
  placesOf,
  POLICY,
  policyKey,
  raise,
  TERMS,
  UNUSED
} from './a-grant-for-a-helper.js';
import {
  type AccountSimulator,
  change,
  privateStateFor,
  removalPayloadFor,
  sumArgsOf,
  TEST_TOKEN_BYTES
} from './simulator.js';
import { Transcript } from './transcript.js';

const TREASURY = Uint8Array.from({ length: 32 }, (_, i) => (0xb2 + i) & 0xff);
const COMPANY_WIDE = pureCircuits.companyWide();

const totalBlinding = (period = 0n) => pureCircuits.totalBlindingOf(A.payKeys!['0']!, policyKey, period);

/** Charges a grant run to period 0 as a signer's device, which holds the pay key, naming the leg a retry would. */
const charge = (
  sim: AccountSimulator,
  run: GrantRun,
  o: { spent?: bigint; retry?: GrantRun; fresh?: Uint8Array } = {}
) =>
  sim.as({ ...A, policy: POLICY, periodSpent: o.spent ?? 0n, legTaken: 0n, totalBlinding: totalBlinding() }).clearRun({
    proposal: run.id,
    vault: PAYROLL,
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: run.from,
    until: run.until,
    required: 3n,
    salt: run.salt,
    top: run.tree.top,
    total: run.tree.total,
    period: 0n,
    fresh: o.fresh ?? run.fresh,
    retry: o.retry && {
      leg: fromHex(o.retry.tree.root),
      legTop: o.retry.tree.top,
      legTotal: o.retry.tree.total
    }
  });

/** Records place `i` of a grant run as paid by its vault. */
const pay = (sim: AccountSimulator, run: GrantRun, i: number) =>
  sim.recordPaymentFromVault({
    proposal: run.id,
    vault: PAYROLL,
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: run.from,
    until: run.until,
    required: 3n,
    salt: run.salt,
    details: detailsOf(run.paid[i]!),
    nonce: nonceOf(sim, run.paid[i]!, 0n, run.secret),
    ...sumArgsOf(run.tree, i)
  });

const grantKey = (sim: AccountSimulator) => pureCircuits.grantKeyOf(sim.selfBytes(), HELPER);

describe('A GRANT, MADE AT THE BAR SEATING A SIGNER NEEDS', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
  });

  it('is kept as its terms, the approvals it was made with and the removal count', async () => {
    await (
      await grant(sim, 801)
    )();
    const terms = pureCircuits.grantTermsOf(TERMS, BLINDING);
    /* RED WHEN: a grant is kept without the approvals or removal count it was made at, so it outlives a removal. */
    expect(sim.grantEntry(grantKey(sim))).toEqual(pureCircuits.grantRecordOf(terms, 3n, 0n));
  });

  it('is refused below that bar, though the threshold is met', async () => {
    /* RED WHEN: a grant is carried at the account threshold, below the policy bar a change of seats needs. */
    await expect((await grant(sim, 802, TERMS, [B]))()).rejects.toThrow(
      /a grant needs as many approvals as seating a signer/
    );
  });

  it('is refused on the company-wide vault, on a vault with no policy, with a cap of nothing or no notice', async () => {
    /* RED WHEN: a grant can name the company-wide vault, so its runs pay from any vault (one leg of the change-leaf hole). */
    await expect((await grant(sim, 803, { ...TERMS, vault: COMPANY_WIDE }))()).rejects.toThrow(
      /a grant names one vault of the company's/
    );
    await sim.adoptVault(TREASURY, [A, B], 806);
    /* RED WHEN: a grant names a vault no period limit caps. */
    await expect((await grant(sim, 807, { ...TERMS, vault: TREASURY }))()).rejects.toThrow(
      /needs a vault with a spending policy/
    );
    await expect((await grant(sim, 804, { ...TERMS, cap: 0n }))()).rejects.toThrow(/cap of nothing/);
    await expect((await grant(sim, 805, { ...TERMS, notice: 0n }))()).rejects.toThrow(/needs a notice/);
  });

  it('is refused already expired when its carry lands, saying so without publishing the expiry', async () => {
    /* RED WHEN: a grant that can never raise a run is stored, and keeps its helper from being granted again. */
    await expect((await grant(sim, 808, { ...TERMS, expiry: BigInt(NOW + 3_600) }))()).rejects.toThrow(/has expired/);
  });
});

/** Raises the vault's threshold to `bar` through the signers' approved change. */
const raiseVaultBar = async (sim: AccountSimulator, bar: bigint, seed: number) => {
  const c = change(0n, seed);
  const payload = pureCircuits.setVaultThresholdPayload(PAYROLL, bar);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const a of [B, C]) await sim.as(a).approve(id);
  await sim.as(sim.applying(A, c)).setVaultThreshold(PAYROLL, bar, id);
};

describe('A RUN RAISED UNDER A GRANT', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
    await (
      await grant(sim, 810)
    )();
  });

  it("is open with the grant's approvals, its root the device's tree byte for byte, and is charged and paid", async () => {
    const run = await raise(
      sim,
      [
        { payee: ANA, amount: 400n, seed: 21 },
        { payee: BO, amount: 300n, seed: 22 }
      ],
      20
    );
    /* RED WHEN: the circuit's rebuilt root differs from the tree a device builds, so no payment can be proved. */
    expect(sim.isOpen(run.id)).toBe(true);
    expect(sim.approvalsFor(run.id)).toBe(3n);
    expect(sim.proposalRecord(run.id)?.byGrant).toBe(true);
    expect(sim.grantEntry(pureCircuits.grantRunKeyOf(grantKey(sim)))).toEqual(run.id);
    sim.at(Number(OPENS) + 1);
    await charge(sim, run);
    await pay(sim, run, 0);
    await pay(sim, run, 1);
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('is refused when the vault now needs more approvals than the grant was made with', async () => {
    await raiseVaultBar(sim, 4n, 860);
    /* RED WHEN: a grant raises a run its vault's bar, raised since, says needs more approvals than the grant carries. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 61 }], 61)).rejects.toThrow(
      /needs more approvals than the grant was made with/
    );
  });

  it('is refused for approvals the grant was not made with', async () => {
    /* RED WHEN: a helper can claim more approvals than the signers gave, and so pass a higher band at the charge. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 62 }], 62, { approvals: 4n })).rejects.toThrow(
      /not the grant the signers made/
    );
  });

  it("is refused to a device that does not hold the grant's helper key", async () => {
    /* RED WHEN: a device that does not hold the helper's key raises under its grant. */
    await expect(
      raise(sim, [{ payee: ANA, amount: 400n, seed: 63 }], 63, { device: privateStateFor(78) })
    ).rejects.toThrow(/does not hold that grant's helper key/);
  });

  it('is refused with a secret the signers did not make for its grant', async () => {
    /* RED WHEN: a raise derives its nonces from a secret the grant does not name, so its helper is not the one bound. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 68 }], 68, { secret: bytes(68) })).rejects.toThrow(
      /not the secret the signers made for this grant/
    );
  });

  it("is raised by a helper holding none of the company's pay keys", async () => {
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 69 }], 69);
    /* RED WHEN: a grant circuit reads the company's pay key, which a helper never holds. */
    expect(H.payKeys).toEqual({});
    expect(sim.isOpen(run.id)).toBe(true);
  });

  it('is refused on the company-wide vault, which no grant names', async () => {
    /* RED WHEN: a raise is not held to the grant the signers made, so it can name the company-wide vault. */
    await expect(
      raise(sim, [{ payee: ANA, amount: 400n, seed: 64 }], 64, { terms: { ...TERMS, vault: COMPANY_WIDE } })
    ).rejects.toThrow(/not the grant the signers made/);
  });

  it('is refused opening before the start of the period it is raised in', async () => {
    /* RED WHEN: a grant run's window may start before its period, so the charge refuses it after it is raised. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 65 }], 65, { period: 1n })).rejects.toThrow(
      /sits in its period/
    );
  });

  it('gives a vault no change: no place of nothing can be raised, so no change call finds one', async () => {
    const paid = [
      { payee: ANA, amount: 400n, seed: 66 },
      { payee: CY, amount: 0n, seed: 67 }
    ];
    const tree = grantTreeOf(sim, paid);
    const fresh = bytes(66 + 300);
    const places = [payOf(paid[0]!), { ...payOf({ ...paid[1]!, amount: 1n }), amount: 0n }, UNUSED, UNUSED];
    await raise(sim, paid, 66, { places, fresh }).then(
      () => undefined,
      () => undefined
    );
    const salt = pureCircuits.retrySaltOf(NO_LEG(), fresh);
    sim.at(Number(OPENS) + 1);
    /* RED WHEN: a grant run can carry a leaf of nothing, which a vault's change or secret run takes. */
    await expect(
      sim.approveVaultChange({
        proposal: sim.proposalId(
          pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 3n),
          salt,
          PAYROLL
        ),
        vault: PAYROLL,
        root: fromHex(tree.root),
        payees: tree.payees,
        from: OPENS,
        until: CLOSES,
        required: 3n,
        salt,
        details: detailsOf(paid[1]!),
        nonce: nonceOf(sim, paid[1]!),
        asset: TEST_TOKEN_BYTES,
        path: tree.pathFor(1)
      })
    ).rejects.toThrow(/there is no open proposal with that id/);
  });

  it("takes no signer's approval", async () => {
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 23 }], 22);
    /* RED WHEN: a signer's approval adds to a grant run's, which already counts approvals no seat gave. */
    await expect(sim.as(B).approve(run.id)).rejects.toThrow(/takes no approvals/);
  });

  it('pays no place of nothing, no unused place that pays, and no used place after an unused one', async () => {
    const one = [{ payee: ANA, amount: 400n, seed: 24 }];
    const used = payOf(one[0]!);
    /* RED WHEN: a grant run can carry a leaf of amount nothing, the leaf a vault's change and secret run take. */
    await expect(raise(sim, one, 24, { places: [{ ...used, amount: 0n }, UNUSED, UNUSED, UNUSED] })).rejects.toThrow(
      /either pays an approved payee something or is unused/
    );
    await expect(raise(sim, one, 25, { places: [used, { ...UNUSED, amount: 5n }, UNUSED, UNUSED] })).rejects.toThrow(
      /either pays an approved payee something or is unused/
    );
    await expect(raise(sim, one, 26, { places: [used, UNUSED, used, UNUSED] })).rejects.toThrow(
      /unused places come after the used ones/
    );
  });

  it('pays an approved payee only the way they were approved', async () => {
    /* RED WHEN: the same 32 bytes approved as a coin key can be paid as an address, or the other way. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 27, as: PayeeKind.unshielded }], 27)).rejects.toThrow(
      /not one the grant may pay, or not paid that way/
    );
    await expect(raise(sim, [{ payee: BO, amount: 400n, seed: 28, as: PayeeKind.shielded }], 28)).rejects.toThrow(
      /not one the grant may pay, or not paid that way/
    );
    const stranger = { kind: PayeeKind.shielded, recipient: bytes(99) };
    const paid = [{ payee: ANA, amount: 400n, seed: 29 }];
    const place = { ...payOf(paid[0]!), recipient: stranger.recipient };
    await expect(raise(sim, paid, 29, { places: [place, UNUSED, UNUSED, UNUSED] })).rejects.toThrow(
      /not one the grant may pay/
    );
  });

  it('is never charged as a retry of an earlier run', async () => {
    const leg = await raise(sim, [{ payee: ANA, amount: 400n, seed: 30 }], 30);
    sim.at(Number(OPENS) + 1);
    await charge(sim, leg);
    const from = BigInt(NOW + 4 * 3_600);
    /* The helper hands, as its fresh salt, the salt of a retry of the leg. */
    const retry = await raise(sim, [{ payee: ANA, amount: 400n, seed: 31 }], 31, {
      fresh: pureCircuits.retrySaltOf(fromHex(leg.tree.root), bytes(631)),
      from,
      until: from + 3_600n
    });
    sim.at(Number(from) + 1);
    /* RED WHEN: a helper's run is raised under a salt it chose, so it can be charged to an earlier run's retry total
       rather than the month's limit, paying up to twice. */
    await expect(charge(sim, retry, { spent: 400n, retry: leg, fresh: bytes(631) })).rejects.toThrow(
      /was not raised as a retry/
    );
  });

  it('pays one person once in a run', async () => {
    const one = { payee: ANA, amount: 400n, seed: 70 };
    const places = [payOf(one), payOf({ payee: ANA, amount: 300n, seed: 71 }), UNUSED, UNUSED];
    /* RED WHEN: a run can pay one approved payee in every place, past the grant's cap on a person. */
    await expect(raise(sim, [one], 70, { places })).rejects.toThrow(/pays one person once/);
  });

  it('pays one person once in a period: a later grant run paying them again is refused at payment', async () => {
    const first = await raise(sim, [{ payee: ANA, amount: 400n, seed: 72 }], 72);
    sim.at(Number(OPENS) + 1);
    await charge(sim, first);
    await pay(sim, first, 0);
    const from = BigInt(NOW + 4 * 3_600);
    const again = await raise(sim, [{ payee: ANA, amount: 300n, seed: 73 }], 73, { from, until: from + 3_600n });
    sim.at(Number(from) + 1);
    await charge(sim, again, { spent: 400n });
    /* RED WHEN: a grant's later run in the period pays a person under another nonce, past the cap on a person. */
    await expect(pay(sim, again, 0)).rejects.toThrow(/has already been paid this payment/);
  });

  it('pays under nonces the account derives, whatever a place carries beside', async () => {
    const paid = [{ payee: ANA, amount: 400n, seed: 74 }];
    const places = placesOf(paid).map((p) => Object.assign({}, p, { nonce: bytes(999) }));
    const run = await raise(sim, paid, 74, { places });
    /* RED WHEN: a grant run's nonces are anything but the account's own derivation, so a helper could name one. */
    expect(sim.isOpen(run.id)).toBe(true);
  });

  it('is one at a time: another waits until the last is charged', async () => {
    await raise(sim, [{ payee: ANA, amount: 400n, seed: 32 }], 32);
    /* RED WHEN: a helper can keep two runs uncharged at once. */
    await expect(raise(sim, [{ payee: CY, amount: 400n, seed: 33 }], 33)).rejects.toThrow(/last run is not charged/);
  });

  it("publishes the window and the time to raise it, as any run does, and nothing of the grant's terms or the policy", async () => {
    const raiseBy = OPENS - TERMS.notice - 600n;
    const tape = Transcript.watch(sim.contract).clear();
    await raise(sim, [{ payee: ANA, amount: 400n, seed: 35 }], 35, { raiseBy });
    const t = tape.last;
    tape.stop();
    t.assertNotVacuous();
    t.assertPublishes({ 'the window opening': OPENS, 'the time to raise it': raiseBy });
    /* RED WHEN a grant run's checks compare the chain's time with the period's bounds or with the window less the notice,
       which puts them in the public transcript. */
    t.assertAbsent({
      "the grant's notice": TERMS.notice,
      'the window opening less the notice': OPENS - TERMS.notice,
      "the period's start": POLICY.terms.periodStart,
      "the period's end": POLICY.terms.periodStart + POLICY.terms.periodLength,
      "the grant's deadline in its period": POLICY.terms.periodStart + TERMS.deadline,
      "the grant's expiry": TERMS.expiry,
      "the policy's blinding": POLICY.blinding,
      "the grant's blinding": BLINDING
    });
  });

  it('opens only after the notice', async () => {
    /* RED WHEN: a grant run can open before the signers had the notice to stop it. */
    await expect(
      raise(sim, [{ payee: ANA, amount: 400n, seed: 34 }], 34, {
        from: BigInt(NOW + 1_800),
        raiseBy: BigInt(NOW + 600)
      })
    ).rejects.toThrow(/only the grant's notice after the time to raise it ends/);
  });
});

describe('A GRANT GIVEN AGAIN IN THE SAME PERIOD', () => {
  it("pays the same people again up to its cap under a new secret, held only by the vault's period limit", async () => {
    const capped = { ...TERMS, cap: 400n };
    const sim = await live();
    await (
      await grant(sim, 850, capped)
    )();
    const first = await raise(sim, [{ payee: ANA, amount: 400n, seed: 76 }], 76, { terms: capped });
    sim.at(Number(OPENS) + 1);
    await charge(sim, first);
    await pay(sim, first, 0);
    await sim.as(B).revokeGrant(HELPER);
    const secret = bytes(851);
    const again = { ...capped, secretHash: pureCircuits.grantSecretHashOf(secret) };
    await (
      await grant(sim, 852, again)
    )();
    const from = BigInt(NOW + 4 * 3_600);
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 77 }], 77, {
      terms: again,
      secret,
      from,
      until: from + 3_600n
    });
    sim.at(Number(from) + 1);
    await charge(sim, run, { spent: 400n });
    /* RED WHEN: a grant given again repeats its nonces in the period, so a device rule against paying twice tests nothing. */
    await pay(sim, run, 0);
    expect(sim.isOpen(run.id)).toBe(false);
  });
});

describe("A GRANT'S OWN LIMITS", () => {
  /* Each on a company whose grant was made with that limit. */
  const under = async (terms: GrantTerms, seed: number) => {
    const sim = await live();
    await (
      await grant(sim, seed, terms)
    )();
    return raise(sim, [{ payee: ANA, amount: 400n, seed: seed + 1 }], seed + 1, { terms });
  };

  it("closes a run by the grant's deadline in its period, and before the grant expires", async () => {
    /* RED WHEN: a grant run can close after the day of the period the signers allowed, or after the grant ends. */
    await expect(under({ ...TERMS, deadline: BigInt(10 * DAY) }, 840)).rejects.toThrow(
      /closes by the grant's deadline/
    );
    await expect(under({ ...TERMS, expiry: BigInt(NOW + 9_000) }, 842)).rejects.toThrow(/has expired/);
  });

  it('pays one person at most the cap in a period, when the grant has one', async () => {
    /* RED WHEN: a capped grant pays a person past the cap. */
    await expect(under({ ...TERMS, cap: 300n }, 844)).rejects.toThrow(
      /more than the grant lets one person be paid in a period/
    );
  });
});

describe('A GRANT ENDS', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
    await (
      await grant(sim, 820)
    )();
  });

  it('when any one signer revokes it, closing its run unless that run is charged', async () => {
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 40 }], 40);
    const open = sim.ledger.openRuns;
    await sim.as(B).revokeGrant(HELPER);
    /* RED WHEN: a revoked grant leaves its uncharged run open, holding the key rotation back. */
    expect(sim.isOpen(run.id)).toBe(false);
    expect(sim.ledger.openRuns).toBe(open - 1n);
    expect(sim.grantEntry(grantKey(sim))).toBeUndefined();
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 41 }], 41)).rejects.toThrow(/no grant for this helper/);
  });

  it('leaving a charged run to pay out its window', async () => {
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 42 }], 42);
    sim.at(Number(OPENS) + 1);
    await charge(sim, run);
    await sim.as(C).revokeGrant(HELPER);
    /* RED WHEN: revoking closes a run already charged, which no hold may close either. */
    expect(sim.isOpen(run.id)).toBe(true);
  });

  it('closing, by one signer, an uncharged run a raised vault bar left unpayable, which nobody else can close', async () => {
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 44 }], 44);
    await raiseVaultBar(sim, 4n, 861);
    await expect(sim.closeDeadProposal(run.id)).rejects.toThrow(/can still be paid/);
    await sim.as(B).revokeGrant(HELPER);
    /* RED WHEN: a grant run its vault's bar left unpayable holds the key rotation until its window closes. */
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('at the next removal: the helper is told to have the signers grant again', async () => {
    const c = change(0n, 822);
    const payload = removalPayloadFor(sim.leafOf(D));
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const a of [B, C]) await sim.as(a).approve(id);
    await sim.as(sim.applying(A, c)).removeSigner(sim.leafOf(D), id);
    /* RED WHEN: a grant made before a removal keeps raising runs. */
    await expect(raise(sim, [{ payee: ANA, amount: 400n, seed: 43 }], 43)).rejects.toThrow(
      /a signer must revoke this grant, then the signers grant again/
    );
  });
});

describe('ANYONE CLOSING A GRANT RUN', () => {
  it('is refused while it can be paid, and may close it once a removal leaves it unpayable', async () => {
    const sim = await live();
    await (
      await grant(sim, 830)
    )();
    const run = await raise(sim, [{ payee: ANA, amount: 400n, seed: 50 }], 50);
    await expect(sim.closeDeadProposal(run.id)).rejects.toThrow(/can still be paid/);
    const c = change(0n, 831);
    const payload = removalPayloadFor(sim.leafOf(D));
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const a of [B, C]) await sim.as(a).approve(id);
    await sim.as(sim.applying(A, c)).removeSigner(sim.leafOf(D), id);
    /* RED WHEN: a grant run is judged as if seats gave its approvals: three seats and one removal read as savable,
       though its three approvals are short of the four it now needs. */
    await sim.closeDeadProposal(run.id);
    expect(sim.isOpen(run.id)).toBe(false);
  });
});
