import { describe, expect, it } from 'vitest';

import { toHex } from '../../../src/core/crypto.js';
import { buildRun, paidMovementOfLeaf } from '../../../src/midnight/payout-tree.js';
import { payeeFor, payFor, unshieldedPayeeFor } from '../../../src/testing/payees.js';
import { vaultDetails } from '../../../src/testing/vault-details.js';
import { contractCircuits, movementOfPayslip } from './payslip-movement.js';

/*
 * The device builds the value the run's own tree records for a leaf, with the contracts' circuits, from only what a
 * payee holds: the address, the token, the amount, and its own nonce and blinding.
 */
const identity = { accountId: 'acc_1', runId: 'run_1', payKeyEpoch: 0 };
const TOKEN = 'ab'.repeat(32);
const facts = [1, 2, 3].map((i) => ({
  payee: payeeFor(toHex(new Uint8Array(32).fill(i)), 'undeployed'),
  token: TOKEN,
  amount: BigInt(i * 1_000)
}));

describe("what the payee's device looks for is what the account records", () => {
  it("EVERY PAYEE'S VALUE, BUILT FROM WHAT THAT PAYEE HOLDS, IS THE VALUE OF THEIR OWN LEAF", async () => {
    const run = buildRun(identity, facts, vaultDetails, payFor(facts), TOKEN);
    /* The worker's own loader: the vault's and the account's compiled contracts, loaded side by side. */
    const circuits = await contractCircuits();
    facts.forEach((f, i) => {
      const args = run.payeeArgs(i);
      const built = movementOfPayslip(circuits, {
        paidTo: f.payee.bech32,
        token: TOKEN,
        amount: f.amount.toString(),
        nonce: args.nonce,
        blinding: args.blinding
      });
      /* RED WHEN any step is not the contract's own: unshielded details for a shielded payee, another hash, or a recipient not taken from the address's coin key. */
      expect(built).toBe(paidMovementOfLeaf(run.tree.leaves[i]!));
    });
  });

  it("A COLLEAGUE'S SECRETS, OR ANOTHER ADDRESS, BUILD A VALUE THAT IS NOBODY'S", async () => {
    const run = buildRun(identity, facts, vaultDetails, payFor(facts), TOKEN);
    const circuits = await contractCircuits();
    const all = new Set(run.tree.leaves.map(paidMovementOfLeaf));
    const second = run.payeeArgs(1);
    /* The first payee's address with the second's nonce and blinding. RED WHEN the address is not bound into the value. */
    expect(
      all.has(
        movementOfPayslip(circuits, {
          paidTo: facts[0]!.payee.bech32,
          token: TOKEN,
          amount: facts[1]!.amount.toString(),
          nonce: second.nonce,
          blinding: second.blinding
        })
      )
    ).toBe(false);
  });

  it('A MAINNET ADDRESS, WHICH NAMES NO NETWORK, BUILDS THE SAME VALUE AS ITS OWN LEAF', async () => {
    const onMainnet = [{ ...facts[0]!, payee: payeeFor(toHex(new Uint8Array(32).fill(1)), 'mainnet') }];
    const run = buildRun(identity, onMainnet, vaultDetails, payFor(onMainnet), TOKEN);
    const args = run.payeeArgs(0);
    /* A CONTROL, NOT A GUARD: passing the platform's symbol for a mainnet address straight on decodes too, so this stays green either way. */
    /* RED WHEN a mainnet address stops building its own value at all, as a network check refusing the symbol would. */
    expect(
      movementOfPayslip(await contractCircuits(), {
        paidTo: onMainnet[0]!.payee.bech32,
        token: TOKEN,
        amount: onMainnet[0]!.amount.toString(),
        nonce: args.nonce,
        blinding: args.blinding
      })
    ).toBe(paidMovementOfLeaf(run.tree.leaves[0]!));
  });

  it("A PUBLIC PAYEE'S VALUE, BUILT FROM WHAT THEY HOLD, IS THE VALUE OF THEIR OWN PUBLIC LEAF", async () => {
    /* One person paid publicly and one privately, from the SAME thirty-two bytes: one run pays one form, so two runs. */
    const bytes = toHex(new Uint8Array(32).fill(9));
    const mixed = [
      { payee: unshieldedPayeeFor(bytes, 'undeployed'), token: TOKEN, amount: 4_000n },
      { payee: payeeFor(bytes, 'undeployed'), token: TOKEN, amount: 4_000n }
    ];
    const circuits = await contractCircuits();
    mixed.forEach((f) => {
      const alone = [f];
      const run = buildRun({ ...identity, runId: `run_1:${f.payee.kind}` }, alone, vaultDetails, payFor(alone), TOKEN);
      const args = run.payeeArgs(0);
      /* RED WHEN the device builds every value with the shielded details circuit, or reads the kind from anything but the address. */
      expect(
        movementOfPayslip(circuits, {
          paidTo: f.payee.bech32,
          token: TOKEN,
          amount: f.amount.toString(),
          nonce: args.nonce,
          blinding: args.blinding
        }),
        f.payee.kind
      ).toBe(paidMovementOfLeaf(run.tree.leaves[0]!));
    });
  });

  it('AN ADDRESS THAT DOES NOT DECODE IS REFUSED, NOT GUESSED AT', async () => {
    const circuits = await contractCircuits();
    for (const paidTo of ['', 'mn_addr_undeployed1qqqq', 'nonsense']) {
      /* RED WHEN something that does not decode builds a value anyway. */
      expect(
        () =>
          movementOfPayslip(circuits, {
            paidTo,
            token: TOKEN,
            amount: '1',
            nonce: '01'.repeat(32),
            blinding: '02'.repeat(32)
          }),
        paidTo
      ).toThrow();
    }
  });
});
