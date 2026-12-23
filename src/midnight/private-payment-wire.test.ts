import type { Hex } from 'vaults-core/core/crypto.js';
import { buildPayoutTree, buildRetryRun, buildRun, type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { assemblePrivatePayments, pathFromWire, pathToWire } from 'vaults-core/midnight/private-payment-wire.js';
import { payeeFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import { payFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { describe, expect, it } from 'vitest';

/*
 * A payee's path in the sum tree crosses from the service to the device's builder as
 * fixed-width byte strings, and comes back as exactly the path the tree gave.
 */
const leaf = (n: number): PayoutLeafInput => ({
  details: n.toString(16).padStart(2, '0').repeat(32),
  nonce: (n + 1).toString(16).padStart(2, '0').repeat(32)
});
const IN = 'cd'.repeat(32);
const treeOf = (...ns: number[]) =>
  buildPayoutTree(
    ns.map(leaf),
    ns.map((n) => BigInt(n) * 100n),
    IN
  );

describe("A PAYEE'S PATH ON THE WIRE", () => {
  it('comes back as the path the payout tree gave, for every payee', () => {
    /* RED WHEN: either direction drops or reorders a value - the rebuilt path then differs from the tree's. */
    const tree = treeOf(1, 3, 5);
    for (const i of [0, 1, 2]) {
      const wire = pathToWire(tree.pathFor(i));
      expect(wire.every((h) => /^([0-9a-f]{2})*$/u.test(h))).toBe(true);
      expect(pathFromWire(JSON.parse(JSON.stringify(wire)))).toEqual(tree.pathFor(i));
    }
    expect(pathToWire(tree.pathFor(0))).not.toEqual(pathToWire(tree.pathFor(1)));
  });

  it('REFUSES A PATH THAT IS NOT BYTE STRINGS, OR HAS MORE OR FEWER VALUES THAN ONE PATH', () => {
    const wire = pathToWire(treeOf(1).pathFor(0));
    /* RED WHEN: the length check only refuses a short list - a longer one would be read as its first path. */
    expect(() => pathFromWire([...wire, ...wire])).toThrow(
      /the payment details this device received are damaged \(the path has 96 values where a path has 48\), so nothing was sent/
    );
    expect(() => pathFromWire([...wire.slice(0, -1), 'zz'])).toThrow(
      /damaged \(the path is not a list of byte strings\)/
    );
    expect(() => {
      Reflect.apply(pathFromWire, undefined, ['00']);
    }).toThrow(/damaged \(the path is not a list of byte strings\)/);
    /* RED WHEN: the length check only refuses a long list. */
    expect(() => pathFromWire(wire.slice(0, 3))).toThrow(/the path has 3 values where a path has 48/);
  });
});

describe("ONE APPROVED LEG'S PAYMENTS, AS THE SERVICE HANDS THEM TO A DEVICE", () => {
  const NET = 'undeployed' as const;
  const TOKEN = 'ab'.repeat(32);
  const identity = { accountId: 'acc_1', runId: 'run_1', payKeyEpoch: 0 };
  const facts = [
    { payee: payeeFor('a1'.repeat(32), NET), token: TOKEN, amount: 250n },
    { payee: payeeFor('a2'.repeat(32), NET), token: TOKEN, amount: 90n }
  ];
  const built = buildRun(identity, facts, vaultDetails, payFor(facts), TOKEN);
  const window = { from: 100n, until: 200n };
  /* A stand-in for the contract's identity: a function of exactly the values it folds, so any change shows. */
  const idFrom = (leaves: Hex[], w: { from: bigint; until: bigint }) =>
    `id:${leaves.join('')}:${w.from}:${w.until}` as Hex;
  const input = (over: Record<string, unknown> = {}) => ({
    order: {
      asset: TOKEN as string,
      form: 'shielded' as 'shielded' | 'unshielded',
      vault: 'fa'.repeat(32) as Hex,
      proposal: idFrom(built.tree.leaves, window),
      salt: '5a'.repeat(32) as Hex,
      root: built.tree.root,
      payees: built.tree.payees,
      opensAt: 100n,
      closesAt: 200n
    },
    leaves: built.tree.leaves,
    window,
    idFrom,
    built,
    facts,
    paid: new Set([built.tree.leaves[1]!]) as ReadonlySet<string> | null,
    ...over
  });

  it("hands over every person's own values, as the rebuilt run gives them, and who the account already records paid", () => {
    const out = assemblePrivatePayments(input());
    if ('refusal' in out) throw new Error(out.refusal);
    expect(out.order).toMatchObject({
      asset: TOKEN,
      form: 'shielded',
      vault: 'fa'.repeat(32),
      salt: '5a'.repeat(32),
      root: built.tree.root,
      payees: '2',
      opensAt: '100',
      closesAt: '200'
    });
    /* RED WHEN the order names its token to a screen by the token itself. */
    expect(out.order.symbol).not.toContain(TOKEN);
    expect(out.order.payments).toHaveLength(2);
    for (const i of [0, 1]) {
      const args = built.payeeArgs(i);
      const p = out.order.payments[i]!;
      /* RED WHEN: a person's values are taken from another position, or their address from anywhere but their own fact. */
      expect(p).toMatchObject({
        index: i,
        kind: 'shielded',
        payee: facts[i]!.payee.bech32,
        token: TOKEN,
        amount: String(facts[i]!.amount),
        blinding: args.blinding,
        nonce: args.nonce,
        leaf: args.leaf
      });
      expect(pathFromWire(p.path)).toEqual(args.path);
    }
    /* RED WHEN: `paid` is read for the wrong leaf. */
    expect(out.order.payments.map((p) => p.paid)).toEqual([false, true]);
    /* A deployment that cannot say is not reported as nobody paid. */
    const unknown = assemblePrivatePayments(input({ paid: null }));
    expect('order' in unknown && unknown.order.payments.map((p) => p.paid)).toEqual([null, null]);
  });

  it('REFUSES A REBUILD WHOSE LEAVES, ROOT, COUNT OR IDENTITY ARE NOT WHAT THE SIGNERS APPROVED', () => {
    const refused = /not the ones its signers approved/;
    const other = buildRun({ ...identity, runId: 'run_2' }, facts, vaultDetails, payFor(facts), TOKEN);
    /* RED WHEN: any one of the four comparisons is dropped. */
    expect(assemblePrivatePayments(input({ leaves: other.tree.leaves }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ leaves: built.tree.leaves.slice(0, 1) }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ order: { ...input().order, root: other.tree.root } }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ order: { ...input().order, payees: 3n } }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ order: { ...input().order, proposal: 'ff'.repeat(32) } }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ window: { from: 100n, until: 201n } }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
    expect(assemblePrivatePayments(input({ facts: facts.slice(0, 1) }))).toEqual({
      refusal: expect.stringMatching(refused)
    });
  });

  it("A RETRY'S PAYMENTS ARE REPORTED AGAINST EACH PERSON'S POSITION IN THE LEG, AND A LIST OF POSITIONS OF ANOTHER LENGTH IS REFUSED", () => {
    const retry = buildRetryRun(built, [1]);
    const retryInput = input({
      built: retry,
      facts: [facts[1]!],
      leaves: retry.tree.leaves,
      indices: [1],
      order: {
        ...input().order,
        root: retry.tree.root,
        payees: retry.tree.payees,
        proposal: idFrom(retry.tree.leaves, window)
      }
    });
    /* RED WHEN: a retry is raised over the leg's whole tree rather than a tree of only the people it names, each at their own leaf. */
    expect(retry.tree.payees).toBe(1n);
    expect(retry.tree.root).not.toBe(built.tree.root);
    expect(retry.tree.leaves).toEqual([built.tree.leaves[1]]);
    const out = assemblePrivatePayments(retryInput);
    if ('refusal' in out) throw new Error(out.refusal);
    /* RED WHEN: a retry's payment is numbered by its place in the retry's tree - the screen then names the leg's first person. */
    expect(out.order.payments.map((p) => [p.index, p.leaf])).toEqual([[1, built.tree.leaves[1]]]);
    expect(pathFromWire(out.order.payments[0]!.path)).toEqual(retry.payeeArgs(0).path);
    /* RED WHEN: positions that do not match the payments one for one are accepted - a payment is then labelled as somebody else, or as nobody. */
    expect(assemblePrivatePayments({ ...retryInput, indices: [1, 0] })).toEqual({
      refusal: expect.stringMatching(/not the ones its signers approved/)
    });
    expect(assemblePrivatePayments({ ...retryInput, indices: [] })).toEqual({
      refusal: expect.stringMatching(/not the ones its signers approved/)
    });
  });

  it("HANDS OVER EACH PAYMENT IN THE FORM ITS PAYEE'S ADDRESS IS, AGAINST THE LEAF BUILT FOR THAT FORM", () => {
    const publicFacts = [
      { payee: unshieldedPayeeFor('c4'.repeat(32), NET), token: TOKEN, amount: 250n },
      { payee: unshieldedPayeeFor('c3'.repeat(32), NET), token: TOKEN, amount: 90n }
    ];
    const publicly = buildRun(identity, publicFacts, vaultDetails, payFor(publicFacts), TOKEN);
    const publicInput = input({
      built: publicly,
      facts: publicFacts,
      leaves: publicly.tree.leaves,
      order: {
        ...input().order,
        form: 'unshielded',
        root: publicly.tree.root,
        proposal: idFrom(publicly.tree.leaves, window)
      }
    });
    const out = assemblePrivatePayments(publicInput);
    if ('refusal' in out) throw new Error(out.refusal);
    /* RED WHEN: a payment's kind is taken from anywhere but its own payee - a public payee would be handed to the
     * private payout, or a private one to the public payout. */
    expect(out.order.form).toBe('unshielded');
    expect(out.order.payments.map((p) => [p.kind, p.payee])).toEqual([
      ['unshielded', publicFacts[0]!.payee.bech32],
      ['unshielded', publicFacts[1]!.payee.bech32]
    ]);
    /* RED WHEN: the public payee's leaf is built by the private details circuit, which the public payout cannot pay. */
    const asPrivate = buildRun(
      identity,
      [facts[0]!, { payee: payeeFor('c3'.repeat(32), NET), token: TOKEN, amount: 90n }],
      vaultDetails,
      payFor([facts[0]!, { payee: payeeFor('c3'.repeat(32), NET), token: TOKEN, amount: 90n }]),
      TOKEN
    );
    expect(out.order.payments[1]!.leaf).toBe(publicly.payeeArgs(1).leaf);
    expect(out.order.payments[1]!.leaf).not.toBe(asPrivate.payeeArgs(1).leaf);
    /* RED WHEN: a leg's payments are handed over in a form other than the leg's own. */
    expect(assemblePrivatePayments({ ...publicInput, order: { ...publicInput.order, form: 'shielded' } })).toEqual({
      refusal: expect.stringMatching(/one leg pays one token in one form/)
    });
  });

  it('A RUN MIXING PRIVATE AND PUBLIC PAYEES IS NEVER BUILT, SO NO MIXED LEG CAN BE HANDED OVER', () => {
    const mixedFacts = [facts[0]!, { payee: unshieldedPayeeFor('c3'.repeat(32), NET), token: TOKEN, amount: 90n }];
    /* RED WHEN: buildRun lets one run hold both forms. */
    expect(() => buildRun(identity, mixedFacts, vaultDetails, payFor(mixedFacts), TOKEN)).toThrow(
      /^This run has both private and public payments \(payment 1 is private, payment 2 is public\)\./
    );
  });
});
