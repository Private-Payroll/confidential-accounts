/** A vault's start, its nonce secrets and its sealed copies, with its account in the same call: every refusal. */
import { CompactTypeBytes, CompactTypeMerkleTreeDigest } from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { toHex } from 'vaults-core/core/crypto.js';
import { depositReferenceOf } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { describe, expect, it } from 'vitest';

import { pureCircuits as P } from '../managed/contract/index.js';
import { pureCircuits as V } from '../managed-vault/contract/index.js';
import {
  A,
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  B,
  bytes,
  C,
  changeMarkOf,
  changeRecord,
  type Coin,
  type Copy,
  copyFor,
  hex,
  mints,
  NEXT_SECRET,
  NO_EDGE,
  NOW,
  paidRecord,
  placedTree,
  SECRET,
  secretLeaf,
  secretOf,
  TOKEN_BYTES,
  treeOf,
  unshieldedSent,
  World,
  ZERO
} from './a-vault-with-its-account.js';
import { change } from './simulator.js';

/* A deposit's reference; the deposits here are refused before it is read, or carry none. */
const REFERENCE = depositReferenceOf();

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'no money before the account adopts the vault and approves its first secret [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it('REFUSES a private and a public deposit while the vault has no secret', async () => {
      const w = await World.make();
      /* RED WHEN `deposit` stops asking whether the vault has started. */
      await expect(
        w.call('deposit', { nonce: bytes(0x77), color: TOKEN_BYTES, value: 1_000n }, 0x77n, REFERENCE)
      ).rejects.toThrow(/this vault takes no money yet/);
      /* RED WHEN `depositUnshielded` stops asking the same. */
      await expect(w.call('depositUnshielded', TOKEN_BYTES, 5n)).rejects.toThrow(/this vault takes no money yet/);
    });

    it('A VAULT THE ACCOUNT HAS NOT ADOPTED cannot be given its first secret, so it can never take money', async () => {
      const w = await World.make([A, B], 2n, false);
      /* RED WHEN the account's change step stops requiring an adopted vault. */
      await expect(w.setSecret(SECRET)).rejects.toThrow(/not a vault this company holds/);
      expect(w.ledger.nonceCommitment).toEqual(ZERO);
    });

    it('takes any token, once started, and refuses a deposit of nothing', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      await w.deposit({ color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      await w.deposit({ color: bytes(0x42), value: 3n }, 0x78n);
      expect(w.notes().length).toBe(2);
      /* RED WHEN a deposit of nothing is accepted into the pool. */
      await expect(
        w.call('deposit', { nonce: bytes(0x79), color: TOKEN_BYTES, value: 0n }, 0x79n, REFERENCE)
      ).rejects.toThrow(/a deposit of nothing/);
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'the nonce secret: approved, chained, never zero or repeated, and recorded as no payment [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it("THE HEADLINE: a secret run sets the commitment and changes neither the account's record of payments nor the vault's payments counter", async () => {
      const w = await World.make();
      const before = paidRecord(w);
      const { commitment, leaf } = await w.setSecret(SECRET);
      /* RED WHEN `setNonceSecret` stops writing the commitment. */
      expect(w.ledger.nonceCommitment).toEqual(commitment);
      /* RED WHEN a secret run is recorded by the account as a payment, or its change is not marked as carried. */
      expect(paidRecord(w)).toEqual(before);
      expect(changeRecord(w)).toEqual([changeMarkOf(leaf)]);
      /* RED WHEN a secret run adds one to the payments counter. */
      expect(w.ledger.payments).toBe(0n);
    });

    it('mints and sends nothing: the account knows the vault made the call', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const tree = treeOf(commitment, [copyFor(1)]);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, 9), [0n], 409);
      await w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, SECRET, ZERO);
      /* RED WHEN a secret run mints a token or sends one to the account. */
      expect(mints(w)).toEqual([]);
      expect(unshieldedSent(w)).toEqual([]);
    });

    it('REFUSES a commitment of zero, the commitment it already has, and a run that replaces another secret', async () => {
      const w = await World.make();
      const { commitment } = await w.setSecret(SECRET);
      /* RED WHEN a zero commitment is accepted, which would leave the vault with no secret. */
      const zeroLeaf = [
        { details: toHex(V.secretRunDetails(w.self, commitment, ZERO, { field: 1n }, 1n)), nonce: toHex(bytes(3)) }
      ];
      const zr = await w.approved(zeroLeaf, [0n], 403);
      await expect(
        w.call('setNonceSecret', zr.runOf(0), commitment, ZERO, { field: 1n }, 1n, NO_EDGE, SECRET, SECRET)
      ).rejects.toThrow(/a secret's commitment of zero/);
      /* RED WHEN the commitment it already has is accepted again. */
      const sameLeaf = [
        {
          details: toHex(V.secretRunDetails(w.self, commitment, commitment, { field: 1n }, 1n)),
          nonce: toHex(bytes(4))
        }
      ];
      const sr = await w.approved(sameLeaf, [0n], 404);
      await expect(
        w.call('setNonceSecret', sr.runOf(0), commitment, commitment, { field: 1n }, 1n, NO_EDGE, SECRET, SECRET)
      ).rejects.toThrow(/that is the secret this vault already has/);
      /* RED WHEN a run naming a secret the vault no longer holds can roll it back. */
      const other = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const staleLeaf = [
        { details: toHex(V.secretRunDetails(w.self, other, bytes(7), { field: 1n }, 1n)), nonce: toHex(bytes(5)) }
      ];
      const st = await w.approved(staleLeaf, [0n], 405);
      await expect(
        w.call('setNonceSecret', st.runOf(0), other, bytes(7), { field: 1n }, 1n, NO_EDGE, SECRET, SECRET)
      ).rejects.toThrow(/replaces a secret this vault no longer holds/);
    });

    it('REFUSES the same approved run twice: the chain has moved on', async () => {
      const w = await World.make();
      const { commitment, tree, run } = await w.setSecret(SECRET);
      /* RED WHEN the commitment is not chained to the one it replaces. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, SECRET, ZERO)
      ).rejects.toThrow(/replaces a secret this vault no longer holds/);
    });

    it('REFUSES a secret with no sealed copy, more copies than the tree holds, and one whose run did not approve this commitment', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const { root, edge } = treeOf(commitment, [copyFor(1)]);
      const none = await w.approved(secretLeaf(w.self, ZERO, commitment, { root, count: 0n }, 6), [0n], 406);
      /* RED WHEN a secret nobody can open is accepted: a count of zero would open the vault with no copy written. */
      await expect(
        w.call('setNonceSecret', none.runOf(0), ZERO, commitment, root, 0n, NO_EDGE, SECRET, ZERO)
      ).rejects.toThrow(/a secret with no sealed copy/);
      const many = await w.approved(secretLeaf(w.self, ZERO, commitment, { root, count: 1025n }, 7), [0n], 407);
      /* RED WHEN a count past the tree's 1024 places is accepted: the vault could never be opened to money. */
      await expect(
        w.call('setNonceSecret', many.runOf(0), ZERO, commitment, root, 1025n, NO_EDGE, SECRET, ZERO)
      ).rejects.toThrow(/holds at most 1024/);
      const one = await w.approved(secretLeaf(w.self, ZERO, commitment, { root, count: 1n }, 8), [0n], 408);
      /* RED WHEN the run's leaf stops binding the commitment: another one, on the same approval. */
      await expect(
        w.call(
          'setNonceSecret',
          one.runOf(0),
          ZERO,
          V.secretCommitmentOf(w.self, NEXT_SECRET),
          root,
          1n,
          edge,
          NEXT_SECRET,
          ZERO
        )
      ).rejects.toThrow(/that change is not in the approved run/);
    });

    it('THE RUN BINDS THE COMMITMENT, THE ROOT OF THE COPIES AND THEIR COUNT EACH ON ITS OWN: none can be swapped on the same approval', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const tree = treeOf(commitment, [copyFor(1), copyFor(2)]);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, 12), [0n], 412);
      const other = V.secretCommitmentOf(w.self, NEXT_SECRET);
      /* RED WHEN the leaf stops binding the commitment: anyone could set a secret only they know, on the signers' approval. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, other, tree.root, tree.count, tree.edge, NEXT_SECRET, ZERO)
      ).rejects.toThrow(/that change is not in the approved run/);
      /* RED WHEN the leaf stops binding the root: anyone could swap in copies the signers never approved. */
      const swapped = treeOf(commitment, [copyFor(3), copyFor(4)]);
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          ZERO,
          commitment,
          swapped.root,
          swapped.count,
          swapped.edge,
          SECRET,
          ZERO
        )
      ).rejects.toThrow(/that change is not in the approved run/);
      /* RED WHEN the leaf stops binding the count. A smaller count, or an odd one past the copies, is refused before the
       * leaf is read, so the swap is four for two: its edge shows only that nothing lies past place four. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          ZERO,
          commitment,
          tree.root,
          4n,
          placedTree(commitment, [copyFor(1), copyFor(2)]).path(4),
          SECRET,
          ZERO
        )
      ).rejects.toThrow(/that change is not in the approved run/);
      /* The control: the approved commitment, root and count are accepted. */
      await w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, SECRET, ZERO);
      expect(w.ledger.nonceCommitment).toEqual(commitment);
    });

    it("REFUSES A SECRET THAT WAS THIS VAULT'S BEFORE: A, then B, then A again", async () => {
      const w = await World.make();
      const first = await w.setSecret(SECRET);
      await w.setSecret(NEXT_SECRET, [copyFor(2)], 441);
      const again = treeOf(first.commitment, [copyFor(3)]);
      const run = await w.approved(
        secretLeaf(w.self, w.ledger.nonceCommitment, first.commitment, again, 13),
        [0n],
        442
      );
      /* RED WHEN an earlier secret can be set again: the run that replaced it could then be replayed, and its copies rewritten. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          w.ledger.nonceCommitment,
          first.commitment,
          again.root,
          again.count,
          again.edge,
          SECRET,
          NEXT_SECRET
        )
      ).rejects.toThrow(/a secret is never set twice/);
    });

    it('A SECRET RUN UNDER THE BRAKE LANDS, BUT LEAVES ITS RUN NOT PAYING, AND A PAYMENT UNDER IT IS STILL REFUSED', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      await w.deposit({ color: TOKEN_BYTES, value: 1_000n }, 0x77n);
      const commitment = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const copy = copyFor(2);
      const tree = treeOf(commitment, [copy]);
      const previous = w.ledger.nonceCommitment;
      const payee = {
        details: toHex(V.payoutDetails(ALICE, TOKEN_BYTES, 250n, bytes(0x40))),
        nonce: toHex(bytes(0xd3))
      };
      const run = await w.approved([...secretLeaf(w.self, previous, commitment, tree, 23), payee], [0n, 250n], 453);
      await w.sim.as(A).pullBrake(w.self, BigInt(NOW + 3_600));
      /* RED WHEN a secret run is paused by the brake: it moves no money out of the vault. */
      await w.call(
        'setNonceSecret',
        run.runOf(0),
        previous,
        commitment,
        tree.root,
        tree.count,
        tree.edge,
        NEXT_SECRET,
        SECRET
      );
      await w.call('writeSecretCopy', commitment, copy.reader, copy.parts, tree.paths[0]!);
      w.priv = { ...w.priv, secret: NEXT_SECRET };
      /* RED WHEN a secret run marks its run as paying, so the run's payments would pass the brake. */
      expect(w.sim.ledger.paying.member(run.id)).toBe(false);
      /* RED WHEN a payment under the secret run goes through the brake after its secret was set. */
      await expect(
        w.call('payout', run.runOf(1), ALICE, TOKEN_BYTES, 250n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/the brake is on, so a run that has not begun paying waits/);
    });

    it("A RUN BELOW THE COMPANY'S BAR cannot set its secret", async () => {
      const w = await World.make([A, B, C], 3n);
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const tree = treeOf(commitment, [copyFor(1)]);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, 8), [0n], 408, [A, B]);
      /* The company's bar is three here, and two approved; a vault's own bar above the company's is held below, in the last describe. */
      /* RED WHEN the secret is set on fewer approvals than a payment from this vault needs. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, SECRET, ZERO)
      ).rejects.toThrow(/not enough approvals yet/);
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'the sealed copies: one approved root, each copy written on its own, and no money until the count is in [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    /** The vault with a secret run approved and set over `copies`, and no copy written yet. */
    const setButUnwritten = async (copies: Copy[], seed: number) => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const tree = treeOf(commitment, copies);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, seed % 256), [0n], seed);
      await w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, SECRET, ZERO);
      return { w, commitment, tree };
    };
    const left = (w: World, commitment: Uint8Array) => w.ledger.copiesLeft.lookup(commitment);

    it("writes every signer's copy where that signer finds it, for one, three and twelve signers", async () => {
      for (const n of [1, 3, 12]) {
        const w = await World.make();
        const copies = Array.from({ length: n }, (_, i) => copyFor(i + 1));
        const { commitment, tree } = await w.setSecret(SECRET, copies, 410 + n);
        /* RED WHEN the count approved is not the number of copies given. */
        expect(tree.count).toBe(BigInt(n));
        copies.forEach((copy, place) => {
          /* RED WHEN a copy is written under another key, or not written. */
          expect(w.ledger.copies.lookup(V.copyKeyOf(commitment, copy.reader, BigInt(place)))).toEqual(copy.parts);
        });
        /* RED WHEN the count is not run down to zero once every copy is written. */
        expect(left(w, commitment)).toBe(0n);
        /* RED WHEN the last copy does not mark this secret's copies as all written. */
        expect(w.ledger.copiesWritten).toEqual(commitment);
      }
    });

    it('EACH COPY IS ONE ENTRY, WHOLE, UNDER THE EXPORTED KEY', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const copies = [copyFor(1), copyFor(2)];
      const before = w.ledger.copies.size();
      await w.setSecret(SECRET, copies, 429);
      /* RED WHEN a copy is split over several entries, or two copies share a key. */
      expect(w.ledger.copies.size() - before).toBe(2n);
      copies.forEach((copy, place) =>
        expect(w.ledger.copies.lookup(V.copyKeyOf(commitment, copy.reader, BigInt(place)))).toEqual(copy.parts)
      );
    });

    it('REFUSES a copy not under the approved root: forged parts, another reader, another secret, a path to another place', async () => {
      const copies = [copyFor(1), copyFor(2), copyFor(3)];
      const { w, commitment, tree } = await setButUnwritten(copies, 420);
      const before = left(w, commitment);
      const forged = { reader: copies[0]!.reader, parts: copyFor(9).parts };
      /* RED WHEN a copy is written that the signers did not approve: anyone could hand a signer a copy that opens nothing. */
      await expect(w.call('writeSecretCopy', commitment, forged.reader, forged.parts, tree.paths[0]!)).rejects.toThrow(
        /not one the signers approved/
      );
      /* RED WHEN the reader is not bound into the leaf. */
      await expect(
        w.call('writeSecretCopy', commitment, bytes(0x7f), copies[0]!.parts, tree.paths[0]!)
      ).rejects.toThrow(/not one the signers approved/);
      /* RED WHEN a copy's path is not checked against its leaf: copy 0 walked to copy 1's place. */
      await expect(
        w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[1]!)
      ).rejects.toThrow(/not one the signers approved/);
      /* RED WHEN a copy can be written for a secret no run approved. */
      await expect(
        w.call('writeSecretCopy', bytes(0x99), copies[0]!.reader, copies[0]!.parts, tree.paths[0]!)
      ).rejects.toThrow(/no approved list of sealed copies/);
      /* RED WHEN the commitment is not bound into the leaf: the same copy under another secret's root. */
      const other = V.secretCommitmentOf(w.self, NEXT_SECRET);
      await expect(
        w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, treeOf(other, copies).paths[0]!)
      ).rejects.toThrow(/not one the signers approved/);
      /* RED WHEN a step's direction is not bound into the root: copy 2's own path with its first step turned. A place past
       * the count holds a zero leaf, which no copy's leaf equals. */
      const past = {
        ...tree.paths[2]!,
        path: tree.paths[2]!.path.map((s, l) => (l === 0 ? { ...s, goes_left: false } : s))
      };
      await expect(w.call('writeSecretCopy', commitment, copies[2]!.reader, copies[2]!.parts, past)).rejects.toThrow(
        /not one the signers approved/
      );
      /* RED WHEN a refused copy is counted. */
      expect(left(w, commitment)).toBe(before);
      expect(before).not.toBe(0n);
    });

    it('REFUSES THE SAME COPY TWICE, and a second write counts nothing', async () => {
      const copies = [copyFor(1), copyFor(2)];
      const { w, commitment, tree } = await setButUnwritten(copies, 421);
      await w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[0]!);
      /* RED WHEN the same copy can be written twice: two writes of one copy would open the vault with another missing. */
      await expect(
        w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[0]!)
      ).rejects.toThrow(/that sealed copy is already written/);
      await expect(
        w.call('deposit', { nonce: bytes(0x61), color: TOKEN_BYTES, value: 10n }, 0x61n, REFERENCE)
      ).rejects.toThrow(/not every signer's sealed copy/);
      await w.call('writeSecretCopy', commitment, copies[1]!.reader, copies[1]!.parts, tree.paths[1]!);
      /* RED WHEN a finished tree takes another copy: every place is written once, and none past the count holds one. */
      await expect(
        w.call('writeSecretCopy', commitment, copies[1]!.reader, copies[1]!.parts, tree.paths[1]!)
      ).rejects.toThrow(/that sealed copy is already written/);
      expect(left(w, commitment)).toBe(0n);
    });

    it('A BAD ENTRY BLOCKS ONLY ITSELF: copies are written in any order, and one listed twice for a reader holds up nobody', async () => {
      /* The second and third entries are one reader twice, with different parts: a device's mistake the signers approved. */
      const copies = [copyFor(1), copyFor(2), { ...copyFor(2), parts: copyFor(5).parts }, copyFor(4)];
      const { w, commitment, tree } = await setButUnwritten(copies, 422);
      /* RED WHEN copies must be written in the order approved, as a chain: the last first. */
      await w.call('writeSecretCopy', commitment, copies[3]!.reader, copies[3]!.parts, tree.paths[3]!);
      /* A bad entry nobody can write - forged parts - is refused, and nothing else is touched. */
      await expect(
        w.call('writeSecretCopy', commitment, copies[0]!.reader, copyFor(9).parts, tree.paths[0]!)
      ).rejects.toThrow(/not one the signers approved/);
      await w.call('writeSecretCopy', commitment, copies[2]!.reader, copies[2]!.parts, tree.paths[2]!);
      /* RED WHEN one reader listed twice jams the other entry: copies are keyed by reader alone. */
      await w.call('writeSecretCopy', commitment, copies[1]!.reader, copies[1]!.parts, tree.paths[1]!);
      await w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[0]!);
      /* RED WHEN the second entry for a reader overwrites the first. */
      expect(w.ledger.copies.lookup(V.copyKeyOf(commitment, copies[1]!.reader, 1n))).toEqual(copies[1]!.parts);
      expect(w.ledger.copies.lookup(V.copyKeyOf(commitment, copies[2]!.reader, 2n))).toEqual(copies[2]!.parts);
      await w.deposit({ color: TOKEN_BYTES, value: 10n }, 0x61n);
      expect(w.notes()).toHaveLength(1);
    });

    it('NO MONEY MOVES UNTIL THE COUNT IS IN, and the last copy opens the vault', async () => {
      const copies = [copyFor(1), copyFor(2), copyFor(3)];
      const { w, commitment, tree } = await setButUnwritten(copies, 450);
      const coin: Coin = { nonce: bytes(0x61), color: TOKEN_BYTES, value: 10n };
      /* RED WHEN money is taken under a secret whose copies are not all written: a device lost now strands every coin made under it. */
      await expect(w.call('deposit', coin, 0x61n, REFERENCE)).rejects.toThrow(
        /not every signer's sealed copy of its secret is on the chain/
      );
      await expect(w.call('depositUnshielded', TOKEN_BYTES, 10n)).rejects.toThrow(/not every signer's sealed copy/);
      await w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[0]!);
      await w.call('writeSecretCopy', commitment, copies[2]!.reader, copies[2]!.parts, tree.paths[2]!);
      /* RED WHEN the vault opens before the count is reached: two of three is not every copy. */
      await expect(w.call('deposit', coin, 0x61n, REFERENCE)).rejects.toThrow(/not every signer's sealed copy/);
      await w.call('writeSecretCopy', commitment, copies[1]!.reader, copies[1]!.parts, tree.paths[1]!);
      /* RED WHEN the last copy does not open the vault to money. */
      await w.deposit(coin, 0x61n);
      expect(w.notes()).toHaveLength(1);
    });

    it("AN EARLIER SECRET'S COPIES FINISHED LATE DO NOT CLOSE THE VAULT AGAIN", async () => {
      const copies = [copyFor(1), copyFor(2)];
      const { w, commitment, tree } = await setButUnwritten(copies, 451);
      await w.call('writeSecretCopy', commitment, copies[0]!.reader, copies[0]!.parts, tree.paths[0]!);
      /* The company moves on to a new secret, and writes all of its copies. */
      await w.setSecret(NEXT_SECRET, [copyFor(3)], 452, commitment);
      await w.deposit({ color: TOKEN_BYTES, value: 10n }, 0x62n);
      /* Anyone may still finish the earlier tree. */
      await w.call('writeSecretCopy', commitment, copies[1]!.reader, copies[1]!.parts, tree.paths[1]!);
      /* RED WHEN finishing an earlier secret's copies marks the vault as waiting on it: anyone could stop its money. */
      await w.deposit({ color: TOKEN_BYTES, value: 10n }, 0x63n);
      expect(w.notes()).toHaveLength(2);
    });

    it("the product's tree refuses no copies, more than the tree holds, and a malformed copy, before anything is approved", () => {
      const commitment = V.secretCommitmentOf(bytes(1), SECRET);
      expect(() => treeOf(commitment, [])).toThrow(/no sealed copy/);
      expect(() =>
        treeOf(
          commitment,
          Array.from({ length: 1025 }, () => copyFor(1))
        )
      ).toThrow(/at most 1024/);
      expect(() => treeOf(commitment, [{ reader: bytes(1), parts: [bytes(1)] }])).toThrow(/37 cells of 32 bytes/);
    });
  }
);

