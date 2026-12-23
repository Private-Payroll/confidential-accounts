/** One vault holding both kinds of money: the circuits that take, pay and retire public (unshielded) money, driven against the real compiled contract. */
import {
  type CircuitResults,
  ContractState,
  createConstructorContext,
  sampleContractAddress
} from '@midnight-ntwrk/compact-runtime';
import * as ocrt from '@midnightntwrk/onchain-runtime-v4';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type PayoutLeafInput, type PayoutTree } from 'vaults-core/midnight/payout-tree.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { ledger as accountLedger, pureCircuits } from '../managed/contract/index.js';
import {
  type Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits
} from '../managed-vault/contract/index.js';
import {
  aDepositInto,
  newVault,
  vaultCallContext,
  type VaultPrivate,
  type VaultState
} from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  AccountSimulator,
  type Change,
  change,
  NOT_IN_THE_APPROVED_RUN,
  payoutTreeOf,
  privateStateFor,
  retirePayloadOf,
  vaultRunOf
} from './simulator.js';
import { carryTheAccount, type StartCircuits, startTheVault } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);
const BLOCK = '0'.repeat(64);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const A = privateStateFor(1);
const B = privateStateFor(2);

/** The token the product launches with. The vault never interprets one. */
const NIGHT = bytes(0x99);
/** A payee's unshielded user address: thirty-two bytes in a key space apart from a coin public key's, which the domain-separation test relies on. */
const ALICE = bytes(0x0a);
const BOB = bytes(0x0b);

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);
const ledgerOf = (state: VaultState) => vaultLedger(state instanceof ContractState ? state.data : state);
/** The raw token a ledger entry is keyed by, or undefined when it is not an unshielded or shielded token. */
const rawOf = (token: ocrt.TokenType): string | undefined => ('raw' in token ? token.raw : undefined);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault holds public money as well as private [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: VaultState;
    const priv: VaultPrivate = { coin: { nonce: bytes(0x77), color: NIGHT, value: 1_000n, mt_index: 0n } };

    /**
     * The vault's state wrapped as a ContractState holding the stated public balances, which the runtime reads only from one.
     * Nothing here applies a transaction, so the tests assert on the effects the circuits declare.
     */
    const chainSays = (balances: [Uint8Array, bigint][] = []) => {
      const cs = new ocrt.ContractState();
      cs.data = vaultState instanceof ContractState ? vaultState.data : vaultState;
      cs.balance = new Map(balances.map(([t, v]): [ocrt.TokenType, bigint] => [{ tag: 'unshielded', raw: hex(t) }, v]));
      return cs;
    };

    const ctxFor = (circuitId: string, state: VaultState) =>
      vaultCallContext(circuitId, vaultAddr, state, priv, { sim, now: VAULT_NOW });

    const adopt = (r: CircuitResults<VaultPrivate, unknown>) => {
      vaultState = r.context.callContext.currentQueryContext.state;
    };

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);

      vault = newVault();
      vaultAddr = sampleContractAddress();
      const init = await vault.initialState(createConstructorContext<VaultPrivate>({}, BLOCK), {
        bytes: fromHex(sim.address)
      });
      vaultState = init.currentContractState;
      /* A vault takes no money until the account has adopted it and approved its first secret. */
      const circuits: StartCircuits<VaultPrivate> = vault.impureCircuits;
      await startTheVault({
        sim,
        vault: fromHex(vaultAddr),
        approvers: [A, B],
        now: VAULT_NOW,
        call: async (circuit, ...a) => {
          const r = await circuits[circuit](
            vaultCallContext(circuit, vaultAddr, vaultState, {}, { sim, now: VAULT_NOW }),
            ...a
          );
          adopt(r);
          carryTheAccount(sim, r.context);
        }
      });
    });

    /** Raises and approves a run whose leaves are built for the kind named. */
    const approvedRun = async (
      kind: 'unshielded' | 'shielded',
      payments: { to: Uint8Array; amount: bigint; nonce: number }[],
      c: Change
    ) => {
      const detailsOf = kind === 'unshielded' ? vaultCircuits.unshieldedPayoutDetails : vaultCircuits.payoutDetails;
      const leaves: PayoutLeafInput[] = payments.map((p, i) => ({
        details: toHex(detailsOf(p.to, NIGHT, p.amount, bytes(0x40 + i))),
        nonce: toHex(bytes(p.nonce))
      }));
      /* The run's root commits to the token it pays in, which the vault hands the account. */
      const tree = payoutTreeOf(
        leaves,
        payments.map((p) => p.amount),
        NIGHT
      );
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      const vaultBytes = fromHex(vaultAddr);
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(carrying(sim, B, c)).approve(id);
      return { tree, id };
    };

    /** The run the first payee of an approved run hands the account, with that payee's nonce. */
    const runOf = (tree: PayoutTree, id: Uint8Array, salt: Uint8Array, nonce: number) =>
      vaultRunOf({
        proposal: id,
        vault: fromHex(vaultAddr),
        tree,
        i: 0,
        opensAt: WIN_FROM,
        closesAt: WIN_UNTIL,
        salt,
        nonce: bytes(nonce)
      });

    const pay = (
      state: VaultState,
      run: { tree: PayoutTree },
      id: Uint8Array,
      salt: Uint8Array,
      to: Uint8Array,
      amount: bigint,
      blind: number,
      nonce: number
    ) =>
      vault.impureCircuits.payoutUnshielded(
        ctxFor('payoutUnshielded', state),
        runOf(run.tree, id, salt, nonce),
        to,
        NIGHT,
        amount,
        bytes(blind)
      );

    /* ---------------------------------------------------------------- deposit */

    it('takes a deposit of public money and declares it to the ledger', async () => {
      const r = await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n);
      adopt(r);

      /* The DECLARED EFFECT is what the ledger credits — semantics.rs:1463-1476 at ledger-9.1.0.0-rc.3. */
      const inputs = [...r.context.callContext.currentQueryContext.effects.unshieldedInputs];
      expect(inputs).toHaveLength(1);
      expect(inputs[0]![0].tag).toBe('unshielded');
      expect(rawOf(inputs[0]![0])).toBe(hex(NIGHT));
      expect(inputs[0]![1]).toBe(500n);

      /* And no note was invented for it. The pool is the private side only. */
      const after = ledgerOf(vaultState);
      expect(after.notes.isEmpty()).toBe(true);
    });

    it('refuses a deposit of nothing, which would seat a colour for free', async () => {
      await expect(
        vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 0n)
      ).rejects.toThrow(/deposit of nothing/i);
    });

    /* ----------------------------------------------------------------- payout */

    it('THE WHOLE THING IN PUBLIC MONEY: approved, claimed and paid in one call', async () => {
      const c = govChange(71);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc1 }], c);

      const r = await pay(chainSays([[NIGHT, 500n]]), run, run.id, c.salt, ALICE, 250n, 0x40, 0xc1);

      /* The money left as a declared unshielded OUTPUT — what the ledger subtracts. */
      const outs = [...r.context.callContext.currentQueryContext.effects.unshieldedOutputs];
      expect(outs).toHaveLength(1);
      expect(rawOf(outs[0]![0])).toBe(hex(NIGHT));
      expect(outs[0]![1]).toBe(250n);

      /* The money went to a user and not a contract: the unshielded `Either` puts the contract on the left and the user on the right,
       * so a wrong side would send it to a contract with the amount and token still right. */
      const spends = [...r.context.callContext.currentQueryContext.effects.claimedUnshieldedSpends];
      /* One spend is claimed, the payment: the account knows its vault made the call from the call itself, so no receipt goes. */
      const ofNight = spends.filter(([[token]]) => rawOf(token) === hex(NIGHT));
      /* RED WHEN the payment is claimed twice, or not at all. */
      expect(ofNight).toHaveLength(1);
      /* RED WHEN the money goes to a contract rather than the person. */
      expect(ofNight[0]![0][1].tag).toBe('user');
      expect(ofNight[0]![0][1].address).toBe(hex(ALICE));
      expect(ofNight[0]![1]).toBe(250n);
      const others = spends.filter(([[token]]) => rawOf(token) !== hex(NIGHT));
      /* RED WHEN anything is claimed beside the payment. */
      expect(others.map(([[, to], v]) => [to.tag, to.address, v])).toEqual([]);

      /* The vault counted it… */
      expect(vaultLedger(r.context.callContext.currentQueryContext.state).payments).toBe(1n);
      /* …and the ACCOUNT recorded the leaf, paid-once working unchanged. */
      const acct = accountLedger(r.context.queryContexts[sim.address]!.state);
      expect(acct.movements.member(pureCircuits.paidMovementOf(fromHex(run.tree.leaves[0]!)))).toBe(true);
    });

    it('THE ONE THAT LOSES THE MONEY: an approval for a SHIELDED payment cannot be paid in public money', async () => {
      const c = govChange(72);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));

      /* The run is built with the shielded `payoutDetails`: same payee, token, amount and nonce, only the kind differs. Without the domain separator in
       * `unshieldedPayoutDetails` this succeeds and the money leaves to an address built from a coin public key, which nobody holds. */
      const run = await approvedRun('shielded', [{ to: ALICE, amount: 250n, nonce: 0xc2 }], c);

      /* RED WHEN a leaf approved for private money settles in public money, or this is refused for another reason. */
      await expect(pay(chainSays([[NIGHT, 500n]]), run, run.id, c.salt, ALICE, 250n, 0x40, 0xc2)).rejects.toThrow(
        NOT_IN_THE_APPROVED_RUN
      );
    });

    it('and the reverse: an approval for a PUBLIC payment is not a shielded one either', async () => {
      const c = govChange(73);
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc3 }], c);

      /* A note the vault genuinely holds, so the refusal cannot come from the pool. */
      const { args } = aDepositInto(vaultState, { color: NIGHT, value: 1_000n }, 0x77n);
      adopt(await vault.impureCircuits.deposit(ctxFor('deposit', chainSays()), ...args));

      /* RED WHEN a leaf approved for public money settles in private money, or this is refused for another reason. */
      await expect(
        vault.impureCircuits.payout(
          ctxFor('payout', chainSays()),
          runOf(run.tree, run.id, c.salt, 0xc3),
          ALICE,
          NIGHT,
          250n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);
    });

    it('refuses to pay a different AMOUNT of public money than the one approved', async () => {
      const c = govChange(77);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc7 }], c);

      /* The signers approved 250. Same payee, same token, same everything else. */
      /* RED WHEN the account records an amount the run did not approve, or refuses this one for another reason. */
      await expect(pay(chainSays([[NIGHT, 500n]]), run, run.id, c.salt, ALICE, 400n, 0x40, 0xc7)).rejects.toThrow(
        NOT_IN_THE_APPROVED_RUN
      );
    });

    it('refuses to pay public money to somebody the signers did not approve', async () => {
      const c = govChange(74);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc4 }], c);

      /* RED WHEN the account records a payee the run did not approve, or refuses this one for another reason. */
      await expect(pay(chainSays([[NIGHT, 500n]]), run, run.id, c.salt, BOB, 250n, 0x40, 0xc4)).rejects.toThrow(
        NOT_IN_THE_APPROVED_RUN
      );
    });

    it('refuses to pay more public money than the chain says it holds', async () => {
      const c = govChange(75);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 100n));
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc5 }], c);

      await expect(pay(chainSays([[NIGHT, 100n]]), run, run.id, c.salt, ALICE, 250n, 0x40, 0xc5)).rejects.toThrow(
        /does not hold enough of that token/i
      );
    });

    it('pays a payee once, ever', async () => {
      const c = govChange(76);
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));
      const run = await approvedRun('unshielded', [{ to: ALICE, amount: 250n, nonce: 0xc6 }], c);

      const first = await pay(chainSays([[NIGHT, 500n]]), run, run.id, c.salt, ALICE, 250n, 0x40, 0xc6);
      adopt(first);
      /* Carry the account's write forward, or the second call is judged against an
       * account that never saw the first. */
      sim.adoptFromCall(first.context);

      await expect(pay(chainSays([[NIGHT, 250n]]), run, run.id, c.salt, ALICE, 250n, 0x40, 0xc6)).rejects.toThrow(
        /there is no open proposal with that id/
      );
    });

    it("A PUBLIC PAYMENT'S DETAILS COMMIT TO THE AMOUNT: the same payee at another amount is another leaf", () => {
      /* The account also binds the amount through the run's sum tree; this pins the details alone, so neither binding stands in for the other. */
      /* RED WHEN a payment's details stop covering the amount. */
      expect(hex(vaultCircuits.unshieldedPayoutDetails(ALICE, NIGHT, 250n, bytes(0x40)))).not.toBe(
        hex(vaultCircuits.unshieldedPayoutDetails(ALICE, NIGHT, 900n, bytes(0x40)))
      );
    });

    /* ----------------------------------------------------------------- retire */

    it('A VAULT HOLDING PUBLIC MONEY IS RETIRED, and takes no more public money', async () => {
      adopt(await vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays()), NIGHT, 500n));
      const self = fromHex(vaultAddr);
      const c = govChange(120);
      const payload = retirePayloadOf(self);
      await sim.as(carrying(sim, A, c)).propose(payload);
      const id = sim.proposalId(payload, c.salt);
      await sim.as(carrying(sim, B, c)).approve(id);

      /* RED WHEN retiring refuses a vault that holds public money. */
      const r = await vault.impureCircuits.retire(ctxFor('retire', chainSays([[NIGHT, 500n]])), id, c.salt);
      adopt(r);
      sim.adoptFromCall(r.context);
      expect(sim.adopted(self)).toBe(false);
      /* RED WHEN `depositUnshielded` stops refusing a retired vault. */
      await expect(
        vault.impureCircuits.depositUnshielded(ctxFor('depositUnshielded', chainSays([[NIGHT, 500n]])), NIGHT, 5n)
      ).rejects.toThrow(/has been retired, so it takes no more money/);
    });
  }
);
