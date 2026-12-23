/** A vault paying, splitting a note, paying in public money and retiring, with its account in the same call: every
 * refusal. */

import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits as P } from '../managed/contract/index.js';
import vaultInfo from '../managed-vault/compiler/contract-info.json';
import { pureCircuits as V } from '../managed-vault/contract/index.js';
import { aDepositInto } from './a-vault-spending-one-note.js';
import {
  A,
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  B,
  bytes,
  C,
  changeMarkOf,
  changeRecord,
  claimed,
  type Coin,
  copyFor,
  hex,
  mints,
  NEXT_SECRET,
  NOW,
  paidRecord,
  SECRET,
  secretLeaf,
  TOKEN_BYTES,
  treeOf,
  unshieldedSent,
  World,
  ZERO
} from './a-vault-with-its-account.js';
import { type Change, change, retirePayloadOf } from './simulator.js';

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  "paying: through the account's payment step, with every new coin's nonce worked out on chain [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    let w: World;
    const MONEY = { color: TOKEN_BYTES, value: 1_000n };
    let NOTE: Coin;
    const payee = (amount: bigint, seed: number) => ({
      details: toHex(V.payoutDetails(ALICE, TOKEN_BYTES, amount, bytes(0x40))),
      nonce: toHex(bytes(seed))
    });

    beforeEach(async () => {
      w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
    });

    it('THE HEADLINE: pays the payee, keeps the change, records the payment once and counts it once', async () => {
      const run = await w.approved([payee(250n, 0xc1)], [250n], 501);
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      /* RED WHEN the payment is not recorded by the account. */
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xc1)))).toBe(true);
      /* RED WHEN a payment stops adding one to the counter. */
      expect(w.ledger.payments).toBe(1n);
      /* RED WHEN the change's nonce is taken from anywhere but the secret and the spent note's nullifier, or its value is not what is left. */
      const spent = w.nullifierOf(NOTE);
      const changeCoin = { nonce: V.freshNonceOf(V.changeNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 750n };
      expect(w.notes()).toEqual([hex(w.held(changeCoin))]);
      /* RED WHEN a payment mints a token or sends one to the account: the account knows its caller. */
      expect(mints(w)).toEqual([]);
      expect(unshieldedSent(w)).toEqual([]);
    });

    it("THE PAYEE'S COIN carries the nonce worked out from the spent note, and no argument can choose it", async () => {
      const run = await w.approved([payee(250n, 0xc2)], [250n], 502);
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      const spent = w.nullifierOf(NOTE);
      const expected = V.coinCommitmentOf(
        { nonce: V.freshNonceOf(V.payeeNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 250n },
        ALICE,
        true
      );
      /* RED WHEN the payee's nonce is derived any other way. */
      expect(claimed(w)).toContain(hex(expected));
      /* RED WHEN the circuit grows an argument a caller could put a nonce in: the run's nonce is the payee's leaf's,
       and the one argument past the payee's carries held notes, which the vault checks against its pool. */
      expect(vaultInfo.circuits.find((c) => c.name === 'payout')?.arguments.map((a) => a.name)).toEqual([
        'run',
        'recipient',
        'token',
        'amount',
        'blinding',
        'more'
      ]);
    });

    it("A CHANGE COIN'S VALUE IS NOT FOUND FROM WHAT THE CHAIN SHOWS, and is found with the secret", async () => {
      const before = new Set(w.notes());
      const run = await w.approved([payee(250n, 0xc3)], [250n], 503);
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      /* What anybody reads: the nullifier the call spends, the note it adds, the vault's address and the token. */
      const nfs = [...w.lastFx.claimedNullifiers].map((x) => fromHex(x));
      const added = w.notes().filter((n) => !before.has(n));
      expect(nfs).toHaveLength(1);
      expect(added).toHaveLength(1);
      const valueOf = (secret: Uint8Array | null): bigint | null => {
        for (let v = 1n; v <= 1_000n; v++) {
          const nonce =
            secret === null
              ? V.freshNonceOf(V.changeNonceTag(), nfs[0]!, nfs[0]!)
              : V.freshNonceOf(V.changeNonceTag(), secret, nfs[0]!);
          if (hex(w.held({ nonce, color: TOKEN_BYTES, value: v })) === added[0]) return v;
        }
        return null;
      };
      /* The control: with the secret, trying amounts finds the change, so the search below is a real one. */
      expect(valueOf(SECRET)).toBe(750n);
      /* RED WHEN a new coin's nonce is made without the secret: the nullifier is public, so trying amounts against the note
       * added would find the value. Every way of putting the nullifier where the secret goes is tried. */
      expect(valueOf(null)).toBeNull();
      for (let v = 1n; v <= 1_000n; v++) {
        for (const nonce of [
          V.freshNonceOf(V.changeNonceTag(), ZERO, nfs[0]!),
          V.freshNonceOf(V.changeNonceTag(), V.changeNonceTag(), nfs[0]!)
        ]) {
          expect(hex(w.held({ nonce, color: TOKEN_BYTES, value: v }))).not.toBe(added[0]);
        }
      }
    });

    it('REFUSES A DEVICE HOLDING ANOTHER SECRET: no payment makes coins under a secret the company cannot name them by', async () => {
      const run = await w.approved([payee(250n, 0xc4)], [250n], 504);
      w.priv = { ...w.priv, secret: NEXT_SECRET };
      /* RED WHEN payout makes its coins under whatever secret the device offers. */
      await expect(
        w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/that is not this vault's current nonce secret/);
      expect(w.ledger.payments).toBe(0n);
    });

    it('REFUSES a payment of nothing, a note of another token, a note too small, and a note it does not hold', async () => {
      const zero = await w.approved([payee(0n, 0xc3)], [0n], 503);
      /* RED WHEN a payment of nothing records a person paid. */
      await expect(
        w.call('payout', zero.runOf(0), ALICE, TOKEN_BYTES, 0n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/a payment of nothing/);
      const big = await w.approved([payee(5_000n, 0xc4)], [5_000n], 504);
      /* RED WHEN a note smaller than the payment is spent. */
      await expect(
        w.call('payout', big.runOf(0), ALICE, TOKEN_BYTES, 5_000n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/do not hold enough/);
      const other = bytes(0x42);
      const run = await w.approved(
        [{ details: toHex(V.payoutDetails(ALICE, other, 10n, bytes(0x40))), nonce: toHex(bytes(0xc5)) }],
        [10n],
        505
      );
      /* RED WHEN a note of another token pays. */
      await expect(w.call('payout', run.runOf(0), ALICE, other, 10n, bytes(0x40), noFurtherNote())).rejects.toThrow(
        /not a note of the token being paid/
      );
      const ok = await w.approved([payee(250n, 0xc6)], [250n], 506);
      w.priv = { ...w.priv, coin: { nonce: bytes(0x01), color: TOKEN_BYTES, value: 1_000n, mt_index: 0n } };
      /* RED WHEN a note outside the pool pays. */
      await expect(
        w.call('payout', ok.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/not in this vault's pool/);
    });

    it('THE AMOUNT AND TOKEN THE ACCOUNT CHECKS are the ones the vault sends: a payee approved at 250 cannot be paid 300', async () => {
      const run = await w.approved([payee(250n, 0xc7)], [250n], 507);
      /* RED WHEN the vault hands the account an amount other than the one it sends. */
      await expect(
        w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 300n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/that payee is not in the approved run/);
      expect(w.ledger.payments).toBe(0n);
    });

    it("A CHANGE'S LEAF NEVER SETTLES AS A PAYMENT: a split approved for this note cannot be paid out", async () => {
      const spent = w.nullifierOf(NOTE);
      const split = [{ details: toHex(V.splitDetails(w.self, spent, TOKEN_BYTES, 250n)), nonce: toHex(bytes(0xc8)) }];
      const run = await w.approved(split, [250n], 508);
      /* RED WHEN a change's details can be read as a payment's. */
      await expect(
        w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/that payee is not in the approved run/);
    });

    it('the same payee is paid once, whatever note is offered', async () => {
      const run = await w.approved([payee(250n, 0xc9)], [250n], 509);
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      const spent = w.nullifierOf(NOTE);
      w.priv = {
        ...w.priv,
        coin: {
          nonce: V.freshNonceOf(V.changeNonceTag(), SECRET, spent),
          color: TOKEN_BYTES,
          value: 750n,
          mt_index: 0n
        }
      };
      /* RED WHEN the account stops refusing a payee already paid. */
      await expect(
        w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/there is no open proposal with that id/);
      expect(w.ledger.payments).toBe(1n);
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'splitting a note: approved like any other change, its amount kept on chain under the secret [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let w: World;
    const MONEY = { color: TOKEN_BYTES, value: 1_000n };
    let NOTE: Coin;
    const splitLeaf = (amount: bigint, seed: number, note = NOTE) => ({
      details: toHex(V.splitDetails(w.self, w.nullifierOf(note), TOKEN_BYTES, amount)),
      nonce: toHex(bytes(seed))
    });
    const splitRun = async (amount: bigint, seed: number, note = NOTE) =>
      (await w.approved([splitLeaf(amount, seed, note)], [0n], 600 + seed)).runOf(0);

    beforeEach(async () => {
      w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
    });

    it('THE HEADLINE: two pieces that sum to the note, the amount recoverable with the secret, and no payment recorded or counted', async () => {
      const before = paidRecord(w);
      const changes = changeRecord(w);
      await w.call('splitNote', await splitRun(300n, 1), TOKEN_BYTES, 300n);
      const spent = w.nullifierOf(NOTE);
      const piece = { nonce: V.freshNonceOf(V.splitNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 300n };
      const rest = { nonce: V.freshNonceOf(V.restNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 700n };
      /* RED WHEN a piece's nonce or value is not the one worked out here, or the note is not taken out. */
      expect(w.notes()).toEqual([hex(w.held(piece)), hex(w.held(rest))].sort());
      /* RED WHEN the journal entry is not keyed by the spent note, or not masked by the secret. */
      expect(w.ledger.splitJournal.lookup(spent)).toEqual(V.maskedAmountOf(300n, V.splitMaskOf(SECRET, spent)));
      expect(w.ledger.splitJournal.lookup(spent)).not.toEqual(
        V.maskedAmountOf(300n, V.splitMaskOf(NEXT_SECRET, spent))
      );
      /* RED WHEN a split is recorded by the account as a payment, or counted as one, or its change is not marked as carried. */
      expect(paidRecord(w)).toEqual(before);
      expect(changeRecord(w)).toEqual([...changes, changeMarkOf(splitLeaf(300n, 1))].sort());
      expect(w.ledger.payments).toBe(0n);
    });

    it("the device recovers the piece's amount from the journal with the secret, and from nothing else", async () => {
      await w.call('splitNote', await splitRun(321n, 2), TOKEN_BYTES, 321n);
      const spent = w.nullifierOf(NOTE);
      const stored = w.ledger.splitJournal.lookup(spent);
      const recover = (secret: Uint8Array) => V.unmaskedAmountOf(stored, V.splitMaskOf(secret, spent));
      /* RED WHEN the mask is not lifted by subtraction with the secret, as a device does. */
      expect(recover(SECRET)).toBe(321n);
      expect(recover(NEXT_SECRET)).not.toBe(321n);
    });

    it('REFUSES a split with no approval, or with the approval for another note or another amount', async () => {
      /* RED WHEN a split stops asking the account: one signer's approval is not the bar. */
      const leaves = [
        { details: toHex(V.splitDetails(w.self, w.nullifierOf(NOTE), TOKEN_BYTES, 300n)), nonce: toHex(bytes(3)) }
      ];
      const alone = (await w.approved(leaves, [0n], 603, [A])).runOf(0);
      await expect(w.call('splitNote', alone, TOKEN_BYTES, 300n)).rejects.toThrow(/not enough approvals yet/);
      /* RED WHEN the approval stops binding the amount. */
      await expect(w.call('splitNote', await splitRun(300n, 4), TOKEN_BYTES, 299n)).rejects.toThrow(
        /that change is not in the approved run/
      );
      await w.deposit(MONEY, 0x78n);
      /* RED WHEN the approval stops binding the note, by its nullifier. */
      await expect(w.call('splitNote', await splitRun(300n, 5, NOTE), TOKEN_BYTES, 300n)).rejects.toThrow(
        /that change is not in the approved run/
      );
    });

    it('REFUSES the same approved split twice: its run is closed, and the note is gone before any journal is read', async () => {
      const run = await splitRun(300n, 6);
      await w.call('splitNote', run, TOKEN_BYTES, 300n);
      const spent = w.nullifierOf(NOTE);
      const journal = w.ledger.splitJournal.lookup(spent);
      /* RED WHEN a run of one change stays open once its change is used. */
      await expect(w.call('splitNote', run, TOKEN_BYTES, 300n)).rejects.toThrow(
        /there is no open proposal with that id/
      );
      /* A second run approving the same split. RED WHEN a spent note's split can be made again: the note is out of the pool,
       * so the split is refused and the first piece's amount kept. */
      await expect(w.call('splitNote', await splitRun(300n, 7), TOKEN_BYTES, 300n)).rejects.toThrow(
        /not in this vault's pool/
      );
      expect(w.ledger.splitJournal.lookup(spent)).toEqual(journal);
    });

    it('REFUSES a note of another token, and a note the device invents, however well-formed', async () => {
      /* RED WHEN a split takes a note of a token other than the one named. */
      await expect(w.call('splitNote', await splitRun(300n, 10), bytes(0x42), 300n)).rejects.toThrow(
        /not a note of the token being split/
      );
      const invented: Coin = { nonce: bytes(0x01), color: TOKEN_BYTES, value: 1_000n };
      const leaves = [
        { details: toHex(V.splitDetails(w.self, w.nullifierOf(invented), TOKEN_BYTES, 300n)), nonce: toHex(bytes(11)) }
      ];
      const run = (await w.approved(leaves, [0n], 611)).runOf(0);
      w.priv = { ...w.priv, coin: { ...invented, mt_index: 0n } };
      /* RED WHEN a split spends a note the pool does not hold. */
      await expect(w.call('splitNote', run, TOKEN_BYTES, 300n)).rejects.toThrow(/not in this vault's pool/);
    });

    it("A SPLIT UNDER THE BRAKE LANDS, BUT LEAVES ITS RUN NOT PAYING, AND THE RUN'S PAYMENT IS STILL REFUSED", async () => {
      const spent = w.nullifierOf(NOTE);
      const leaves = [
        { details: toHex(V.splitDetails(w.self, spent, TOKEN_BYTES, 300n)), nonce: toHex(bytes(0xd1)) },
        { details: toHex(V.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40))), nonce: toHex(bytes(0xd2)) }
      ];
      const run = await w.approved(leaves, [0n, 250n], 621);
      await w.sim.as(A).pullBrake(w.self, BigInt(NOW + 3_600));
      /* RED WHEN a split is paused by the brake: it moves no money out of the vault. */
      await w.call('splitNote', run.runOf(0), TOKEN_BYTES, 300n);
      /* RED WHEN a split marks its run as paying, so the run's payments would pass the brake. */
      expect(w.sim.ledger.paying.member(run.id)).toBe(false);
      const piece = { nonce: V.freshNonceOf(V.splitNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 300n };
      w.priv = { ...w.priv, coin: { ...piece, mt_index: 0n } };
      /* RED WHEN the run's payment goes through the brake after its split. */
      await expect(
        w.call('payout', run.runOf(1), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/the brake is on, so a run that has not begun paying waits/);
    });

    it('splits a piece again, so a pool can be cut down one note at a time', async () => {
      await w.call('splitNote', await splitRun(600n, 12), TOKEN_BYTES, 600n);
      const spent = w.nullifierOf(NOTE);
      const piece: Coin = { nonce: V.freshNonceOf(V.splitNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 600n };
      w.priv = { ...w.priv, coin: { ...piece, mt_index: 0n } };
      await w.call('splitNote', await splitRun(100n, 13, piece), TOKEN_BYTES, 100n);
      /* RED WHEN a piece a split made cannot itself be split: it would not be a note this vault holds. */
      expect(w.notes().length).toBe(3);
    });

    it('REFUSES a split of nothing, a split of the whole note, and a device holding another secret', async () => {
      /* RED WHEN a zero piece is cut. */
      await expect(w.call('splitNote', await splitRun(0n, 7), TOKEN_BYTES, 0n)).rejects.toThrow(
        /a split has to cut a piece/
      );
      /* RED WHEN a split may take the whole note. */
      await expect(w.call('splitNote', await splitRun(1_000n, 8), TOKEN_BYTES, 1_000n)).rejects.toThrow(
        /a split has to leave something behind/
      );
      w.priv = { ...w.priv, secret: NEXT_SECRET };
      /* RED WHEN the journal can be masked under a secret that is not the vault's. */
      await expect(w.call('splitNote', await splitRun(300n, 9), TOKEN_BYTES, 300n)).rejects.toThrow(
        /that is not this vault's current nonce secret/
      );
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'paying in public money: through the same payment step [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /* This simulator keeps no public balance for a contract, so every public payment is refused here after the account
     * approves it: only the approval half is pinned. */
    it('REFUSES a public payment it cannot cover, after the account has approved the payee', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      const details = V.unshieldedPayoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40));
      const run = await w.approved([{ details: toHex(details), nonce: toHex(bytes(0xd1)) }], [250n], 701);
      /* RED WHEN the vault stops asking the chain for its balance before it sends. */
      await expect(w.call('payoutUnshielded', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40))).rejects.toThrow(
        /does not hold enough of that token/
      );
      expect(w.ledger.payments).toBe(0n);
    });

    it('A PRIVATE LEAF NEVER SETTLES IN PUBLIC MONEY: refused by the account before any balance is read', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      const details = V.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40));
      const run = await w.approved([{ details: toHex(details), nonce: toHex(bytes(0xd2)) }], [250n], 702);
      /* RED WHEN public money takes a private payment's details. */
      await expect(w.call('payoutUnshielded', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40))).rejects.toThrow(
        /that payee is not in the approved run/
      );
    });
  }
);

/* ------------------------------------------------------------------ */

/** Retires `w` through the vault, under a retire round raised by A and approved by B. */
const retired = async (w: World, seed: number) => {
  const c: Change = change(0n, seed);
  const payload = retirePayloadOf(w.self);
  await w.sim.as(w.sim.applying(A, c)).propose(payload);
  const id = w.sim.proposalId(payload, c.salt);
  await w.sim.as(w.sim.applying(B, c)).approve(id);
  await w.call('retire', id, c.salt);
};

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'retiring: whatever the vault holds, marked first, called by the vault itself [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    const OTHER = bytes(0x9c);
    const MONEY = { color: TOKEN_BYTES, value: 1_000n };
    let NOTE: Coin;
    const OTHER_MONEY = { color: OTHER, value: 400n };

    it('A VAULT NEVER STARTED is retired, and mints and sends nothing', async () => {
      const w = await World.make();
      await retired(w, 801);
      /* RED WHEN `retire` stops marking the vault. */
      expect(w.ledger.retired).toBe(true);
      /* RED WHEN the account's half is not reached. */
      expect(w.sim.adopted(w.self)).toBe(false);
      expect(w.sim.ledger.retiredAt.member(w.self)).toBe(true);
      /* RED WHEN a retirement mints a token or sends one to the account. */
      expect(mints(w)).toEqual([]);
      expect(unshieldedSent(w)).toEqual([]);
    });

    it('A FUNDED VAULT IS RETIRED, AND TAKES NO DEPOSIT FROM THEN ON, EVEN ADOPTED AGAIN', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
      await retired(w, 802);
      /* RED WHEN retiring needs an empty vault again, or takes what it holds. */
      expect(w.notes()).toEqual([hex(w.held(NOTE))]);
      /* RED WHEN `deposit` stops refusing a retired vault, or reads the account rather than its own mark. */
      await expect(w.call('deposit', ...aDepositInto(w.state, OTHER_MONEY, 0x78n).args)).rejects.toThrow(
        /this vault has been retired, so it takes no more money/
      );
      /* RED WHEN `depositUnshielded` stops refusing the same. */
      await expect(w.call('depositUnshielded', TOKEN_BYTES, 5n)).rejects.toThrow(
        /this vault has been retired, so it takes no more money/
      );
      await w.sim.adoptVault(w.self, [A, B], 803);
      expect(w.sim.adopted(w.self)).toBe(true);
      /* RED WHEN adopting it again clears the mark. */
      await expect(w.call('deposit', ...aDepositInto(w.state, OTHER_MONEY, 0x78n).args)).rejects.toThrow(
        /this vault has been retired/
      );
      await expect(w.call('depositUnshielded', TOKEN_BYTES, 5n)).rejects.toThrow(/this vault has been retired/);
      expect(w.notes()).toEqual([hex(w.held(NOTE))]);
    });

    it('A FUNDED RETIRED VAULT IS GIVEN A NEW SECRET, as after a removal, and pays out under it', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
      await retired(w, 808);
      /* RED WHEN the account or the vault refuses a secret change for a retired vault: its money would outlive every reader. */
      const next = await w.setSecret(NEXT_SECRET, [copyFor(2)], 809);
      expect(w.ledger.nonceCommitment).toEqual(next.commitment);
      const run = await w.approved(
        [{ details: toHex(V.payoutDetails(ALICE, TOKEN_BYTES, 1_000n, bytes(0x44))), nonce: toHex(bytes(0xe4)) }],
        [1_000n],
        810
      );
      /* RED WHEN a retired vault cannot pay under the secret it was given after its retirement. */
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 1_000n, bytes(0x44), noFurtherNote());
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xe4)))).toBe(true);
      expect(w.notes()).toEqual([]);
    });

    it('A RETIRED VAULT SPLITS A NOTE, and both pieces stay in it', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
      await retired(w, 811);
      const spent = w.nullifierOf(NOTE);
      const run = await w.approved(
        [{ details: toHex(V.splitDetails(w.self, spent, TOKEN_BYTES, 300n)), nonce: toHex(bytes(0xe5)) }],
        [0n],
        812
      );
      /* RED WHEN a split is refused on a retired vault, or its pieces leave it. */
      await w.call('splitNote', run.runOf(0), TOKEN_BYTES, 300n);
      const piece = { nonce: V.freshNonceOf(V.splitNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 300n };
      const rest = { nonce: V.freshNonceOf(V.restNonceTag(), SECRET, spent), color: TOKEN_BYTES, value: 700n };
      expect(w.notes()).toEqual([hex(w.held(piece)), hex(w.held(rest))].sort());
    });

    it('A RETIRED VAULT HOLDING TWO COLOURS OF NOTES AND PUBLIC MONEY PAYS EACH OUT, never adopted again', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
      await w.deposit(OTHER_MONEY, 0x78n);
      await retired(w, 804);
      expect(w.sim.adopted(w.self)).toBe(false);
      /* The second colour, its note the one the witness holds. */
      const other = await w.approved(
        [{ details: toHex(V.payoutDetails(ALICE, OTHER, 400n, bytes(0x41))), nonce: toHex(bytes(0xe1)) }],
        [400n],
        805,
        [A, B],
        undefined,
        OTHER
      );
      /* RED WHEN the account's payment step refuses a vault it has retired. */
      await w.call('payout', other.runOf(0), ALICE, OTHER, 400n, bytes(0x41), noFurtherNote());
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xe1)))).toBe(true);
      /* The first colour. */
      w.priv = { ...w.priv, coin: { ...NOTE, mt_index: 0n } };
      const first = await w.approved(
        [{ details: toHex(V.payoutDetails(ALICE, TOKEN_BYTES, 1_000n, bytes(0x42))), nonce: toHex(bytes(0xe2)) }],
        [1_000n],
        806
      );
      await w.call('payout', first.runOf(0), ALICE, TOKEN_BYTES, 1_000n, bytes(0x42), noFurtherNote());
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xe2)))).toBe(true);
      expect(w.notes()).toEqual([]);
      expect(w.ledger.payments).toBe(2n);
      /* Public money: the account approves the payee of a retired vault, and the vault reaches its balance check, which
       this simulator cannot meet (it keeps no public balance; see "paying in public money" above). */
      const pub = await w.approved(
        [
          {
            details: toHex(V.unshieldedPayoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x43))),
            nonce: toHex(bytes(0xe3))
          }
        ],
        [250n],
        807
      );
      /* RED WHEN a public payment from a retired vault is refused before its balance is read. */
      await expect(w.call('payoutUnshielded', pub.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x43))).rejects.toThrow(
        /does not hold enough of that token/
      );
    });
  }
);

