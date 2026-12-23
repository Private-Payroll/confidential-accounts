/** A lost vault pool is rebuilt from its versions, the payment journal and the chain's deposit records, and a note it
 * names spends through the path the product takes. */
import {
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  approvedRun,
  asNotes,
  aVaultHoldingTwoDeposits,
  BOB,
  bytes,
  CAROL,
  chainDeposits,
  chainLog,
  chainNotes,
  FIRST,
  held,
  NO_INDEX_YET,
  OPENING,
  pay,
  poolHolds,
  rebuild,
  rebuildWith,
  recover,
  SECOND,
  theChain,
  theProductChooses,
  TOKEN_BYTES,
  under,
  vaultAddr,
  vaultState
} from 'vaults-contracts/test/a-vault-whose-pool-is-lost';
import { change } from 'vaults-contracts/test/simulator';
import { ledger as vaultLedger } from 'vaults-contracts/vault';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { creatingTransactionsAmong, indexForSpend } from 'vaults-core/midnight/note-index.js';
import { changeCoinOf } from 'vaults-core/midnight/vault-coins.js';
import { changeNoteOf } from 'vaults-core/midnight/vault-made-coins.js';
import { choosingNotesToSpend, type Note } from 'vaults-core/midnight/vault-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { notesNeedingATransaction, whatTheRebuildWrites } from './reconcile-vault-pool-rules.js';

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault whose pool is gone, rebuilt from its versions, its deposit records and the payment journal written before the money moved [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    beforeEach(aVaultHoldingTwoDeposits);

    /* rebuilt from the versions and the payment journal: the amount written down before the money moved */

    it("CASE C: a payment's change note the versions cannot name IS named from the journal, and it SPENDS", async () => {
      const c = change(0n, 81);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xf1 }], c);
      await pay(run, c, 0, ALICE, 250n, 0xf1); // spends SECOND (400), change 150
      const versions = [{ version: 1, notes: asNotes([FIRST, SECOND]) }]; // never advanced

      /* Without the journal: the gap. */
      const without = rebuild(versions);
      expect(without.held.map((n) => n.nonce)).toEqual([FIRST.nonce]);
      expect(without.stale.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(without.unexplained, 'the versions alone cannot name the change note, by design').toHaveLength(1);

      /* With the one line the payment wrote before its call. */
      const r = rebuildWith(versions, { payments: [{ spent: SECOND, amount: 250n }] });
      expect(
        r.unexplained,
        'RED WHEN: the journalled attempt is not proposed, so the change note stays a commitment nothing explains'
      ).toHaveLength(0);
      expect(r.recovered).toHaveLength(1);
      expect(
        r.recovered[0]!.value,
        'RED WHEN: the change note is derived with a value other than the spent value minus the journalled amount -- a wrong value is a wrong commitment, and the chain refuses it'
      ).toBe(150n);
      expect(r.recovered[0]!.nonce).not.toBe(SECOND.nonce);
      expect(
        r.stale.map((n) => n.nonce),
        'the spent note is still stale: the journal does not resurrect it'
      ).toEqual([SECOND.nonce]);
      expect(r.held.map((n) => n.value).sort((x, y) => Number(x - y))).toEqual([150n, 1_000n]);

      /* And the only proof that counts. */
      poolHolds(asNotes(r.held));
      const c2 = change(0n, 82);
      const run2 = await approvedRun([{ to: BOB, amount: 120n, nonce: 0xf2 }], c2);
      await pay(run2, c2, 0, BOB, 120n, 0xf2); // 150 is the smallest that covers it
      expect(vaultLedger(vaultState).payments).toBe(2n);
      expect(chainNotes()).toHaveLength(2);
      expect(chainNotes()).toContain(held({ ...FIRST }));
    });

    it('a journalled payment that NEVER LANDED names nothing: the chain, not the journal, decides', () => {
      /* No payment was made. The journal says one was attempted. */
      const r = rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
        payments: [{ spent: SECOND, amount: 250n }]
      });
      expect(
        r.held.map((n) => n.nonce).sort(),
        'RED WHEN: a journalled change note is written into the pool without the chain holding it -- a pool entry for a note that does not exist, which makes the pool unspendable rather than incomplete'
      ).toEqual([FIRST.nonce, SECOND.nonce].sort());
      expect(r.recovered).toHaveLength(0);
      expect(r.stale).toHaveLength(0);
      expect(r.unexplained).toHaveLength(0);
    });

    it('TWO attempts against one note, the first never landed: both are proposed and the chain keeps one', async () => {
      /* Run, stopped before the chain saw it, and run again for another amount: a `payout` event would refuse the
       * second as a double spend, while an attempt retires nothing. */
      const c = change(0n, 83);
      const run = await approvedRun([{ to: ALICE, amount: 100n, nonce: 0xf3 }], c);
      await pay(run, c, 0, ALICE, 100n, 0xf3); // spends SECOND, change 300
      let r!: ReturnType<typeof rebuildWith>;
      expect(() => {
        r = rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
          payments: [
            { spent: SECOND, amount: 250n },
            { spent: SECOND, amount: 100n }
          ]
        });
      }, 'RED WHEN: an attempt is replayed as a payout, so the second attempt against the same note is refused as a double spend').not.toThrow();
      expect(
        r.recovered.map((n) => n.value),
        'RED WHEN: a second attempt against a note an earlier attempt named is refused, or the first attempt retires the note so the second cannot find it'
      ).toEqual([300n]);
      expect(r.unexplained).toHaveLength(0);
    });

    it('a DEPOSIT whose pool write was lost is recovered from its record on the chain, and SPENDS', async () => {
      /* The deposit of SECOND landed; the only filed version predates it. */
      const r = rebuildWith([{ version: 1, notes: asNotes([FIRST]) }], { named: chainDeposits() });
      expect(
        r.recovered.map((n) => n.nonce),
        "RED WHEN: the chain's deposit records are not proposed beside the versions, so a deposit whose pool write was lost stays unnamed"
      ).toEqual([SECOND.nonce]);
      poolHolds(asNotes(r.held));
      const c = change(0n, 84);
      const run = await approvedRun([{ to: CAROL, amount: 400n, nonce: 0xf4 }], c);
      await pay(run, c, 0, CAROL, 400n, 0xf4); // SECOND, exactly
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it('a journalled attempt is named even when NO version filed the note it spent', async () => {
      /* The pool file was restored from before SECOND arrived; the journal carries SECOND whole. */
      const c = change(0n, 85);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xf5 }], c);
      await pay(run, c, 0, ALICE, 250n, 0xf5);
      let r!: ReturnType<typeof rebuildWith>;
      expect(() => {
        r = rebuildWith([{ version: 1, notes: asNotes([FIRST]) }], { payments: [{ spent: SECOND, amount: 250n }] });
      }, 'RED WHEN: the spent note is not carried whole into the union, so an attempt against a note the versions never filed cannot be resolved').not.toThrow();
      expect(r.recovered.map((n) => n.value)).toEqual([150n]);
    });

    it('an attempt that spent the note EXACTLY proposes nothing, and the same line twice is one line', async () => {
      const c = change(0n, 86);
      const run = await approvedRun([{ to: CAROL, amount: 400n, nonce: 0xf6 }], c);
      await pay(run, c, 0, CAROL, 400n, 0xf6); // SECOND, exactly: no change
      const r = rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
        payments: [
          { spent: SECOND, amount: 400n },
          { spent: SECOND, amount: 400n }
        ]
      });
      expect(r.held.map((n) => n.nonce)).toEqual([FIRST.nonce]);
      expect(r.stale.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(
        r.recovered,
        'RED WHEN: a change note of zero is invented for an exact spend -- the contract inserts none'
      ).toHaveLength(0);
      expect(r.unexplained).toHaveLength(0);
      /* The chain would refuse a zero-value note anyway, so the derivation is pinned directly too. */
      expect(
        changeNoteOf(SECOND, 400n, under()),
        'RED WHEN: an exact spend derives a change note of zero, which the contract never inserts'
      ).toBeUndefined();
      expect(changeNoteOf(SECOND, 399n, under())?.value).toBe(1n);
    });

    it('REFUSES a journal line the contract could not have taken, rather than deriving past it', () => {
      expect(
        () =>
          rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
            payments: [{ spent: SECOND, amount: 5_000n }]
          }),
        'RED WHEN: an amount larger than the note is subtracted anyway, which is a value nothing could have committed to'
      ).toThrow(/cannot have landed/);
      expect(() =>
        rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], { payments: [{ spent: SECOND, amount: 0n }] })
      ).toThrow(/not a payment/);
      /* A journal line whose spent note disagrees with the filed one is settled by the chain, never by preference. */
      expect(
        rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
          payments: [{ spent: { ...SECOND, value: 999n }, amount: 10n }]
        }).held.map((n) => n.value),
        'RED WHEN: a journal that disagrees with the pool about what a note is worth is preferred over the chain'
      ).toEqual([1_000n, 400n]);
      /* A line naming a note nothing filed is not refused: its change has a commitment the chain does not hold. */
      const stranger = { nonce: toHex(bytes(0x01)), token: toHex(TOKEN_BYTES), value: 5_000n };
      const r = rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
        payments: [{ spent: stranger, amount: 1n }]
      });
      expect(r.held.map((n) => n.nonce).sort()).toEqual([FIRST.nonce, SECOND.nonce].sort());
      expect(r.recovered).toHaveLength(0);
    });

    it("`payout-attempt` in a HISTORY is derived from its own line: a payout the pool recorded AND the journal's line for it is one event, described twice", () => {
      let r!: ReturnType<typeof recover>;
      expect(() => {
        r = recover(
          [
            ...OPENING,
            { kind: 'payout', spent: SECOND.nonce, amount: 250n },
            { kind: 'payout-attempt', spent: SECOND, amount: 250n }
          ],
          asNotes([FIRST])
        );
      }, 'RED WHEN: an attempt is refused because the note it names was already retired by the payout that recorded the same call').not.toThrow();
      /* Nothing landed on chain in this test, so nothing derived is held; the point is that it did not throw. */
      expect(r.held.map((n) => n.nonce).sort()).toEqual([FIRST.nonce, SECOND.nonce].sort());
    });

    it('an attempt RECORDS NOTHING a later event can read: its change is proposed, never made live', () => {
      /* An attempt is not a fact about the pool, so a later `payout` cannot spend its change: otherwise the last
       * attempt against a note would decide what its change is worth for every later line. */
      const kept = changeNoteOf(SECOND, 100n, under())!;
      expect(
        () =>
          recover(
            [
              ...OPENING,
              { kind: 'payout-attempt', spent: SECOND, amount: 100n },
              { kind: 'payout', spent: kept.nonce, amount: 10n }
            ],
            []
          ),
        "RED WHEN: an attempt's change note is written into the live set, so a later event reads a value the chain never confirmed"
      ).toThrow(/never held/);
    });

    it('A STALE LINE CANNOT POISON A LATER ONE: two attempts of different amounts against one note, then a spend of its change, and the real change note is recovered', async () => {
      /* Paid 100 from SECOND, pool write lost; (SECOND, 250) journalled and refused by the chain; rebuilt; then 250
       * paid from N and the process stops. The stale (SECOND, 250) line must not decide what N is worth. */
      const c1 = change(0n, 87);
      const run1 = await approvedRun([{ to: ALICE, amount: 100n, nonce: 0xf7 }], c1);
      await pay(run1, c1, 0, ALICE, 100n, 0xf7); // spends SECOND (400), change N = 300
      const N = changeNoteOf(SECOND, 100n, under())!;
      poolHolds(asNotes([FIRST, N]));
      const c2 = change(0n, 88);
      const run2 = await approvedRun([{ to: BOB, amount: 250n, nonce: 0xf8 }], c2);
      await pay(run2, c2, 0, BOB, 250n, 0xf8); // spends N (300), change 50

      const versions = [
        { version: 1, notes: asNotes([FIRST, SECOND]) },
        { version: 2, notes: asNotes([FIRST, N]) } // the rebuild that recovered N
      ];
      let r!: ReturnType<typeof rebuildWith>;
      expect(() => {
        r = rebuildWith(versions, {
          payments: [
            { spent: SECOND, amount: 100n },
            { spent: SECOND, amount: 250n },
            { spent: N, amount: 250n }
          ]
        });
      }, 'RED WHEN: the stale (SECOND, 250) line decides what N is worth, and the correct (N, 250) line is refused as "the journal line is wrong"').not.toThrow();
      expect(
        r.recovered.map((n) => n.value),
        'RED WHEN: the correct line is derived from a poisoned value, so the real change note of 50 is reported as a commitment nothing explains'
      ).toEqual([50n]);
      expect(r.unexplained).toHaveLength(0);
      expect(r.stale.map((n) => n.nonce)).toEqual([N.nonce]);

      /* And the 50 spends. */
      poolHolds(asNotes(r.held));
      const c3 = change(0n, 89);
      const run3 = await approvedRun([{ to: CAROL, amount: 40n, nonce: 0xf9 }], c3);
      await pay(run3, c3, 0, CAROL, 40n, 0xf9);
      expect(vaultLedger(vaultState).payments).toBe(3n);
    });

    /* through the rebuild: a recovered note is one a payment can spend */

    /** Rebuilds, asks the chain for each note's creating transaction and writes the pool, as the product's pre-flight
     * and its index read at the spend need. */
    const throughTheRebuild = async (
      versions: { version: number; notes: readonly Note[] }[],
      from: Parameters<typeof rebuildWith>[1],
      chain = theChain(),
      alsoDropStaleNotes = false
    ) => {
      const rebuilt = rebuildWith(versions, from);
      const needing = notesNeedingATransaction({ versions, held: rebuilt.held });
      const asked = await creatingTransactionsAmong(vaultAddr as Hex, needing, chain);
      const written = whatTheRebuildWrites({ versions, held: rebuilt.held, alsoDropStaleNotes, found: asked.found });
      return { rebuilt, needing, asked, written };
    };

    it('THROUGH THE REBUILD, CASE C: the change note named from the journal is given its creating transaction by the chain, passes the pre-flight, reads its index at the spend, and SPENDS', async () => {
      const c = change(0n, 91);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xfa }], c);
      await pay(run, c, 0, ALICE, 250n, 0xfa); // spends SECOND (400), change 150; pool write lost
      const payout = chainLog[chainLog.length - 1]!;
      /* The pool as the deposits wrote it: each note with the transaction that created it. */
      const versions = [
        {
          version: 1,
          notes: [
            { ...FIRST, createdIn: chainLog[0]!.hash },
            { ...SECOND, createdIn: chainLog[1]!.hash }
          ]
        }
      ];

      /* The gap first: the same rebuild without asking the chain. */
      const rebuilt = rebuildWith(versions, { payments: [{ spent: SECOND, amount: 250n }] });
      const unasked = whatTheRebuildWrites({ versions, held: rebuilt.held, alsoDropStaleNotes: true, found: [] });
      const recoveredNonce = unasked.notes.find((n) => n.value === 150n)!.nonce;
      const withoutAsking = choosingNotesToSpend(unasked.notes, toHex(TOKEN_BYTES), 120n);
      expect(
        withoutAsking.of === 'chosen' && [
          withoutAsking.notes.map((n) => n.value),
          withoutAsking.passedOver.map((n) => n.nonce)
        ],
        'the note a rebuild recovers without asking the chain is one the product cannot spend: it pays out of the 1,000 and names the 150 as passed over'
      ).toEqual([[1_000n], [recoveredNonce]]);
      await expect(
        indexForSpend(
          vaultAddr as Hex,
          unasked.notes.find((n) => n.value === 150n)!,
          theChain().events
        )
      ).rejects.toThrow(/does not record which transaction created it/);

      const { needing, asked, written } = await throughTheRebuild(versions, {
        payments: [{ spent: SECOND, amount: 250n }]
      });
      expect(
        needing.map((n) => n.value),
        'RED WHEN: the recovered change note is not put to the chain, or a note the deposits already recorded is put to it again'
      ).toEqual([150n]);
      expect(
        asked.found,
        "RED WHEN: the change note is given any transaction but the payout that created it -- the one the chain's events show making this coin for this vault"
      ).toEqual([{ nonce: needing[0]!.nonce, createdIn: payout.hash }]);
      expect(written.notYetSpendable, 'RED WHEN: a note the chain named is still reported as not spendable').toEqual(
        []
      );
      expect(
        written.notes.find((n) => n.value === 150n)?.createdIn,
        'RED WHEN: the transaction the chain established is not written onto the note the rebuild recovered'
      ).toBe(payout.hash);
      expect(
        written.notes.find((n) => n.nonce === FIRST.nonce)?.createdIn,
        'RED WHEN: writing the rebuild strips the transaction a deposit recorded for a note it carries'
      ).toBe(chainLog[0]!.hash);

      /* The product offers the largest note first, so the 1,000 is set aside: what is asked is whether the recovered
       * note is one a payment can choose and spend. */
      const { chosen, index } = await theProductChooses(
        written.notes.filter((n) => n.value === 150n),
        120n
      );
      expect(chosen.value, 'the recovered note is one a payment chooses').toBe(150n);
      expect(index, "RED WHEN: the index is read from anywhere but the payout's own events").toBe(payout.index);

      /* And the only proof that counts. */
      poolHolds(written.notes.map((n) => ({ ...n, index: n.nonce === chosen.nonce ? index : NO_INDEX_YET })));
      const c2 = change(0n, 92);
      const run2 = await approvedRun([{ to: BOB, amount: 120n, nonce: 0xfb }], c2);
      const paid = await pay(run2, c2, 0, BOB, 120n, 0xfb);
      expect(vaultLedger(vaultState).payments).toBe(2n);
      expect(
        changeCoinOf(paid.context.callContext.currentZswapLocalState, vaultAddr as Hex)?.value,
        'the payment was made out of the recovered 150, not the 1,000'
      ).toBe(30n);
    });

    it("THROUGH THE REBUILD, A LOST DEPOSIT: the note named from its record on the chain is given the deposit's transaction, and SPENDS", async () => {
      const versions = [{ version: 1, notes: [{ ...FIRST, createdIn: chainLog[0]!.hash }] }]; // SECOND's write was lost
      const { asked, written } = await throughTheRebuild(versions, { named: chainDeposits() });
      expect(
        asked.found,
        "RED WHEN: the deposit record's note is given a transaction other than the deposit that made it"
      ).toEqual([{ nonce: SECOND.nonce, createdIn: chainLog[1]!.hash }]);
      /* The recovered deposit alone, as above: the product would offer the larger 1,000 first. */
      const { chosen, index } = await theProductChooses(
        written.notes.filter((n) => n.nonce === SECOND.nonce),
        300n
      );
      expect(chosen.nonce).toBe(SECOND.nonce);
      expect(index).toBe(chainLog[1]!.index);
      poolHolds(written.notes.map((n) => ({ ...n, index: n.nonce === chosen.nonce ? index : NO_INDEX_YET })));
      const c = change(0n, 93);
      const run = await approvedRun([{ to: CAROL, amount: 300n, nonce: 0xfc }], c);
      await pay(run, c, 0, CAROL, 300n, 0xfc);
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it('THROUGH THE REBUILD, A CHAIN THAT CANNOT SAY: the recovered note is still written, reported as not spendable yet, and the product refuses it before its money moves', async () => {
      const c = change(0n, 94);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xfd }], c);
      await pay(run, c, 0, ALICE, 250n, 0xfd);
      const versions = [
        {
          version: 1,
          notes: [
            { ...FIRST, createdIn: chainLog[0]!.hash },
            { ...SECOND, createdIn: chainLog[1]!.hash }
          ]
        }
      ];
      /* The chain lists only the deposits: the indexer has not caught up with the payout. */
      const behind = theChain();
      const lagging = { ...behind, transactions: { of: async () => [chainLog[1]!.hash, chainLog[0]!.hash] } };
      const { written } = await throughTheRebuild(versions, { payments: [{ spent: SECOND, amount: 250n }] }, lagging);
      expect(
        written.notes.map((n) => n.value).sort((a, b) => Number(a - b)),
        'RED WHEN: a note the chain holds and nothing names the transaction of is left out of the write, so the money is unnamed again'
      ).toEqual([150n, 400n, 1_000n]);
      expect(
        written.notYetSpendable.map((n) => n.value),
        'RED WHEN: the note is written as ordinary money, with nothing saying a payment cannot spend it'
      ).toEqual([150n]);
      expect(written.notYetSpendable[0]!.why).toMatch(/none of the 2 transaction\(s\) the chain lists/);
      expect(
        written.notes.find((n) => n.value === 150n),
        'RED WHEN: a hash is recorded that no transaction answered for'
      ).not.toHaveProperty('createdIn');
      /* With the stale 400 dropped, 120 is paid out of the 1,000; a payment only the 150 could make is refused before
       * its money moves, naming the note. */
      const { written: dropped } = await throughTheRebuild(
        versions,
        { payments: [{ spent: SECOND, amount: 250n }] },
        lagging,
        true
      );
      const stuck = dropped.notes.find((n) => n.value === 150n)!;
      const choice = choosingNotesToSpend(dropped.notes, toHex(TOKEN_BYTES), 120n);
      expect(
        choice.of === 'chosen' && [choice.notes.map((n) => n.value), choice.passedOver.map((n) => n.nonce)],
        'RED WHEN: a transaction nothing established is recorded, or the note that records none is chosen and refused at the spend'
      ).toEqual([[1_000n], [stuck.nonce]]);
      expect(
        choosingNotesToSpend([stuck], toHex(TOKEN_BYTES), 120n),
        'RED WHEN: a vault whose only covering note records no transaction is told to pay in more money, or is told it can pay'
      ).toEqual({ of: 'stranded', notes: [stuck] });
      await expect(theProductChooses([stuck], 120n)).rejects.toThrow(/does not record which transaction created it/);
    });
  }
);
