/** A vault divides one of its own notes and keeps both halves; the test to read first spends a half, since a derivation that is only compared is unproven. */
import type { ChargedState } from '@midnight-ntwrk/compact-runtime';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { coinsKeptBy } from 'vaults-core/midnight/vault-coins.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  type Contract as Vault,
  ledger as vaultLedger,
  pureCircuits as vaultCircuits
} from '../managed-vault/contract/index.js';
import { aDepositInto, aStartedVault, vaultCallContext, type VaultPrivate } from './a-vault-spending-one-note.js';
import { provingKeysHere } from './keys-on-disk.js';
import { AccountSimulator, type Change, change, payoutTreeOf, privateStateFor, vaultRunOf } from './simulator.js';
import { carryTheAccount, TEST_VAULT_SECRET } from './start-a-vault.js';

/* A vault's call into its account binds to the account's verifier keys, read from this build's own keys folder. */
const ACCOUNT_KEYS_ON_DISK = provingKeysHere(['account']);

const VAULT_NOW = 1_800_000_000;
const WIN_FROM = BigInt(VAULT_NOW - 3_600);
const WIN_UNTIL = BigInt(VAULT_NOW + 3_600);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const A = privateStateFor(1);
const B = privateStateFor(2);
const TOKEN_BYTES = bytes(0x9b);
const ALICE = bytes(0x0a);

const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

/** Every coin this call kept in the vault, as the product reads a split: both of them, in output order. */
const coinsBackTo = (zswap: unknown, vaultAddress: string) =>
  coinsKeptBy(zswap, vaultAddress).map((c) => ({
    nonce: fromHex(c.nonce),
    color: fromHex(c.token),
    value: c.value
  }));