/* The company-wide and stricter-vault paths driven from a payment and a split, so a vault asking the account about
 * any vault but the run's own is caught where money moves. */
describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a company-wide run and a stricter vault, through a payment and a split [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    const MONEY = { color: TOKEN_BYTES, value: 1_000n };
    let NOTE: Coin;
    const payee = (amount: bigint) => V.payoutDetails(ALICE, TOKEN_BYTES, amount, bytes(0x40));
    /** A started vault holding NOTE, of a company of three whose bar is two. */
    const started = async (): Promise<World> => {
      const w = await World.make([A, B, C], 2n);
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x77n);
      return w;
    };
    /** The vault's own bar, set by the company. */
    const setBar = async (w: World, to: bigint, seed: number) => {
      const tc = change(0n, seed);
      const bar = P.setVaultThresholdPayload(w.self, to);
      await w.sim.as(w.sim.applying(A, tc)).propose(bar);
      const bid = w.sim.proposalId(bar, tc.salt);
      await w.sim.as(B).approve(bid);
      await w.sim.as(w.sim.applying(A, tc)).setVaultThreshold(w.self, to, bid);
    };
    /** One leaf, bound to this vault, on a company-wide run. */
    const companyWide = (w: World, details: Uint8Array, amount: bigint, seed: number, approvers = [A, B]) =>
      w.approved(
        [{ details: toHex(P.companyWideDetailsOf(details, w.self)), nonce: toHex(bytes(seed)) }],
        [amount],
        900 + seed,
        approvers,
        P.companyWide()
      );
    const splitOf = (w: World, amount: bigint) => V.splitDetails(w.self, w.nullifierOf(NOTE), TOKEN_BYTES, amount);

    it('A COMPANY-WIDE RUN PAYS FROM A VAULT WITH NO BAR OF ITS OWN, and records the payment once', async () => {
      const w = await started();
      const run = await companyWide(w, payee(250n), 250n, 0xd1);
      await w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      /* RED WHEN the vault stops paying a leaf the company approved for it on a company-wide run. */
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xd1)))).toBe(true);
      expect(w.ledger.payments).toBe(1n);
    });

    it('A COMPANY-WIDE RUN SPLITS A NOTE OF A VAULT WITH NO BAR OF ITS OWN, and records no payment', async () => {
      const w = await started();
      const before = paidRecord(w);
      const changes = changeRecord(w);
      const run = await companyWide(w, splitOf(w, 300n), 0n, 0xd2);
      await w.call('splitNote', run.runOf(0), TOKEN_BYTES, 300n);
      /* RED WHEN a split on a company-wide run is refused, or recorded as a payment. */
      expect(w.ledger.splitJournal.member(w.nullifierOf(NOTE))).toBe(true);
      const leaf = { details: toHex(P.companyWideDetailsOf(splitOf(w, 300n), w.self)), nonce: toHex(bytes(0xd2)) };
      expect(paidRecord(w)).toEqual(before);
      expect(changeRecord(w)).toEqual([...changes, changeMarkOf(leaf)].sort());
    });

    it('A VAULT STRICTER THAN THE COMPANY REFUSES A COMPANY-WIDE PAYMENT AND SPLIT, and pays on a run of its own at its own bar', async () => {
      const w = await started();
      await setBar(w, 3n, 0xd3);
      const pay = await companyWide(w, payee(250n), 250n, 0xd4);
      /* RED WHEN the payment step stops comparing the paying vault's own bar with the company's. */
      await expect(
        w.call('payout', pay.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/needs more approvals than the company's threshold; raise this on a run of its own/);
      const split = await companyWide(w, splitOf(w, 300n), 0n, 0xd5);
      /* RED WHEN the change step stops comparing it on a split. */
      await expect(w.call('splitNote', split.runOf(0), TOKEN_BYTES, 300n)).rejects.toThrow(
        /needs more approvals than the company's threshold; raise this on a run of its own/
      );
      expect(w.notes()).toEqual([hex(w.held({ ...NOTE }))]);
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xd4)))).toBe(false);
      /* Its own run, approved by all three, pays. */
      const own = await w.approved([{ details: toHex(payee(250n)), nonce: toHex(bytes(0xd6)) }], [250n], 0xd6, [
        A,
        B,
        C
      ]);
      await w.call('payout', own.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote());
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xd6)))).toBe(true);
    });

    it("A RUN OF ITS OWN BELOW THE VAULT'S BAR, though at the company's, pays nothing, splits nothing and sets no secret", async () => {
      const w = await started();
      await setBar(w, 3n, 0xd7);
      const pay = await w.approved([{ details: toHex(payee(250n)), nonce: toHex(bytes(0xd8)) }], [250n], 0xd8, [A, B]);
      /* RED WHEN a vault's own run is held to the company's bar rather than the vault's. */
      await expect(
        w.call('payout', pay.runOf(0), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/not enough approvals yet/);
      const split = await w.approved([{ details: toHex(splitOf(w, 300n)), nonce: toHex(bytes(0xd9)) }], [0n], 0xd9, [
        A,
        B
      ]);
      await expect(w.call('splitNote', split.runOf(0), TOKEN_BYTES, 300n)).rejects.toThrow(/not enough approvals yet/);
      /* RED WHEN: a refused payment or split leaves anything behind: the note spent, a payment recorded, a journal entry. */
      expect(w.notes()).toEqual([hex(w.held(NOTE))]);
      expect(w.sim.ledger.movements.member(P.paidOnceOf(bytes(0xd8)))).toBe(false);
      expect(w.ledger.splitJournal.member(w.nullifierOf(NOTE))).toBe(false);
      /* Its own run at its own bar splits. */
      const ownSplit = await w.approved([{ details: toHex(splitOf(w, 300n)), nonce: toHex(bytes(0xdb)) }], [0n], 0xdb, [
        A,
        B,
        C
      ]);
      await w.call('splitNote', ownSplit.runOf(0), TOKEN_BYTES, 300n);
      expect(w.ledger.splitJournal.member(w.nullifierOf(NOTE))).toBe(true);
      const commitment = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const tree = treeOf(commitment, [copyFor(2)]);
      const previous = w.ledger.nonceCommitment;
      const secret = await w.approved(secretLeaf(w.self, previous, commitment, tree, 0xda), [0n], 0xda, [A, B]);
      await expect(
        w.call(
          'setNonceSecret',
          secret.runOf(0),
          previous,
          commitment,
          tree.root,
          tree.count,
          tree.edge,
          NEXT_SECRET,
          SECRET
        )
      ).rejects.toThrow(/not enough approvals yet/);
      expect(w.ledger.nonceCommitment).toEqual(previous);
    });
  }
);