/** What the vault keeps for the secret a later one replaced. */
const keptEarlier = (w: World, commitment: Uint8Array): Uint8Array => w.ledger.earlierSecrets.lookup(commitment);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'every earlier secret travels with the newest, so a signer seated later names every note [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    const THIRD_SECRET = secretOf(0x53);
    const MONEY = { color: TOKEN_BYTES, value: 1_000n };
    let NOTE: Coin;

    it('THE HEADLINE: a signer given only the newest secret opens the one before it and names a note made under it', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x71n);
      /* A note the vault makes under the first secret: a split's two pieces. */
      const spent = w.nullifierOf(NOTE);
      const run = await w.approved(
        [{ details: toHex(V.splitDetails(w.self, spent, TOKEN_BYTES, 300n)), nonce: toHex(bytes(0x72)) }],
        [0n],
        820
      );
      await w.call('splitNote', run.runOf(0), TOKEN_BYTES, 300n);
      /* The company changes its secret; the new copy goes to a signer seated since, who never held the first. */
      const next = await w.setSecret(NEXT_SECRET, [copyFor(9)], 821);
      /* That signer has the newest secret and the chain, and nothing else. */
      const earlier = V.earlierSecretOf(keptEarlier(w, next.commitment), NEXT_SECRET);
      /* RED WHEN the secret replaced is not kept, or not under the new secret's mask, or under another key. */
      expect(hex(earlier)).toBe(hex(SECRET));
      /* RED WHEN what is opened is not the secret the vault's notes were made under: the piece is named from it and found in the pool. */
      const piece: Coin = { nonce: V.freshNonceOf(V.splitNonceTag(), earlier, spent), color: TOKEN_BYTES, value: 300n };
      expect(w.notes()).toContain(hex(w.held(piece)));
    });

    it('walks back through every secret: from the third to the second to the first', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      const second = await w.setSecret(NEXT_SECRET, [copyFor(2)], 822);
      const third = await w.setSecret(THIRD_SECRET, [copyFor(3)], 823);
      const back1 = V.earlierSecretOf(keptEarlier(w, third.commitment), THIRD_SECRET);
      /* RED WHEN each secret does not carry the one it replaced. */
      expect(hex(back1)).toBe(hex(NEXT_SECRET));
      expect(V.secretCommitmentOf(w.self, back1)).toEqual(second.commitment);
      expect(hex(V.earlierSecretOf(keptEarlier(w, second.commitment), back1))).toBe(hex(SECRET));
    });

    it('a first secret carries nothing, and a signer who left, holding only earlier secrets, opens nothing newer', async () => {
      const w = await World.make();
      const first = await w.setSecret(SECRET);
      /* RED WHEN a first secret writes a link to a secret that never was. */
      expect(w.ledger.earlierSecrets.member(first.commitment)).toBe(false);
      const next = await w.setSecret(NEXT_SECRET, [copyFor(9)], 824);
      /* RED WHEN the mask is the earlier secret's, which a signer who left still holds. */
      expect(hex(V.earlierSecretOf(keptEarlier(w, next.commitment), SECRET))).not.toBe(hex(NEXT_SECRET));
      expect(hex(V.earlierSecretOf(keptEarlier(w, next.commitment), SECRET))).not.toBe(hex(SECRET));
    });

    it('REFUSES a caller who does not hold the secret the run sets, or the one it replaces: no later signer is left a key that opens nothing', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      const previous = w.ledger.nonceCommitment;
      const commitment = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const tree = treeOf(commitment, [copyFor(2)]);
      const run = await w.approved(secretLeaf(w.self, previous, commitment, tree, 0x25), [0n], 825);
      /* RED WHEN the secret set is not checked against the commitment the run approved: a removed signer holding the run could set it. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          previous,
          commitment,
          tree.root,
          tree.count,
          tree.edge,
          THIRD_SECRET,
          SECRET
        )
      ).rejects.toThrow(/does not hold the secret that run sets/);
      /* RED WHEN the earlier secret carried is not checked against the one replaced: the link would open nothing. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          previous,
          commitment,
          tree.root,
          tree.count,
          tree.edge,
          NEXT_SECRET,
          THIRD_SECRET
        )
      ).rejects.toThrow(/does not carry the last secret this vault took money under/);
      expect(w.ledger.nonceCommitment).toEqual(previous);
      /* The control. */
      await w.call(
        'setNonceSecret',
        run.runOf(0),
        previous,
        commitment,
        tree.root,
        tree.count,
        tree.edge,
        NEXT_SECRET,
        SECRET
      );
      expect(w.ledger.nonceCommitment).toEqual(commitment);
    });

    it('A SECRET WHOSE COPIES NEVER ALL REACHED THE CHAIN IS REPLACED WITHOUT BEING HELD, and the next carries the last secret that took money', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      NOTE = await w.deposit(MONEY, 0x71n);
      const opened = w.ledger.nonceCommitment;
      /* A rotation is approved and set, and every device that held the new secret is lost before its copies are all in. */
      const lost = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const lostTree = treeOf(lost, [copyFor(2), copyFor(3)]);
      const run = await w.approved(secretLeaf(w.self, opened, lost, lostTree, 0x27), [0n], 827);
      await w.call(
        'setNonceSecret',
        run.runOf(0),
        opened,
        lost,
        lostTree.root,
        lostTree.count,
        lostTree.edge,
        NEXT_SECRET,
        SECRET
      );
      await w.call('writeSecretCopy', lost, copyFor(2).reader, copyFor(2).parts, lostTree.paths[0]!);
      await expect(
        w.call('deposit', { nonce: bytes(0x7b), color: TOKEN_BYTES, value: 1n }, 0x7bn, REFERENCE)
      ).rejects.toThrow(/not every signer's sealed copy/);
      /* The signers who stay hold the first secret, not the lost one. */
      const commitment = V.secretCommitmentOf(w.self, THIRD_SECRET);
      const tree = treeOf(commitment, [copyFor(4)]);
      const again = await w.approved(secretLeaf(w.self, lost, commitment, tree, 0x28), [0n], 828);
      /* RED WHEN the carried secret is not the last one that took money: a lost secret would freeze every note made before it. */
      await expect(
        w.call(
          'setNonceSecret',
          again.runOf(0),
          lost,
          commitment,
          tree.root,
          tree.count,
          tree.edge,
          THIRD_SECRET,
          NEXT_SECRET
        )
      ).rejects.toThrow(/does not carry the last secret this vault took money under/);
      await w.call(
        'setNonceSecret',
        again.runOf(0),
        lost,
        commitment,
        tree.root,
        tree.count,
        tree.edge,
        THIRD_SECRET,
        SECRET
      );
      await w.call('writeSecretCopy', commitment, copyFor(4).reader, copyFor(4).parts, tree.paths[0]!);
      w.priv = { ...w.priv, secret: THIRD_SECRET };
      /* RED WHEN the link skips to the lost secret: the newest opens the one the notes were made under. */
      expect(hex(V.earlierSecretOf(keptEarlier(w, commitment), THIRD_SECRET))).toBe(hex(SECRET));
      expect(w.notes()).toContain(hex(w.held(NOTE)));
      /* And the vault takes money again under the new secret. */
      await w.deposit({ color: TOKEN_BYTES, value: 1n }, 0x7cn);
    });

    it('A COUNT LARGER THAN THE COPIES never opens the vault, and the next secret run replaces it', async () => {
      const w = await World.make();
      await w.setSecret(SECRET);
      const opened = w.ledger.nonceCommitment;
      const over = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const copies = [copyFor(2), copyFor(3)];
      const tree = treeOf(over, copies);
      /* Approved at four for a tree of two: nothing past place four, so the edge holds, and places two and three are never written. */
      const run = await w.approved(secretLeaf(w.self, opened, over, { root: tree.root, count: 4n }, 0x29), [0n], 829);
      await w.call(
        'setNonceSecret',
        run.runOf(0),
        opened,
        over,
        tree.root,
        4n,
        placedTree(over, copies).path(4),
        NEXT_SECRET,
        SECRET
      );
      for (let i = 0; i < 2; i++)
        await w.call('writeSecretCopy', over, copies[i]!.reader, copies[i]!.parts, tree.paths[i]!);
      /* RED WHEN a count above the copies opens the vault: it stays shut, failing closed. */
      await expect(
        w.call('deposit', { nonce: bytes(0x7d), color: TOKEN_BYTES, value: 1n }, 0x7dn, REFERENCE)
      ).rejects.toThrow(/not every signer's sealed copy/);
      await w.setSecret(THIRD_SECRET, [copyFor(4)], 830, over, SECRET);
      await w.deposit({ color: TOKEN_BYTES, value: 1n }, 0x7en);
      expect(hex(V.earlierSecretOf(keptEarlier(w, w.ledger.nonceCommitment), THIRD_SECRET))).toBe(hex(SECRET));
    });

    it('REFUSES a secret whose last byte is not zero: it could not be carried by the next', async () => {
      const w = await World.make();
      const whole = bytes(0x54);
      const commitment = V.secretCommitmentOf(w.self, whole);
      const tree = treeOf(commitment, [copyFor(1)]);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, 0x26), [0n], 826);
      /* RED WHEN a secret of thirty-two bytes is taken: a later secret would carry it with its last byte lost. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, whole, ZERO)
      ).rejects.toThrow(/ends in a zero byte/);
      expect(V.isNonceSecretShape(SECRET)).toBe(true);
      expect(V.isNonceSecretShape(whole)).toBe(false);
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'the count of copies: under a lasting key, tied to the tree, and kept after every copy is written [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it('REFUSES A COUNT SMALLER THAN THE COPIES THE TREE HOLDS: no vault opens with a copy missing', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const copies = [copyFor(1), copyFor(2), copyFor(3)];
      const tree = treeOf(commitment, copies);
      const run = await w.approved(
        secretLeaf(w.self, ZERO, commitment, { root: tree.root, count: 2n }, 0x30),
        [0n],
        830
      );
      /* RED WHEN the edge's own place is not checked empty: the third copy sits at place two. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          ZERO,
          commitment,
          tree.root,
          2n,
          placedTree(commitment, copies).path(2),
          SECRET,
          ZERO
        )
      ).rejects.toThrow(/holds a copy past its count/);
      /* RED WHEN the edge is not tied to the count: the path to place three shows nothing about place two. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          ZERO,
          commitment,
          tree.root,
          2n,
          placedTree(commitment, copies).path(3),
          SECRET,
          ZERO
        )
      ).rejects.toThrow(/holds a copy past its count/);
      expect(w.ledger.nonceCommitment).toEqual(ZERO);
    });

    it('REFUSES A COPY HIDDEN FURTHER RIGHT: every subtree to the right of the edge must be empty', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      /* Copies at places zero and one, and a third at place five, which a count of two would leave unwritten. */
      const tree = placedTree(commitment, [copyFor(1), copyFor(2), undefined, undefined, undefined, copyFor(3)]);
      const run = await w.approved(
        secretLeaf(w.self, ZERO, commitment, { root: tree.root, count: 2n }, 0x31),
        [0n],
        831
      );
      /* RED WHEN a sibling to the right of the edge is not checked empty. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, 2n, tree.path(2), SECRET, ZERO)
      ).rejects.toThrow(/holds a copy past its count/);
      /* The control: the same shape with nothing at place five is taken. */
      const clean = placedTree(commitment, [copyFor(1), copyFor(2)]);
      const ok = await w.approved(
        secretLeaf(w.self, ZERO, commitment, { root: clean.root, count: 2n }, 0x32),
        [0n],
        832
      );
      await w.call('setNonceSecret', ok.runOf(0), ZERO, commitment, clean.root, 2n, clean.path(2), SECRET, ZERO);
      expect(w.ledger.nonceCommitment).toEqual(commitment);
    });

    it('REFUSES AN EDGE THAT SHOWS A COPY TO ITS RIGHT, though the tree past its count is empty', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const clean = placedTree(commitment, [copyFor(1), copyFor(2)]);
      const run = await w.approved(
        secretLeaf(w.self, ZERO, commitment, { root: clean.root, count: 2n }, 0x34),
        [0n],
        835
      );
      const edge = clean.path(2).map((step, i) => (i === 0 ? { ...step, sibling: { field: 1n } } : step));
      /* RED WHEN an edge's right-hand sibling is not checked empty: the edge must show where the copies end. */
      await expect(
        w.call('setNonceSecret', run.runOf(0), ZERO, commitment, clean.root, 2n, edge, SECRET, ZERO)
      ).rejects.toThrow(/does not show where its copies end/);
      expect(w.ledger.nonceCommitment).toEqual(ZERO);
    });

    it('A FULL TREE NEEDS NO EDGE: 1024 copies are set with no place past them', async () => {
      const w = await World.make();
      const commitment = V.secretCommitmentOf(w.self, SECRET);
      const copies = Array.from({ length: 1024 }, (_, i) => ({
        reader: bytes(i % 256),
        parts: copyFor(1).parts.map((part, k) => (k === 0 ? bytes(i >> 8) : part))
      }));
      const tree = treeOf(commitment, copies);
      const run = await w.approved(secretLeaf(w.self, ZERO, commitment, tree, 0x33), [0n], 833);
      /* RED WHEN a full tree is asked for an edge it cannot have. */
      await w.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, 1024n, tree.edge, SECRET, ZERO);
      expect(w.ledger.nonceCommitment).toEqual(commitment);
    });

    it('THE ORIGINAL COUNT STAYS READABLE once every copy is written, while the count left runs to zero', async () => {
      const w = await World.make();
      const { commitment } = await w.setSecret(SECRET, [copyFor(1), copyFor(2), copyFor(3)], 834);
      /* RED WHEN the count approved is not kept, or is run down with the copies. */
      expect(w.ledger.copiesCount.lookup(commitment)).toBe(3n);
      expect(w.ledger.copiesLeft.lookup(commitment)).toBe(0n);
    });
  }
);

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a finished secret run is closed, and the company-wide secret change is safe for every vault [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    it('A FINISHED SECRET RUN IS CLOSED, not left open to the end of its window', async () => {
      const w = await World.make();
      const { run } = await w.setSecret(SECRET);
      /* RED WHEN the run stays open once its one change is used. */
      expect(w.sim.ledger.proposals.member(run.id)).toBe(false);
      expect(w.sim.ledger.proposalState.member(run.id)).toBe(false);
    });

    /** One company-wide secret run over `vaults`, one leaf each bound to its vault, approved by `approvers`. */
    const companyWide = async (vaults: World[], secrets: Uint8Array[], seed: number, approvers = [A, B]) => {
      const sets = vaults.map((v, i) => {
        const commitment = V.secretCommitmentOf(v.self, secrets[i]!);
        const tree = treeOf(commitment, [copyFor(i + 1)]);
        return { commitment, tree, previous: v.ledger.nonceCommitment };
      });
      const leaves = vaults.map((v, i) => ({
        details: toHex(
          P.companyWideDetailsOf(
            V.secretRunDetails(v.self, sets[i]!.previous, sets[i]!.commitment, sets[i]!.tree.root, sets[i]!.tree.count),
            v.self
          )
        ),
        nonce: toHex(bytes((seed + i) % 256))
      }));
      const run = await vaults[0]!.approved(
        leaves,
        vaults.map(() => 0n),
        seed,
        approvers,
        P.companyWide()
      );
      return { run, sets };
    };
    const setOn = (
      v: World,
      run: Awaited<ReturnType<typeof companyWide>>,
      i: number,
      secret: Uint8Array,
      earlier = ZERO
    ) => {
      const s = run.sets[i]!;
      return v.call(
        'setNonceSecret',
        run.run.runOf(i),
        s.previous,
        s.commitment,
        s.tree.root,
        s.tree.count,
        s.tree.edge,
        secret,
        earlier
      );
    };

    it("ONE APPROVAL SETS EVERY VAULT'S SECRET: one leaf per vault, each computed by that vault, and the run closes after the last", async () => {
      const w1 = await World.make();
      const w2 = await World.beside(w1);
      const run = await companyWide([w1, w2], [SECRET, NEXT_SECRET], 840);
      await setOn(w1, run, 0, SECRET);
      /* RED WHEN a company-wide run closes at its first vault: the second could never be set. */
      expect(w1.sim.ledger.proposals.member(run.run.id)).toBe(true);
      /* RED WHEN the vault stops refusing its own leaf a second time: the account counts changes, not leaves, so the replay
       * would close the run early and shut the second vault out. */
      await expect(setOn(w1, run, 0, SECRET)).rejects.toThrow(/replaces a secret this vault no longer holds/);
      expect(w1.sim.ledger.proposals.member(run.run.id)).toBe(true);
      await setOn(w2, run, 1, NEXT_SECRET);
      expect(w1.ledger.nonceCommitment).toEqual(run.sets[0]!.commitment);
      expect(w2.ledger.nonceCommitment).toEqual(run.sets[1]!.commitment);
      /* RED WHEN the run is left open once every vault's change is used. */
      expect(w1.sim.ledger.proposals.member(run.run.id)).toBe(false);
    });

    it("A VAULT CANNOT USE ANOTHER VAULT'S LEAF, even on a first secret where both replace nothing", async () => {
      const w1 = await World.make();
      const w2 = await World.beside(w1);
      const commitment = V.secretCommitmentOf(w2.self, NEXT_SECRET);
      const tree = treeOf(commitment, [copyFor(2)]);
      const set = (run: Awaited<ReturnType<World['approved']>>) =>
        w2.call('setNonceSecret', run.runOf(0), ZERO, commitment, tree.root, tree.count, tree.edge, NEXT_SECRET, ZERO);
      /* The second vault's own change, bound by the account to the first vault. */
      const boundToTheOther = await w1.approved(
        [
          {
            details: toHex(
              P.companyWideDetailsOf(V.secretRunDetails(w2.self, ZERO, commitment, tree.root, tree.count), w1.self)
            ),
            nonce: toHex(bytes(0x41))
          }
        ],
        [0n],
        841,
        [A, B],
        P.companyWide()
      );
      /* RED WHEN the account stops binding a company-wide leaf to the vault asking for it. */
      await expect(set(boundToTheOther)).rejects.toThrow(/that change is not in the approved run/);
      /* The first vault's change, bound by the account to the second: the vault puts itself in what it asks for. */
      const madeForTheOther = await w1.approved(
        [
          {
            details: toHex(
              P.companyWideDetailsOf(V.secretRunDetails(w1.self, ZERO, commitment, tree.root, tree.count), w2.self)
            ),
            nonce: toHex(bytes(0x42))
          }
        ],
        [0n],
        842,
        [A, B],
        P.companyWide()
      );
      /* RED WHEN the secret run's details stop binding the vault they are for. */
      await expect(set(madeForTheOther)).rejects.toThrow(/that change is not in the approved run/);
      expect(w2.ledger.nonceCommitment).toEqual(ZERO);
    });

    it('A VAULT STRICTER THAN THE COMPANY REFUSES THE COMPANY-WIDE CHANGE, and takes one of its own at its own bar', async () => {
      const w1 = await World.make([A, B, C], 2n);
      const w2 = await World.beside(w1);
      /* The second vault's own bar is three of three, above the company's two. */
      const tc = change(0n, 842);
      const bar = P.setVaultThresholdPayload(w2.self, 3n);
      await w1.sim.as(w1.sim.applying(A, tc)).propose(bar);
      const bid = w1.sim.proposalId(bar, tc.salt);
      await w1.sim.as(B).approve(bid);
      await w1.sim.as(w1.sim.applying(A, tc)).setVaultThreshold(w2.self, 3n, bid);
      const run = await companyWide([w1, w2], [SECRET, NEXT_SECRET], 843);
      await setOn(w1, run, 0, SECRET);
      /* RED WHEN the account stops comparing the vault's own bar with the company's on a company-wide change. */
      await expect(setOn(w2, run, 1, NEXT_SECRET)).rejects.toThrow(/raise this on a run of its own/);
      expect(w2.ledger.nonceCommitment).toEqual(ZERO);
      /* Its own run, at its own bar, sets it. */
      const commitment = V.secretCommitmentOf(w2.self, NEXT_SECRET);
      const tree = treeOf(commitment, [copyFor(2)]);
      const own = await w2.approved(secretLeaf(w2.self, ZERO, commitment, tree, 0x2c), [0n], 844, [A, B, C]);
      await w2.call(
        'setNonceSecret',
        own.runOf(0),
        ZERO,
        commitment,
        tree.root,
        tree.count,
        tree.edge,
        NEXT_SECRET,
        ZERO
      );
      expect(w2.ledger.nonceCommitment).toEqual(commitment);
    });

    it('A CONTRACT THE COMPANY NEVER ADOPTED gets no secret from a company-wide run, even on a leaf bound to it', async () => {
      const w1 = await World.make();
      const stranger = await World.beside(w1, false);
      const run = await companyWide([w1, stranger], [SECRET, NEXT_SECRET], 845);
      /* RED WHEN the account approves a change for a contract it does not hold. */
      await expect(setOn(stranger, run, 1, NEXT_SECRET)).rejects.toThrow(/not a vault this company holds/);
      expect(stranger.ledger.nonceCommitment).toEqual(ZERO);
    });

    it("A SECRET RUN'S LEAF IS NEVER SPENT THROUGH A PAYMENT STEP, and its material without the secret sets nothing", async () => {
      const w = await World.make();
      const first = await w.setSecret(SECRET);
      await w.deposit({ color: TOKEN_BYTES, value: 1_000n }, 0x7an);
      const previous = w.ledger.nonceCommitment;
      const commitment = V.secretCommitmentOf(w.self, NEXT_SECRET);
      const tree = treeOf(commitment, [copyFor(2)]);
      const run = await w.approved(secretLeaf(w.self, previous, commitment, tree, 0x2e), [0n], 846);
      /* RED WHEN the payment step takes a leaf whose details are not a payment's: the run's material alone would mark it paid. */
      await expect(w.call('payoutUnshielded', run.runOf(0), ALICE, TOKEN_BYTES, 1n, bytes(0x40))).rejects.toThrow(
        /that payee is not in the approved run/
      );
      await expect(
        w.call('payout', run.runOf(0), ALICE, TOKEN_BYTES, 1n, bytes(0x40), noFurtherNote())
      ).rejects.toThrow(/that payee is not in the approved run/);
      expect(paidRecord(w)).toEqual([]);
      expect(changeRecord(w)).toEqual([changeMarkOf(first.leaf)]);
      /* RED WHEN a holder of the run who does not hold the new secret can set it: a removed signer keeps the material, not the secret. */
      await expect(
        w.call(
          'setNonceSecret',
          run.runOf(0),
          previous,
          commitment,
          tree.root,
          tree.count,
          tree.edge,
          secretOf(0x66),
          SECRET
        )
      ).rejects.toThrow(/does not hold the secret that run sets/);
      /* The run is still open for the signers who stay. */
      await w.call(
        'setNonceSecret',
        run.runOf(0),
        previous,
        commitment,
        tree.root,
        tree.count,
        tree.edge,
        NEXT_SECRET,
        SECRET
      );
      expect(w.ledger.nonceCommitment).toEqual(commitment);
    });
  }
);

