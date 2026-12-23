/** A lost vault pool is rebuilt from its own filed versions, the chain deciding which notes are live, and what it names
 * spends. */
import {
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  approvedRun,
  asNotes,
  aVaultHoldingTwoDeposits,
  bytes,
  chainDeposits,
  chainLog,
  chainNotes,
  FIRST,
  held,
  NO_INDEX_YET,
  nonceSecrets,
  pay,
  poolHolds,
  rebuild,
  rebuildWith,
  SECOND,
  theProductChooses,
  under,
  vaultAddr,
  vaultState
} from 'vaults-contracts/test/a-vault-whose-pool-is-lost';
import { change } from 'vaults-contracts/test/simulator';
import { ledger as vaultLedger, pureCircuits as vaultCircuits } from 'vaults-contracts/vault';
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { changeCoinOf } from 'vaults-core/midnight/vault-coins.js';
import { changeNoteOf } from 'vaults-core/midnight/vault-made-coins.js';
import { nameTheRecord, NoteDescribedTwice, reconcileVaultPool } from 'vaults-core/midnight/vault-pool-reconciled.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { whatTheRebuildWrites } from './reconcile-vault-pool-rules.js';

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  "a vault whose pool is gone, rebuilt from the pool's own filed versions [needs contracts/managed/keys; `npm run compact` builds them]",
  () => {
    beforeEach(aVaultHoldingTwoDeposits);

    /* rebuilt from the pool's own filed versions, with no history at all */

    it('AGREES when the newest filed version is what the chain holds', () => {
      const r = rebuild([
        { version: 1, notes: asNotes([FIRST]) },
        { version: 2, notes: asNotes([FIRST, SECOND]) }
      ]);
      expect(r.held).toHaveLength(2);
      expect(
        r.recovered,
        'RED WHEN: a note the newest version already knew about is reported as recovered, which sends somebody looking for a problem that is not there'
      ).toHaveLength(0);
      expect(r.stale).toHaveLength(0);
      expect(r.unexplained).toHaveLength(0);
    });

    it('RECOVERS a note a later write dropped while the chain still held it — AND IT SPENDS', async () => {
      /* A write built on a stale copy dropped a note: it is in an older filed version and the chain still holds it. */
      const r = rebuild([
        { version: 1, notes: asNotes([FIRST, SECOND]) },
        { version: 2, notes: asNotes([FIRST]) } // SECOND erased by a stale write
      ]);
      expect(
        r.recovered.map((n) => n.nonce),
        'RED WHEN: the union is not taken across every filed version, so a note only an OLDER version names is lost even though the chain still holds it -- which is the reason the versions are kept at all'
      ).toEqual([SECOND.nonce]);
      expect(r.held).toHaveLength(2);
      expect(r.stale).toHaveLength(0);

      /* A recovered note that cannot be spent is not recovered: 400 is the smaller note, so paying 300 selects the
       * dropped one. */
      poolHolds(asNotes(r.held));
      const c = change(0n, 71);
      const run = await approvedRun([{ to: ALICE, amount: 300n, nonce: 0xe7 }], c);
      const paid = await pay(run, c, 0, ALICE, 300n, 0xe7);
      expect(vaultLedger(vaultState).payments).toBe(1n);
      const kept = changeCoinOf(paid.context.callContext.currentZswapLocalState, vaultAddr as Hex);
      expect(
        kept!.value,
        'RED WHEN: the note handed back cannot actually be spent, which is a rebuild that reports success and leaves the money where it was'
      ).toBe(100n);
    });

    it('takes the NEWEST version by its number, not by where it sits in the list', () => {
      /* Three versions, so that neither end of the list is the newest. */
      const shuffled = rebuild([
        { version: 1, notes: asNotes([FIRST, SECOND]) },
        { version: 3, notes: asNotes([FIRST]) },
        { version: 2, notes: asNotes([FIRST, SECOND]) }
      ]);
      /* RED WHEN: the newest is taken as the first or last element, an order that is only the directory listing's. */
      expect(
        shuffled.recovered.map((n) => n.nonce),
        'RED WHEN: the newest filed version is chosen by list position rather than by its number'
      ).toEqual([SECOND.nonce]);
    });

    it('does NOT resurrect a note from an old version that the chain no longer holds', async () => {
      /* A spent note is in every version filed before the spend: proposing it is right, keeping it would have every
       * later payment refused. */
      const c = change(0n, 72);
      const run = await approvedRun([{ to: ALICE, amount: 900n, nonce: 0xe8 }], c);
      await pay(run, c, 0, ALICE, 900n, 0xe8); // spends FIRST, 1000

      const r = rebuild([
        { version: 1, notes: asNotes([FIRST, SECOND]) },
        { version: 2, notes: asNotes([FIRST, SECOND]) }
      ]);
      expect(
        r.held.some((n) => n.nonce === FIRST.nonce),
        'RED WHEN: a note that has been spent comes back because an old version still names it -- the chain has nullified its commitment, so the pool would offer the next payment money that is gone'
      ).toBe(false);
      expect(
        r.stale.map((n) => n.nonce),
        'RED WHEN: the spent note is not reported as stale, so nobody learns the pool was wrong'
      ).toEqual([FIRST.nonce]);
      expect(r.held.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      /* The change note is unexplained: no filed version names it, and its value is the spent value minus an amount
       * only the payment knew, which a commitment cannot give back. Nothing here guesses. */
      expect(
        r.unexplained,
        'RED WHEN: a commitment nothing explains is dropped from the report, which hides money the vault holds and cannot name'
      ).toHaveLength(1);
    });

    it('REFUSES to rebuild from no filed version at all, rather than answering "empty"', () => {
      expect(
        () => rebuild([]),
        'RED WHEN: a pool with no filed version reads as a vault holding nothing -- the one refusal this whole area exists to keep apart from a balance of zero'
      ).toThrow(/no filed versions/);
    });

    it("SETTLES two versions that describe one nonce differently BY THE CHAIN, writes the coin the chain holds once, and that note SPENDS through the product's path", async () => {
      /* Two records of what a nonce is worth: only the one whose commitment the chain holds is money, so the rebuild
       * takes it, sets the other aside with its record and moves nothing. Version 2 is the wrong one and the newest. */
      const versions = [
        {
          version: 1,
          notes: [
            { ...FIRST, createdIn: chainLog[0]!.hash },
            { ...SECOND, createdIn: chainLog[1]!.hash }
          ]
        },
        {
          version: 2,
          notes: [
            { ...FIRST, value: 7_777n, createdIn: chainLog[0]!.hash },
            { ...SECOND, createdIn: chainLog[1]!.hash }
          ]
        }
      ];
      let r!: ReturnType<typeof rebuild>;
      expect(
        /* The chain's deposit record agrees with version 1, so two records stand behind the coin the chain holds. */
        () => {
          r = rebuildWith(versions, { named: chainDeposits() });
        },
        "RED WHEN: a disagreement the chain can settle is still refused, which blocks the vault's only recovery with nothing a person can do"
      ).not.toThrow();
      expect(
        r.settled,
        'RED WHEN: the settlement is not reported, or names the wrong description as the one the chain holds, or loses the record that said the other'
      ).toEqual([
        {
          nonce: FIRST.nonce,
          chainHolds: {
            token: FIRST.token,
            value: 1_000n,
            records: [{ kind: 'pool version', version: 1 }, { kind: 'company records' }]
          },
          setAside: [{ token: FIRST.token, value: 7_777n, records: [{ kind: 'pool version', version: 2 }] }]
        }
      ]);
      expect(
        r.held.find((n) => n.nonce === FIRST.nonce)?.value,
        'RED WHEN: the description the chain does not hold is proposed as money, which is this rebuild inventing 7,777'
      ).toBe(1_000n);
      expect(r.unexplained).toHaveLength(0);

      /* What is written: the chain's coin, once, with the transaction the version that described IT recorded. */
      const written = whatTheRebuildWrites({ versions, held: r.held, alsoDropStaleNotes: false, found: [] });
      expect(
        written.notes.filter((n) => n.nonce === FIRST.nonce),
        "RED WHEN: the newest version's wrong description is kept beside or instead of the chain's coin - two notes under one nonce, or a note every payment that chose it is refused for"
      ).toEqual([{ ...FIRST, createdIn: chainLog[0]!.hash }]);
      expect(written.notes).toHaveLength(2);

      /* And the only proof that counts: the corrected note is chosen, its index is read, and it pays. */
      const { chosen, index } = await theProductChooses(written.notes, 900n);
      expect(chosen.nonce).toBe(FIRST.nonce);
      expect(index).toBe(chainLog[0]!.index);
      poolHolds(written.notes.map((n) => ({ ...n, index: n.nonce === chosen.nonce ? index : NO_INDEX_YET })));
      const c = change(0n, 96);
      const run = await approvedRun([{ to: ALICE, amount: 900n, nonce: 0xf9 }], c);
      const paid = await pay(run, c, 0, ALICE, 900n, 0xf9);
      expect(vaultLedger(vaultState).payments).toBe(1n);
      expect(
        changeCoinOf(paid.context.callContext.currentZswapLocalState, vaultAddr as Hex)?.value,
        'the payment was made out of the 1,000 the chain holds, not the 7,777 a version claimed'
      ).toBe(100n);
    });

    it('REFUSES only when the chain holds MORE THAN ONE of the coins a nonce is described as, names every record, and moves nothing', () => {
      let refused: unknown;
      try {
        reconcileVaultPool({
          vault: vaultAddr as Hex,
          /* A chain that holds a second coin under FIRST's nonce - which one nonce should never be. */
          chain: [...chainNotes(), held({ ...FIRST, value: 5n })],
          versions: [
            { version: 1, notes: asNotes([FIRST, SECOND]) },
            { version: 2, notes: asNotes([{ ...FIRST, value: 5n }, SECOND]) },
            { version: 3, notes: asNotes([{ ...FIRST, value: 6n }, SECOND]) }
          ],
          circuits: vaultCircuits
        });
      } catch (e) {
        refused = e;
      }
      expect(
        refused,
        'RED WHEN: with two coins under one nonce on chain the rebuild picks one, which leaves the other on chain with nothing naming it and a pool a payment would empty of both'
      ).toBeInstanceOf(NoteDescribedTwice);
      if (!(refused instanceof NoteDescribedTwice)) throw refused;
      const e = refused;
      expect(
        e.descriptions.map((d) => [nameTheRecord(d.record), d.value, d.onChain]),
        'RED WHEN: a description is not named, or is said to be on chain when it is not'
      ).toEqual([
        ['version 1 of the pool', 1_000n, true],
        ['version 2 of the pool', 5n, true],
        ['version 3 of the pool', 6n, false]
      ]);
      expect(e.message, 'RED WHEN: the refusal names nothing a person can do').toMatch(
        /read the chain\s+again by running this rebuild again/
      );
      expect(e.message).toMatch(/no file is moved or changed/);
      expect(e.message, 'RED WHEN: the refusal implies the money is gone').toMatch(
        /the money is on chain\s+and it is the vault's/
      );
      expect(e.message).not.toMatch(/\bmove (version|the)\b/);
    });

    it('a nonce the chain holds NONE of the descriptions of is settled as no money, both records are kept, and the rebuild goes on', async () => {
      /* SECOND is spent, so the chain holds neither 400 nor 999 under its nonce. */
      const c = change(0n, 95);
      const run = await approvedRun([{ to: ALICE, amount: 400n, nonce: 0xfe }], c);
      await pay(run, c, 0, ALICE, 400n, 0xfe);
      let r!: ReturnType<typeof rebuildWith>;
      expect(() => {
        r = rebuildWith(
          [
            { version: 1, notes: asNotes([FIRST]) },
            { version: 2, notes: asNotes([FIRST, SECOND]) }
          ],
          { payments: [{ spent: { ...SECOND, value: 999n }, amount: 10n }] }
        );
      }, 'RED WHEN: a disagreement about a note the chain no longer holds still blocks the rebuild of every other note').not.toThrow();
      expect(
        r.settled,
        'RED WHEN: with the chain holding neither, one record is still treated as right, or a record that described the note is forgotten'
      ).toEqual([
        {
          nonce: SECOND.nonce,
          setAside: [
            { token: SECOND.token, value: 400n, records: [{ kind: 'pool version', version: 2 }] },
            { token: SECOND.token, value: 999n, records: [{ kind: 'payment journal' }] }
          ]
        }
      ]);
      expect(
        r.held.map((n) => n.nonce),
        'RED WHEN: a description the chain does not hold is proposed as money'
      ).toEqual([FIRST.nonce]);
      expect(
        r.stale.map((n) => n.value),
        'the newest version still claims 400, and it is spent'
      ).toEqual([400n]);
      expect(r.unexplained).toHaveLength(0);
    });

    it('A SETTLEMENT A VERSION WROTE DOWN OUTLIVES THE COIN: once the chain holds none of the descriptions, the recorded answer is reported, and nothing proposed changes', async () => {
      const versions = [
        { version: 1, notes: asNotes([FIRST, { ...SECOND, value: 999n }]) },
        { version: 2, notes: asNotes([FIRST, SECOND]) }
      ];
      /* While the coin is held, the chain settles it, and that answer is what a rebuild writes into its version. */
      const before = rebuildWith(versions, {});
      expect(before.settled[0]!.chainHolds?.value).toBe(400n);
      const recorded = [...versions, { version: 3, notes: asNotes([FIRST, SECOND]), settled: before.settled }];

      /* SECOND is spent: the chain now holds neither 400 nor 999 under its nonce. */
      const c = change(0n, 94);
      const run = await approvedRun([{ to: ALICE, amount: 400n, nonce: 0xfd }], c);
      await pay(run, c, 0, ALICE, 400n, 0xfd);
      const after = rebuildWith(recorded, {});
      expect(after.settled[0]!.chainHolds, 'the chain cannot answer any more').toBeUndefined();
      expect(
        after.settled[0]!.heldWhenFiled,
        'RED WHEN: what an earlier rebuild worked out is not read back, so once the coin is spent the record of which description was right survives only in an old screen'
      ).toEqual({ version: 3, token: SECOND.token, value: 400n });
      const unrecorded = rebuildWith(versions, {});
      expect(
        unrecorded.settled[0]!.heldWhenFiled,
        'RED WHEN: an answer is reported that no version wrote down'
      ).toBeUndefined();
      expect(
        [after.held, after.stale.map((n) => n.value), after.unexplained],
        "RED WHEN: a recorded answer changes what is proposed to the chain, which is the chain's to decide"
      ).toEqual([unrecorded.held, unrecorded.stale.map((n) => n.value), unrecorded.unexplained]);

      /* A recorded answer naming a coin no record here describes is not reported. */
      const forged = rebuildWith(
        [
          ...versions,
          {
            version: 3,
            notes: asNotes([FIRST, SECOND]),
            settled: [
              { nonce: SECOND.nonce, chainHolds: { token: SECOND.token, value: 555n, records: [] }, setAside: [] }
            ]
          }
        ],
        {}
      );
      expect(
        forged.settled[0]!.heldWhenFiled,
        'RED WHEN: a written answer about a coin none of these records describes is believed'
      ).toBeUndefined();
    });

    it('a JOURNAL line that disagrees with the pool is settled by the chain either way round, and the attempt it records is still replayed from its own line', () => {
      const r = rebuildWith([{ version: 3, notes: asNotes([FIRST, SECOND]) }], {
        payments: [{ spent: { ...SECOND, value: 999n }, amount: 10n }]
      });
      expect(r.settled).toEqual([
        {
          nonce: SECOND.nonce,
          chainHolds: { token: SECOND.token, value: 400n, records: [{ kind: 'pool version', version: 3 }] },
          setAside: [{ token: SECOND.token, value: 999n, records: [{ kind: 'payment journal' }] }]
        }
      ]);
      expect(r.held.map((n) => [n.nonce, n.value])).toEqual([
        [FIRST.nonce, 1_000n],
        [SECOND.nonce, 400n]
      ]);

      /* The other way round: a deposit record the chain holds, and a NEWEST version that says 401. */
      const other = rebuildWith([{ version: 5, notes: asNotes([FIRST, { ...SECOND, value: 401n }]) }], {
        named: chainDeposits()
      });
      expect(other.settled).toEqual([
        {
          nonce: SECOND.nonce,
          chainHolds: { token: SECOND.token, value: 400n, records: [{ kind: 'company records' }] },
          setAside: [{ token: SECOND.token, value: 401n, records: [{ kind: 'pool version', version: 5 }] }]
        }
      ]);
      expect(
        other.held.find((n) => n.nonce === SECOND.nonce)?.value,
        "RED WHEN: the version is preferred because it is the pool, when the chain holds the deposit record's coin"
      ).toBe(400n);
      const written = whatTheRebuildWrites({
        versions: [{ version: 5, notes: asNotes([FIRST, { ...SECOND, value: 401n }]) }],
        held: other.held,
        alsoDropStaleNotes: false,
        found: []
      });
      expect(written.notes.filter((n) => n.nonce === SECOND.nonce).map((n) => n.value)).toEqual([400n]);

      /* The same value in another colour is another description, not the same one. */
      const OTHER = toHex(bytes(0x9c));
      const colours = rebuildWith([{ version: 1, notes: asNotes([FIRST, SECOND]) }], {
        named: [{ ...SECOND, token: OTHER }]
      });
      expect(
        colours.settled,
        'RED WHEN: two descriptions of one nonce that differ only in colour are taken for the same coin, so the one the chain does not hold is never set aside'
      ).toEqual([
        {
          nonce: SECOND.nonce,
          chainHolds: { token: SECOND.token, value: 400n, records: [{ kind: 'pool version', version: 1 }] },
          setAside: [{ token: OTHER, value: 400n, records: [{ kind: 'company records' }] }]
        }
      ]);

      /* A payment line whose spent note is set aside is still an attempt: its change is proposed from the line. */
      const c1 = changeNoteOf({ ...SECOND, value: 999n }, 10n, under())!;
      const withChange = reconcileVaultPool({
        vault: vaultAddr as Hex,
        chain: [...chainNotes(), held(c1)],
        versions: [{ version: 3, notes: asNotes([FIRST, SECOND]) }],
        attempted: { payments: [{ spent: { ...SECOND, value: 999n }, amount: 10n }] },
        circuits: vaultCircuits,
        nonceSecrets: nonceSecrets()
      });
      expect(
        withChange.held.map((n) => n.value),
        'RED WHEN: settling a nonce drops the attempt recorded against its set-aside description, so a change note that line names becomes unexplained'
      ).toContain(989n);
      expect(withChange.unexplained).toHaveLength(0);
    });
  }
);
