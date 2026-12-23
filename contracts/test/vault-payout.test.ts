/** A vault pays one payee of an approved run by calling its account, which authorises that one payee: two contracts,
 * one call, in this process. Whether a failure in the vault reverts the account's record is a chain question, not here. */
import { type ChargedState, sampleContractAddress } from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { recipientOf } from 'vaults-core/midnight/payee-address.js';
import {
  buildRetryRun,
  buildRun,
  type PayeeArgs,
  type PaymentFacts,
  type PayoutLeafInput,
  type PayoutTree
} from 'vaults-core/midnight/payout-tree.js';
import type { RunIdentity } from 'vaults-core/midnight/run-keys.js';
import { changeCoinOf } from 'vaults-core/midnight/vault-coins.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor, payFor } from 'vaults-core/testing/payees.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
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
  change,
  NOT_IN_THE_APPROVED_RUN,
  payoutTreeOf,
  privateStateFor,
  tokenBytes,
  vaultRunOf
} from './simulator.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

/* A payment must fall inside the approved window, so the account and the vault share one clock, in seconds. */
const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const A = privateStateFor(1);
const B = privateStateFor(2);
/* The run's asset: the account checks a payment's token against the asset the run's root commits to. */
const TOKEN_BYTES = tokenBytes(TEST_TOKEN);
const ALICE = bytes(0x0a); // a payee's shielded public key
const BOB = bytes(0x0b);

/** What the chain holds for a coin this vault owns, from the contract's own two circuits, so the record is checked
 * against the chain's own definition of it. */
