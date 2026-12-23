/** The recovery of a vault whose approval threshold nobody can meet, run offline against the real compiled contracts: leave it above the seats, see a payment refused for that reason, lower it by a governed round, and pay a run raised again. */
import type { ChargedState } from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { ledger as accountLedger, pureCircuits } from '../managed/contract/index.js';
import {
  type Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits
} from '../managed-vault/contract/index.js';
import { aDepositInto, aStartedVault, vaultCallContext, type VaultPrivate } from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import {
  AccountSimulator,
  type Change,
  invitePayloadFor,
  payoutTreeOf,
  privateStateFor,
  removalPayloadFor,
  vaultRunOf
} from './simulator.js';
import { A, B, bytes, carrying, govChange, NO_VAULT, VAULT_NOW } from './two-signers-and-a-clock.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

/* The run's window, on the shared clock. */
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);

const TOKEN_BYTES = bytes(0x9b);
const ALICE = bytes(0x0a);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault whose threshold nobody can meet is recovered, and pays [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: ChargedState;
    let priv: VaultPrivate;

    const vaultAddrBytes = () => fromHex(vaultAddr);

    const payoutContext = () => vaultCallContext('payout', vaultAddr, vaultState, priv, { sim, now: VAULT_NOW });

    beforeEach(async () => {
      /* Two signers, and a threshold of two. Two seats is the number every "above the seats" below is measured against. */
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);
      expect(sim.ledger.signerLeaves.size()).toBe(2n);
      expect(sim.ledger.threshold).toBe(2n);

      /* A vault takes no money until the account has adopted it and approved its first secret. */
      ({ contract: vault, address: vaultAddr, state: vaultState } = await aStartedVault(sim, VAULT_NOW, [A, B]));

      const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      priv = { coin: { ...coin, mt_index: 0n } };
      const dep = await vault.impureCircuits.deposit(
        vaultCallContext('deposit', vaultAddr, vaultState, priv, { sim, now: VAULT_NOW }),
        ...args
      );
      vaultState = dep.context.callContext.currentQueryContext.state;
    });

    /** A governed round driven the whole way: A proposes, which counts as A's approval, and each other named signer approves; the id the chain filed it under comes back. */
    const governedRound = async (
      payloadHash: Uint8Array,
      c: Change,
      by: ReturnType<typeof privateStateFor>[] = [A, B]
    ) => {
      await sim.as(carrying(sim, A, c)).propose(payloadHash, NO_VAULT);
      const id = sim.proposalId(payloadHash, c.salt, NO_VAULT);
      for (const who of by.filter((d) => d !== A)) await sim.as(carrying(sim, who, c)).approve(id);
      return id;
    };

    /** Sets this vault's own threshold through a governed round of two and asserts what the contract then holds: the vault's threshold, and the approvals a policy change needs. */
    const setVaultThresholdTo = async (n: bigint, c: Change, barAfter: bigint) => {
      const payloadHash = pureCircuits.setVaultThresholdPayload(vaultAddrBytes(), n);
      const id = await governedRound(payloadHash, c);
      await sim.as(carrying(sim, A, c)).setVaultThreshold(vaultAddrBytes(), n, id);
      /* RED WHEN the circuit stops writing the vault's threshold, or writes another number. */
      expect(sim.ledger.thresholds.lookup(vaultAddrBytes())).toBe(n);
      /* RED WHEN the circuit stops writing the bar a vault threshold raises, or lowers it. */
      expect(sim.ledger.thresholds.lookup(pureCircuits.policyBarKey())).toBe(barAfter);
      return id;
    };

    /** Raises and approves a one-payee run for this vault, and returns what a payer needs. */
    const approvedRun = async (to: Uint8Array, amount: bigint, nonce: number, c: Change) => {
      const leaves: PayoutLeafInput[] = [
        {
          details: toHex(vaultCircuits.payoutDetails(to, TOKEN_BYTES, amount, bytes(0x40))),
          nonce: toHex(bytes(nonce))
        }
      ];
      const tree = payoutTreeOf(leaves, [amount], TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultAddrBytes()
      });
      const id = sim.proposalId(payload, c.salt, vaultAddrBytes());
      await sim.as(carrying(sim, B, c)).approve(id);
      return { tree, id };
    };

    it('THE FOUR STEPS: raised above the seats, refused with its reason, lowered by a governed round, raised again and paid', async () => {
      /* 1. Leave it above the seats: a third seat, the vault set to three by all three (which raises the approvals a policy change needs to three),
       * that lowered to two by all three, and the third seat removed by two. */
      const C = privateStateFor(3);
      const seat = govChange(70);
      const sid = await governedRound(invitePayloadFor(C), seat);
      await sim.seatInvited(sid, sim.invited(C, seat));
      const raising = govChange(71);
      const rid = await governedRound(pureCircuits.setVaultThresholdPayload(vaultAddrBytes(), 3n), raising, [A, B, C]);
      await sim.as(carrying(sim, A, raising)).setVaultThreshold(vaultAddrBytes(), 3n, rid);
      expect(sim.ledger.thresholds.lookup(pureCircuits.policyBarKey())).toBe(3n);
      const lowerBar = govChange(75);
      const bid = await governedRound(pureCircuits.setPolicyBarPayload(2n), lowerBar, [A, B, C]);
      await sim.as(carrying(sim, A, lowerBar)).setPolicyBar(2n, bid);
      const out = govChange(76);
      const oid = await governedRound(removalPayloadFor(sim.leafOf(C)), out);
      await sim.as(carrying(sim, A, out)).removeSigner(sim.leafOf(C), oid);
      expect(sim.ledger.thresholds.lookup(vaultAddrBytes())).toBeGreaterThan(sim.ledger.signerLeaves.size());

      /* 2. The payment is refused: two approvals against a vault bar of three is unreachable because no third approval exists,
       * which is asserted below rather than described. */
      const c = govChange(72);
      const run = await approvedRun(ALICE, 250n, 0xc1, c);
      expect(sim.approvalsFor(run.id)).toBe(2n);
      await expect(sim.as(carrying(sim, A, c)).approve(run.id)).rejects.toThrow(/already approved this proposal/i);
      await expect(sim.as(carrying(sim, B, c)).approve(run.id)).rejects.toThrow(/already approved this proposal/i);

      const leaf = fromHex(run.tree.leaves[0]);
      const pay = () =>
        vault.impureCircuits.payout(
          payoutContext(),
          vaultRunOf({
            proposal: run.id,
            vault: vaultAddrBytes(),
            tree: run.tree,
            i: 0,
            opensAt: WIN_FROM,
            closesAt: WIN_UNTIL,
            salt: c.salt,
            nonce: bytes(0xc1)
          }),
          ALICE,
          TOKEN_BYTES,
          250n,
          bytes(0x40),
          noFurtherNote()
        );

      /* The reason, not merely a throw: only `requireApprovedForVault`'s assert can fire here,
       * so a wrong salt, a stale path or a closed window cannot pass for it. */
      await expect(pay()).rejects.toThrow(/not enough approvals yet/i);

      /* And nothing half-happened: no payment, no movement, the run still open. */
      expect(vaultLedger(vaultState).payments).toBe(0n);
      expect(vaultLedger(vaultState).notes.size()).toBe(1n);
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(leaf))).toBe(false);
      expect(sim.isOpen(run.id)).toBe(true);

      /* 3. Lower it by a governed round at the seat bar: that proposal needs two approvals while the vault demands three, which is the recovery;
       * it names `noVault()`, which keeps the vault's own bar out of the decision. */
      const lowering = govChange(73);
      await setVaultThresholdTo(2n, lowering, 2n);
      expect(sim.ledger.thresholds.lookup(vaultAddrBytes())).toBe(2n);

      /* 4. Raise it again and pay: a fall never releases approvals already given, so a run raised when the vault needed three still needs three.
       * RED WHEN: the bar a run was raised with is dropped from the check and only the vault's threshold now is compared. */
      await expect(pay()).rejects.toThrow(/not enough approvals yet/i);

      /* The same payee raised again, under a fresh salt, at the bar now: it pays. */
      const again = govChange(74);
      const rerun = await approvedRun(ALICE, 250n, 0xc1, again);
      expect(rerun.tree.leaves[0]).toBe(run.tree.leaves[0]);
      const r = await vault.impureCircuits.payout(
        payoutContext(),
        vaultRunOf({
          proposal: rerun.id,
          vault: vaultAddrBytes(),
          tree: rerun.tree,
          i: 0,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: again.salt,
          nonce: bytes(0xc1)
        }),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = r.context.callContext.currentQueryContext.state;

      expect(vaultLedger(vaultState).payments).toBe(1n);
      const acct = accountLedger(r.context.queryContexts[sim.address]!.state);
      expect(acct.movements.member(pureCircuits.paidMovementOf(leaf))).toBe(true);
    });

    it('THE CHAIN REFUSES A VAULT THRESHOLD ABOVE THE SIGNERS SEATED, as ours does', async () => {
      /* The chain refuses a vault threshold above the signers seated, as `setPolicy` refuses such a band, and ours refuses it before a proposal is raised;
       * both are pinned so neither is deleted in the belief that the other covers it. */
      const nine = govChange(74);
      const id = await governedRound(pureCircuits.setVaultThresholdPayload(vaultAddrBytes(), 9n), nine);
      /* RED WHEN the circuit stops refusing a vault threshold above the signers seated. */
      await expect(sim.as(carrying(sim, A, nine)).setVaultThreshold(vaultAddrBytes(), 9n, id)).rejects.toThrow(
        /a vault cannot need more approvals than the company has signers/
      );
      expect(sim.ledger.thresholds.member(vaultAddrBytes())).toBe(false);
      /* At exactly the signers seated it is accepted, and the bar is written at it. */
      const two = govChange(77);
      await setVaultThresholdTo(2n, two, 2n);
      expect(sim.ledger.signerLeaves.size()).toBe(2n);
      /* Lowered below the bar, the vault's number falls and the bar does not, so the helper's two
       * checks tell them apart. */
      await setVaultThresholdTo(1n, govChange(78), 2n);
    });
  }
);