describe("the tree of copies is the ledger's own bounded tree", () => {
  const commitment = V.secretCommitmentOf(bytes(0x21), SECRET);
  const copiesOf = (n: number) => Array.from({ length: n }, (_, i) => copyFor(i + 1));

  it("HAS THE ROOT A LEDGER-V9 TREE OF THE VAULT'S OWN LEAVES HAS", () => {
    for (const n of [1, 2, 3, 5, 12]) {
      const copies = copiesOf(n);
      const leaf = new CompactTypeBytes(32);
      const ledgerTree = copies
        .reduce(
          (t, c, i) =>
            t.update(BigInt(i), {
              value: leaf.toValue(V.copyLeafOf(commitment, c.reader, c.parts)),
              alignment: leaf.alignment()
            }),
          new L.StateBoundedMerkleTree(10)
        )
        .rehash();
      /* RED WHEN the device's root is not the ledger's own root over the same leaves. */
      expect(treeOf(commitment, copies).root).toEqual(CompactTypeMerkleTreeDigest.fromValue(ledgerTree.root()!.value));
    }
  });

  it('ACCEPTS THE EDGE PAST THE LAST COPY OF EVERY REAL TREE, AND NOTHING WITH ONE STEP TURNED OR THE COUNT MOVED', () => {
    for (const n of [1, 2, 3, 5, 12]) {
      const tree = treeOf(commitment, copiesOf(n));
      /* RED WHEN the edge past the last copy of a real tree is refused. */
      expect(V.emptyFrom(tree.root, tree.count, tree.edge)).toBe(true);
      /* RED WHEN a moved count is taken with the same edge. */
      expect(V.emptyFrom(tree.root, tree.count + 1n, tree.edge)).toBe(false);
      expect(V.emptyFrom(tree.root, tree.count - 1n, tree.edge)).toBe(false);
      for (let l = 0; l < 10; l++) {
        const turned = tree.edge.map((s, k) => (k === l ? { ...s, goes_left: !s.goes_left } : s));
        /* RED WHEN an edge with one step turned still shows the count's place empty. */
        expect(V.emptyFrom(tree.root, tree.count, turned)).toBe(false);
      }
    }
  });
});