/** The pool's record for a coin, from the contract's own two circuits. */
const heldBy = (addr: Uint8Array, coin: { nonce: Uint8Array; color: Uint8Array; value: bigint }) =>
  vaultCircuits.heldCommitmentOf(coin, vaultCircuits.noteBlindingOf(addr, coin));

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault splits one of its own notes [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let sim: AccountSimulator;
    let vault: Vault<VaultPrivate>;
    let vaultAddr: string;
    let vaultState: ChargedState;
    let priv: VaultPrivate;
    let deposited: { nonce: Uint8Array; color: Uint8Array; value: bigint };

    const vaultBytes = () => Uint8Array.from(Buffer.from(vaultAddr, 'hex'));
    const ctx = (circuit: string) => vaultCallContext(circuit, vaultAddr, vaultState, priv, { sim, now: VAULT_NOW });

    const pool = (state: ChargedState = vaultState) => vaultLedger(state).notes;

    beforeEach(async () => {
      sim = await AccountSimulator.liveAccount([A, B], 2n);
      sim.at(VAULT_NOW);

      /* A vault takes no money until the account has adopted it and approved its first secret. */
      ({ contract: vault, address: vaultAddr, state: vaultState } = await aStartedVault(sim, VAULT_NOW, [A, B]));

      /* One note of 1,000. The pool starts at one and the whole point is to make it two. */
      const { coin, args } = aDepositInto(vaultState, { color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      priv = { coin: { ...coin, mt_index: 0n } };
      deposited = coin;
      const dep = await vault.impureCircuits.deposit(ctx('deposit'), ...args);
      vaultState = dep.context.callContext.currentQueryContext.state;
    });

    /** A run of `leaves` at `amounts`, naming this vault, approved by both signers. */
    const approved = async (leaves: PayoutLeafInput[], amounts: bigint[], seed: number) => {
      const c: Change = change(0n, seed);
      const tree = payoutTreeOf(leaves, amounts, TOKEN_BYTES);
      const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, WIN_FROM, WIN_UNTIL, 0n);
      await sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: WIN_FROM,
        until: WIN_UNTIL,
        vault: vaultBytes()
      });
      const id = sim.proposalId(payload, c.salt, vaultBytes());
      await sim.as(carrying(sim, B, c)).approve(id);
      return (i: number) =>
        vaultRunOf({
          proposal: id,
          vault: vaultBytes(),
          tree,
          i,
          opensAt: WIN_FROM,
          closesAt: WIN_UNTIL,
          salt: c.salt,
          nonce: fromHex(leaves[i]!.nonce)
        });
    };

    /** Splits `amount` off the note the witness is offering, under a run the signers approved for exactly that note and piece. */
    const split = async (token: Uint8Array, amount: bigint, seed: number) => {
      const { coin } = priv;
      if (coin === undefined) throw new Error('no note is offered to split');
      const spent = vaultCircuits.noteNullifierOf(vaultBytes(), {
        nonce: coin.nonce,
        color: coin.color,
        value: coin.value
      });
      const runOf = await approved(
        [
          {
            details: toHex(vaultCircuits.splitDetails(vaultBytes(), spent, token, amount)),
            nonce: toHex(bytes(seed))
          }
        ],
        [0n],
        seed
      );
      const r = await vault.impureCircuits.splitNote(ctx('splitNote'), runOf(0), token, amount);
      vaultState = r.context.callContext.currentQueryContext.state;
      carryTheAccount(sim, r.context);
      return { r, spent };
    };

    /* A split's refusals (the approved run, the threshold, the masked amount) are pinned in `the-new-vault.test.ts`; this file pins that what a split makes can be moved again. */

    it('THE ONE THAT MATTERS: a half of a split really SPENDS', async () => {
      /* A commitment the vault cannot reproduce is stuck money that looks right in the pool, so the split's output is carried on as a device would and paid out. */
      const { r, spent } = await split(TOKEN_BYTES, 300n, 0xb1);
      const back = coinsBackTo(r.context.callContext.currentZswapLocalState, toHex(vaultBytes()));
      /* RED WHEN the product's reader answers one coin of a split's two: the piece and the rest are both the vault's. */
      expect(back.map((c) => c.value)).toEqual([300n, 700n]);
      const piece = back.find((c) => c.value === 300n)!;
      expect(piece).toBeDefined();
      /* RED WHEN the piece's nonce is not the one worked out from the secret and the spent note. */
      expect(hex(piece.nonce)).toBe(
        hex(vaultCircuits.freshNonceOf(vaultCircuits.splitNonceTag(), TEST_VAULT_SECRET, spent))
      );

      /* The device now holds the 300 half and offers it to a payment. */
      priv = { coin: { ...piece, mt_index: 0n } };

      const runOf = await approved(
        [
          {
            details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40))),
            nonce: toHex(bytes(0xc1))
          }
        ],
        [250n],
        71
      );

      /* RED WHEN the split's piece is committed so that the vault cannot spend it: refused as not in the pool. */
      const paid = await vault.impureCircuits.payout(
        ctx('payout'),
        runOf(0),
        ALICE,
        TOKEN_BYTES,
        250n,
        bytes(0x40),
        noFurtherNote()
      );
      vaultState = paid.context.callContext.currentQueryContext.state;
      carryTheAccount(sim, paid.context);

      const after = vaultLedger(vaultState);
      expect(after.payments).toBe(1n);
      /* RED WHEN the payment out of the piece is not recorded by the account. */
      expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(bytes(0xc1)))).toBe(true);
      /* Two before, the 300 spent, its 50 of change back: two again. */
      expect(after.notes.size()).toBe(2n);
      /* RED WHEN the piece's change is not kept where the vault can find it: worked out from the secret and the piece's own nullifier. */
      const pieceSpent = vaultCircuits.noteNullifierOf(vaultBytes(), piece);
      const changeCoin = {
        nonce: vaultCircuits.freshNonceOf(vaultCircuits.changeNonceTag(), TEST_VAULT_SECRET, pieceSpent),
        color: TOKEN_BYTES,
        value: 50n
      };
      expect(after.notes.member(heldBy(vaultBytes(), changeCoin))).toBe(true);
    });

    it("A SPLIT NOBODY JOURNALLED, MADE UNDER AN APPROVED RUN BY A HOLDER OF THE SECRET: A DEVICE'S REBUILD NAMES BOTH PIECES FROM THE CHAIN'S SPLIT JOURNAL, AND ONE IS SPENT", async () => {
      /* The record holds only the 1,000 the split took; the vault worker's rebuild is handed that, the secret and the chain, and names what the chain holds. */
      await split(TOKEN_BYTES, 300n, 0xb3);
      const { answerVaultAsk } = await import('vaults-web-shared/vault-worker-entry.js');
      const ledger = vaultLedger(vaultState);
      const answer = await answerVaultAsk(
        async () => workerDepsWith({ vault: await import('../managed-vault/contract/index.js') }),
        {
          id: 1,
          network: 'undeployed',
          ask: 'vault-rebuilt',
          vault: toHex(vaultBytes()),
          chain: {
            notes: [...pool()].map(hex),
            everCreated: [],
            nonceCommitment: hex(ledger.nonceCommitment),
            splitJournal: [...ledger.splitJournal].map(([k, v]: [Uint8Array, Uint8Array]) => [hex(k), hex(v)])
          },
          secrets: [hex(TEST_VAULT_SECRET)],
          versions: [{ version: 1, notes: [{ nonce: hex(deposited.nonce), token: hex(TOKEN_BYTES), value: '1000' }] }],
          attempted: { payments: [] }
        }
      );
      const rebuilt = answeredTo(answer, 'vault-rebuilt');
      /* RED WHEN: the rebuild does not read the chain's split journal, so both pieces stay unnamed. */
      expect(rebuilt.unexplained).toEqual([]);
      expect(rebuilt.held.map((n) => n.value).sort()).toEqual(['300', '700']);
      const piece = rebuilt.held.find((n) => n.value === '300')!;
      priv = { coin: { nonce: fromHex(piece.nonce), color: TOKEN_BYTES, value: 300n, mt_index: 0n } };
      const runOf = await approved(
        [
          {
            details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 120n, bytes(0x42))),
            nonce: toHex(bytes(0xc3))
          }
        ],
        [120n],
        73
      );
      /* RED WHEN: the piece the rebuild named is not the vault's to spend. */
      const paid = await vault.impureCircuits.payout(
        ctx('payout'),
        runOf(0),
        ALICE,
        TOKEN_BYTES,
        120n,
        bytes(0x42),
        noFurtherNote()
      );
      vaultState = paid.context.callContext.currentQueryContext.state;
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it('THE OTHER HALF SPENDS TOO: the rest a split leaves is paid out in full, leaving the piece', async () => {
      const { r, spent } = await split(TOKEN_BYTES, 300n, 0xb2);
      const back = coinsBackTo(r.context.callContext.currentZswapLocalState, toHex(vaultBytes()));
      const rest = back.find((c) => c.value === 700n)!;
      /* RED WHEN the rest's nonce is not the one worked out from the secret and the spent note. */
      expect(hex(rest.nonce)).toBe(
        hex(vaultCircuits.freshNonceOf(vaultCircuits.restNonceTag(), TEST_VAULT_SECRET, spent))
      );
      priv = { coin: { ...rest, mt_index: 0n } };

      const runOf = await approved(
        [
          {
            details: toHex(vaultCircuits.payoutDetails(ALICE, TOKEN_BYTES, 700n, bytes(0x41))),
            nonce: toHex(bytes(0xc2))
          }
        ],
        [700n],
        72
      );
      /* RED WHEN the rest is committed so that the vault cannot spend it. */
      const paid = await vault.impureCircuits.payout(
        ctx('payout'),
        runOf(0),
        ALICE,
        TOKEN_BYTES,
        700n,
        bytes(0x41),
        noFurtherNote()
      );
      vaultState = paid.context.callContext.currentQueryContext.state;

      /* Spent exactly, so no change: only the piece is left. */
      expect(vaultLedger(vaultState).payments).toBe(1n);
      expect([...pool()].map(hex)).toEqual([
        hex(heldBy(vaultBytes(), { nonce: back.find((c) => c.value === 300n)!.nonce, color: TOKEN_BYTES, value: 300n }))
      ]);
    });
  }
);