const heldBy = (addr: Uint8Array, coin: { nonce: Uint8Array; color: Uint8Array; value: bigint }) =>
  vaultCircuits.heldCommitmentOf(coin, vaultCircuits.noteBlindingOf(addr, coin));

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault pays one payee of an approved run [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: ChargedState;
    let priv: VaultPrivate;

    const vaultAddrBytes = () => Uint8Array.from(Buffer.from(vaultAddr, 'hex'));

    const payoutContext = () => vaultCallContext('payout', vaultAddr, vaultState, priv, { sim, now: VAULT_NOW });

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);

      /* The vault is married to this account when it is created, and takes no money until it is started. */
      ({ contract: vault, address: vaultAddr, state: vaultState } = await aStartedVault(sim, VAULT_NOW, [A, B]));

      /* A coin arrives. 1,000 of the token, which the vault records as a commitment. */
      const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      priv = { coin: { ...coin, mt_index: 0n } };
      const dep = await vault.impureCircuits.deposit(
        vaultCallContext('deposit', vaultAddr, vaultState, priv, { sim, now: VAULT_NOW }),
        ...args
      );
      vaultState = dep.context.callContext.currentQueryContext.state;
    });

    /** Raises and approves a run, and returns what a payer needs. */
    const approvedRun = async (payments: { to: Uint8Array; amount: bigint; nonce: number }[], c: Change) => {
      const leaves: PayoutLeafInput[] = payments.map((p, i) => ({
        details: toHex(vaultCircuits.payoutDetails(p.to, TOKEN_BYTES, p.amount, bytes(0x40 + i))),
        nonce: toHex(bytes(p.nonce))
      }));
      const tree = payoutTreeOf(
        leaves,
        payments.map((p) => p.amount),
        TOKEN_BYTES
      );
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      const vaultBytes = Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(carrying(sim, B, c)).approve(id);
      return { tree, id, leaves };
    };

    /** The run payee `i` of an approved run hands the account, with that payee's nonce. */
    const runOf = (run: { tree: PayoutTree; id: Uint8Array }, c: Change, nonce: number, i: number) =>
      vaultRunOf({
        proposal: run.id,
        vault: vaultAddrBytes(),
        tree: run.tree,
        i,
        opensAt: WIN_FROM,
        closesAt: WIN_UNTIL,
        salt: c.salt,
        nonce: bytes(nonce)
      });

    /** The same for a payee of a run the product built, read from its own arguments. */
    const payeeRunOf = (id: Uint8Array, tree: PayoutTree, c: Change, a: PayeeArgs) =>
      vaultRunOf({
        proposal: id,
        vault: vaultAddrBytes(),
        tree,
        i: a.originalIndex,
        opensAt: WIN_FROM,
        closesAt: WIN_UNTIL,
        salt: c.salt,
        nonce: a.nonce
      });

    it('THE WHOLE THING: approved, claimed and paid in one call', async () => {
      const c = govChange(31);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xc1 }], c);

      const r = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xc1, 0),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );

      // The vault paid once…
      const after = vaultLedger(r.context.callContext.currentQueryContext.state);
      expect(after.payments).toBe(1n);

      // ...and the account wrote its own state in the same call: the payment, and the run closed at its last leaf.
      const acct = accountLedger(r.context.queryContexts[sim.address]!.state);
      expect(acct.movements.member(pureCircuits.paidMovementOf(fromHex(run.tree.leaves[0])))).toBe(true);
      expect(acct.proposals.member(run.id)).toBe(false);
    });

    it('refuses to pay somebody the signers did not approve', async () => {
      const c = govChange(32);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xc2 }], c);

      /* Same run, same amount, different payee. The leaf no longer matches. */
      /* RED WHEN the account records a payee the run did not approve, or refuses this one for another reason. */
      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xc2, 0),
          BOB,
          TOKEN_BYTES,
          250n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);
    });

    it('refuses to pay a different AMOUNT than the one approved', async () => {
      const c = govChange(33);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xc3 }], c);

      /* RED WHEN the account records an amount the run did not approve, or refuses this one for another reason. */
      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xc3, 0),
          ALICE,
          TOKEN_BYTES,
          900n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(NOT_IN_THE_APPROVED_RUN);
    });

    it('refuses to pay more than it holds', async () => {
      const c = govChange(34);
      const run = await approvedRun([{ to: ALICE, amount: 5_000n, nonce: 0xc4 }], c);

      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xc4, 0),
          ALICE,
          TOKEN_BYTES,
          5_000n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(/do not hold enough/i);
    });

    it('refuses a note the witness invented, however well-formed', async () => {
      /* A witness is untrusted input, and the commitment is the vault's only tie to the coin: a different coin of the
       * same token is refused. */
      const c = govChange(35);
      const run = await approvedRun([{ to: ALICE, amount: 100n, nonce: 0xc5 }], c);
      priv = { ...priv, coin: { ...priv.coin!, nonce: bytes(0x78), value: 9_999n } };

      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xc5, 0),
          ALICE,
          TOKEN_BYTES,
          100n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(/not in this vault.s pool/i);
    });

    it('KEEPS THE CHANGE, and commits to it — the silent way to lose money', async () => {
      /* A vault that dropped its change would lose it on every payment without an error: hold 1,000, pay 250, and the
       * pool must hold a commitment to 750, checked by the vault's own circuit. */
      const c = govChange(36);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xc6 }], c);

      const r = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xc6, 0),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );

      const pool = vaultLedger(r.context.callContext.currentQueryContext.state).notes;

      /* The change coin is read from the call's Zswap outputs, which carry the nonce the vault chose for it. */
      const back = changeCoinOf(r.context.callContext.currentZswapLocalState, toHex(vaultAddrBytes()));
      expect(back).toBeDefined();
      expect(back!.value).toBe(750n);
      expect(back!.token).toBe(toHex(TOKEN_BYTES));

      expect(
        pool.member(heldBy(vaultAddrBytes(), { nonce: fromHex(back!.nonce), color: TOKEN_BYTES, value: back!.value }))
      ).toBe(true);
    });

    it('a SECOND payment spends the change, which is the proof the derivation is right', async () => {
      /* The change coin read from the first call really spends: two payments from one deposit, the coin carried forward as a
       * device does. A wrong nonce is refused as a note not in the vault's pool. */
      const c = govChange(39);
      const run = await approvedRun(
        [
          { to: ALICE, amount: 100n, nonce: 0xd1 },
          { to: BOB, amount: 200n, nonce: 0xd2 }
        ],
        c
      );

      const first = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xd1, 0),
        ALICE,
        TOKEN_BYTES,
        100n,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = first.context.callContext.currentQueryContext.state;

      /* Between payments the device reads the coin handed back and carries it forward as what the vault holds. */
      const back = changeCoinOf(first.context.callContext.currentZswapLocalState, toHex(vaultAddrBytes()));
      expect(back).toEqual({ nonce: back!.nonce, token: toHex(TOKEN_BYTES), value: 900n });
      priv = {
        coin: { nonce: fromHex(back!.nonce), color: fromHex(back!.token), value: back!.value, mt_index: 0n }
      };

      const second = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xd2, 1),
        BOB,
        TOKEN_BYTES,
        200n,
        bytes(0x41),
        noFurtherNote()
      );

      expect(vaultLedger(second.context.callContext.currentQueryContext.state).payments).toBe(2n);
    });

    it("REFUSES TO SPEND THE SAME NOTE TWICE, which is the pool's whole safety property", async () => {
      /* The note comes from a witness, so only its removal from the pool stops one note paying twice: pay once, offer
       * the same note again, as a device whose record had not moved on would, and the chain must refuse. */
      const c = govChange(41);
      const run = await approvedRun(
        [
          { to: ALICE, amount: 100n, nonce: 0xe1 },
          { to: BOB, amount: 200n, nonce: 0xe2 }
        ],
        c
      );

      const first = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xe1, 0),
        ALICE,
        TOKEN_BYTES,
        100n,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = first.context.callContext.currentQueryContext.state;

      /* `priv` is not advanced: the witness still offers the note the vault just spent. */
      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xe2, 1),
          BOB,
          TOKEN_BYTES,
          200n,
          bytes(0x41),
          noFurtherNote()
        )
      ).rejects.toThrow(/not in this vault/i);

      // And the payment count did not move, so nothing half-happened.
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it("END TO END: a run built from the ACCOUNT'S SEED pays, and a second admin finishes it", async () => {
      /* The leaves the derivation makes are the ones the chain accepts: A raises a run from the account's seed and pays
       * one person, and B, holding nothing of A's, rebuilds it from the sealed seeds and pays the other two. */
      const identity: RunIdentity = { accountId: 'acct-e2e', runId: 'payroll-2026-09', payKeyEpoch: 0 };
      const payroll: PaymentFacts[] = [
        { payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n },
        { payee: payeeFor(BOB, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 200n },
        { payee: payeeFor(bytes(0x0c), 'undeployed'), token: toHex(TOKEN_BYTES), amount: 300n }
      ];

      /* --- A's machine --- */
      const byA = buildRun(identity, payroll, vaultDetails, payFor(payroll), TEST_TOKEN);
      const c = govChange(63);
      const vaultBytes = vaultAddrBytes();
      const payload = pureCircuits.runPayload(fromHex(byA.tree.root), byA.tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(byA.tree.root),
        payees: byA.tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(carrying(sim, B, c)).approve(id);

      const pay = async (run: typeof byA, i: number) => {
        const a = run.payeeArgs(i);
        const r = await vault.impureCircuits.payout(
          payoutContext(),
          payeeRunOf(id, run.tree, c, a),
          fromHex(recipientOf(a.payee)),
          fromHex(a.token),
          a.amount,
          fromHex(a.blinding),
          noFurtherNote()
        );
        vaultState = r.context.callContext.currentQueryContext.state;
        /* And the account's own write, which a chain would commit with it. */
        sim.adoptFromCall(r.context);
        /* Carry the change forward, as an owner's device does between payments. */
        const back = changeCoinOf(r.context.callContext.currentZswapLocalState, toHex(vaultBytes));
        priv = {
          coin: {
            nonce: fromHex(back!.nonce),
            color: fromHex(back!.token),
            value: back!.value,
            mt_index: 0n
          }
        };
        return r;
      };

      await pay(byA, 0);

      /* --- A's laptop dies here. Nothing of A's crosses to B. --- */

      /* --- B's machine: the same account seeds, the same run identity --- */
      const byB = buildRun(identity, payroll, vaultDetails, payFor(payroll), TEST_TOKEN);
      expect(byB.tree.root).toBe(byA.tree.root);

      await pay(byB, 1);
      await pay(byB, 2);

      expect(vaultLedger(vaultState).payments).toBe(3n);
    });

    it('a rebuilt RETRY run cannot pay somebody the original already paid', async () => {
      /* A rebuilt retry run reuses the original leaves, and a leaf is paid once in any run, so the person A already paid
       * is refused. */
      const identity: RunIdentity = { accountId: 'acct-retry', runId: 'payroll-2026-10', payKeyEpoch: 0 };
      const payroll: PaymentFacts[] = [
        { payee: payeeFor(ALICE, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 100n },
        { payee: payeeFor(BOB, 'undeployed'), token: toHex(TOKEN_BYTES), amount: 200n }
      ];

      const byA = buildRun(identity, payroll, vaultDetails, payFor(payroll), TEST_TOKEN);
      const c = govChange(64);
      const vaultBytes = vaultAddrBytes();
      const payload = pureCircuits.runPayload(fromHex(byA.tree.root), byA.tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(byA.tree.root),
        payees: byA.tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes);
      await sim.as(carrying(sim, B, c)).approve(id);

      const a0 = byA.payeeArgs(0);
      const first = await vault.impureCircuits.payout(
        payoutContext(),
        payeeRunOf(id, byA.tree, c, a0),
        fromHex(recipientOf(a0.payee)),
        fromHex(a0.token),
        a0.amount,
        fromHex(a0.blinding),
        noFurtherNote()
      );
      vaultState = first.context.callContext.currentQueryContext.state;
      sim.adoptFromCall(first.context);

      /* B rebuilds and, not knowing what landed, retries BOTH people. */
      const retry = buildRetryRun(buildRun(identity, payroll, vaultDetails, payFor(payroll), TEST_TOKEN), [0, 1]);
      const r0 = retry.payeeArgs(0);
      const retryPayload = pureCircuits.runPayload(
        fromHex(retry.tree.root),
        retry.tree.payees,
        WIN_FROM,
        WIN_UNTIL,
        0n
      );
      const c2 = govChange(65);
      await sim.as(carrying(sim, A, c2)).proposeRun({
        root: fromHex(retry.tree.root),
        payees: retry.tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes
      });
      const retryId = sim.proposalId(retryPayload, c2.salt, vaultBytes);
      await sim.as(carrying(sim, B, c2)).approve(retryId);

      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          payeeRunOf(retryId, retry.tree, c2, r0),
          fromHex(recipientOf(r0.payee)),
          fromHex(r0.token),
          r0.amount,
          fromHex(r0.blinding),
          noFurtherNote()
        )
      ).rejects.toThrow(/already been made/i);
    });

    it('counts its payments, which is the one number anyone can check with no key', async () => {
      const c = govChange(37);
      const run = await approvedRun(
        [
          { to: ALICE, amount: 100n, nonce: 0xc7 },
          { to: BOB, amount: 200n, nonce: 0xc8 }
        ],
        c
      );

      const first = await vault.impureCircuits.payout(
        payoutContext(),
        runOf(run, c, 0xc7, 0),
        ALICE,
        TOKEN_BYTES,
        100n,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = first.context.callContext.currentQueryContext.state;
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it('refuses a note of the WRONG TOKEN with a message that says so', async () => {
      /* The commitment check would refuse this too; this pins which refusal fires, so the message names the wrong token. */
      const c = govChange(38);
      const run = await approvedRun([{ to: ALICE, amount: 100n, nonce: 0xc9 }], c);
      priv = { ...priv, coin: { ...priv.coin!, color: bytes(0x5e) } };

      await expect(
        vault.impureCircuits.payout(
          payoutContext(),
          runOf(run, c, 0xc9, 0),
          ALICE,
          TOKEN_BYTES,
          100n,
          bytes(0x40),
          noFurtherNote()
        )
      ).rejects.toThrow(/not a note of the token being paid/i);
    });

    it("A PAYMENT'S DETAILS COMMIT TO THE AMOUNT: the same payee at another amount is another leaf", () => {
      /* The account also binds the amount through the run's sum tree; this pins the details alone, so neither binding stands in for the other. */
      /* RED WHEN a payment's details stop covering the amount. */
      expect(hex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40)))).not.toBe(
        hex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 900n, bytes(0x40)))
      );
    });

    it('two vaults holding the SAME coin publish different bytes', async () => {
      /* The blinding makes a held commitment opaque: without it a commitment hashes a guessable token, amount and nonce,
       * and two vaults holding the same coin would publish the same bytes. */
      const coin = { nonce: bytes(0x77), color: TOKEN_BYTES, value: 1_000n };
      const one = fromHex(sampleContractAddress());
      const other = fromHex(sampleContractAddress());
      expect(hex(one)).not.toBe(hex(other));

      /* The blinding is derived from the coin and the vault's own address: take the address out of `noteBlindingOf` and
       * these two are equal. */
      expect(hex(vaultCircuits.noteBlindingOf(one, coin))).not.toBe(hex(vaultCircuits.noteBlindingOf(other, coin)));
      expect(hex(heldBy(one, coin))).not.toBe(hex(heldBy(other, coin)));
    });

    it('a deposit adds ONE opaque note to the pool, not a balance', () => {
      /* What a vault holds is a set of 32-byte commitments: an observer learns how many notes there are, never what any
       * is worth or in what token. */
      const pool = vaultLedger(vaultState).notes;
      expect(pool.size()).toBe(1n);
      expect(
        pool.member(heldBy(vaultAddrBytes(), { nonce: priv.coin!.nonce, color: TOKEN_BYTES, value: 1_000n }))
      ).toBe(true);
    });

    it('two notes of the same token sit in the pool side by side', async () => {
      /* A second deposit of the same token is another note in the pool, not a merge and not a conflict. */
      const { args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 500n }, 0x88n);
      const dep = await vault.impureCircuits.deposit(
        vaultCallContext('deposit', vaultAddr, vaultState, priv, { sim, now: VAULT_NOW }),
        ...args
      );
      const pool = vaultLedger(dep.context.callContext.currentQueryContext.state).notes;
      expect(pool.size()).toBe(2n);
    });
  }
);
