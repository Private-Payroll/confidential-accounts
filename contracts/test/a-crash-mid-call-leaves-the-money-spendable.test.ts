/** A vault's pool lost to a crash mid-call is rebuilt by replaying its history against the chain's note set, which
 * decides what is live in either crash window; every note the replay names must spend. */
import { type Hex, toHex } from 'vaults-core/core/crypto.js';
import { changeCoinOf, paidCoinsTo } from 'vaults-core/midnight/vault-coins.js';
import { paidCoinOf } from 'vaults-core/midnight/vault-made-coins.js';
import { replayVault, type VaultEvent } from 'vaults-core/midnight/vault-recovery.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { ledger as vaultLedger, pureCircuits as vaultCircuits } from '../managed-vault/contract/index.js';
import {
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  approvedRun,
  asNotes,
  aVaultHoldingTwoDeposits,
  BOB,
  bytes,
  CAROL,
  chainNotes,
  deposit,
  FIRST,
  held,
  nonceSecrets,
  OPENING,
  pay,
  poolHolds,
  recover,
  SECOND,
  splitOff,
  TOKEN_BYTES,
  under,
  vaultAddr,
  vaultState
} from './a-vault-whose-pool-is-lost.js';
import { change } from './simulator.js';

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'a vault whose pool is gone after a crash mid-call, and the chain that still knows [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    beforeEach(aVaultHoldingTwoDeposits);

    /* deposit */

    it('WINDOW TWO, DEPOSIT: the chain took the note, the pool never learned — and it SPENDS', async () => {
      /* The deposit landed and the process stopped before the pool was saved, so the pool knows only the first note. */
      const poolBeforeCrash = asNotes([FIRST]);

      const r = recover(OPENING, poolBeforeCrash);
      expect(r.held).toHaveLength(2);
      expect(r.recovered).toHaveLength(1);
      expect(r.recovered[0]!.nonce).toBe(SECOND.nonce);
      expect(r.recovered[0]!.value).toBe(400n);
      expect(r.stale).toHaveLength(0);
      expect(r.unexplained).toHaveLength(0);

      /* The index is NOT recovered, and the shape says so rather than a comment. */
      expect(r.recovered[0]!.index).toBeUndefined();

      /* And now the only proof that counts: pay somebody out of the note nobody
       * had written down. 400 is the smaller note, so a payment of 300 selects it. */
      poolHolds(asNotes(r.held));
      const c = change(0n, 51);
      const run = await approvedRun([{ to: ALICE, amount: 300n, nonce: 0xe1 }], c);
      const paid = await pay(run, c, 0, ALICE, 300n, 0xe1);

      expect(vaultLedger(vaultState).payments).toBe(1n);
      const spentTheRecoveredOne = changeCoinOf(paid.context.callContext.currentZswapLocalState, vaultAddr as Hex);
      expect(spentTheRecoveredOne!.value).toBe(100n);
    });

    it('WINDOW ONE, DEPOSIT: the call never landed, so the chain refuses the note and nothing invents it', async () => {
      /* Submitted and never landed: the history records the deposit and the chain does not hold it, so the replay must
       * not hand back a note the vault cannot spend, which would have every later payment refused. */
      const NEVER_LANDED = { nonce: toHex(bytes(0x99)), token: toHex(TOKEN_BYTES), value: 5_000n };
      const r = recover([...OPENING, { kind: 'deposit', coin: NEVER_LANDED }], asNotes([FIRST, SECOND]));

      expect(r.held.map((n) => n.nonce).sort()).toEqual([FIRST.nonce, SECOND.nonce].sort());
      expect(r.held.some((n) => n.nonce === NEVER_LANDED.nonce)).toBe(false);
      expect(r.recovered).toHaveLength(0);
      expect(r.unexplained).toHaveLength(0);
    });

    /* payout */

    it('WINDOW TWO, PAYOUT: the change is on chain, the pool still holds the spent note — and it SPENDS', async () => {
      /* The payment landed and the pool was not written: the recovery must name the change note nobody wrote down, and
       * mark the spent note stale, since spending it again is refused by the contract's membership check. */
      const c = change(0n, 52);
      const run = await approvedRun([{ to: ALICE, amount: 250n, nonce: 0xd1 }], c);
      await pay(run, c, 0, ALICE, 250n, 0xd1); // spends SECOND (400), change 150

      const poolBeforeCrash = asNotes([FIRST, SECOND]); // never advanced
      const history: VaultEvent[] = [...OPENING, { kind: 'payout', spent: SECOND.nonce, amount: 250n }];

      const r = recover(history, poolBeforeCrash);
      expect(r.stale.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(r.recovered).toHaveLength(1);
      expect(r.recovered[0]!.value).toBe(150n);
      expect(r.recovered[0]!.nonce).not.toBe(SECOND.nonce);
      expect(r.held.map((n) => n.value).sort((x, y) => Number(x - y))).toEqual([150n, 1_000n]);
      expect(r.unexplained).toHaveLength(0);

      /* The change note is spent: a change nonce derived even slightly wrong is not in the contract's pool, and this
       * fails. */
      poolHolds(asNotes(r.held));
      const c2 = change(0n, 53);
      const run2 = await approvedRun([{ to: BOB, amount: 120n, nonce: 0xd2 }], c2);
      await pay(run2, c2, 0, BOB, 120n, 0xd2); // 150 is the smallest that covers it

      expect(vaultLedger(vaultState).payments).toBe(2n);
      const after = chainNotes();
      expect(after).toContain(held({ ...FIRST }));
      expect(after).toHaveLength(2);
    });

    it("WINDOW ONE, PAYOUT: recorded but never landed, so the note the pool spent is still the vault's", async () => {
      /* The history says a payment was made and the chain says the note was never spent: the replay proposes every note
       * that ever existed, so the retired note comes back, because the chain decides. */
      const history: VaultEvent[] = [...OPENING, { kind: 'payout', spent: SECOND.nonce, amount: 250n }];

      const r = recover(history, asNotes([FIRST]));
      expect(r.held.map((n) => n.nonce).sort()).toEqual([FIRST.nonce, SECOND.nonce].sort());
      expect(r.recovered.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(r.unexplained).toHaveLength(0);

      /* And the note that was never really spent still spends. */
      poolHolds(asNotes(r.held));
      const c = change(0n, 54);
      const run = await approvedRun([{ to: CAROL, amount: 400n, nonce: 0xd3 }], c);
      await pay(run, c, 0, CAROL, 400n, 0xd3); // SECOND, exactly
      expect(vaultLedger(vaultState).payments).toBe(1n);
    });

    it('a note spent EXACTLY leaves no change, and the replay does not invent one', async () => {
      /* `payout` inserts the change only when there is some: a pool entry for a zero note is a note the chain does not
       * have. */
      const c = change(0n, 55);
      const run = await approvedRun([{ to: ALICE, amount: 400n, nonce: 0xd4 }], c);
      await pay(run, c, 0, ALICE, 400n, 0xd4);

      const r = recover([...OPENING, { kind: 'payout', spent: SECOND.nonce, amount: 400n }], asNotes([FIRST, SECOND]));

      expect(r.held.map((n) => n.nonce)).toEqual([FIRST.nonce]);
      expect(r.recovered).toHaveLength(0);
      expect(r.stale.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(r.unexplained).toHaveLength(0);
      expect(chainNotes()).toHaveLength(1);
    });

    /* presplit */

    it('WINDOW TWO, PRESPLIT: BOTH halves are recovered, and one of them SPENDS', async () => {
      /* A split removes one note and inserts two. Its sent piece and its remainder take two derivations differing only
       * by a domain suffix, so the evidence is the payment at the end, not a comparison of the two. */
      await splitOff(300n, 0x5a); // splits SECOND (400)

      const r = recover([...OPENING, { kind: 'split', spent: SECOND.nonce, amount: 300n }], asNotes([FIRST, SECOND]));

      expect(r.stale.map((n) => n.nonce)).toEqual([SECOND.nonce]);
      expect(r.recovered.map((n) => n.value).sort((x, y) => Number(x - y))).toEqual([100n, 300n]);
      expect(r.held).toHaveLength(3);
      expect(r.unexplained).toHaveLength(0);

      poolHolds(asNotes(r.held));
      const c = change(0n, 56);
      const run = await approvedRun([{ to: ALICE, amount: 80n, nonce: 0xc1 }], c);
      await pay(run, c, 0, ALICE, 80n, 0xc1); // 100 is the smallest that covers it
      expect(vaultLedger(vaultState).payments).toBe(1n);

      /* And the larger half spends too, so neither derivation is right by luck. */
      const r2 = recover(
        [
          ...OPENING,
          { kind: 'split', spent: SECOND.nonce, amount: 300n },
          { kind: 'payout', spent: r.recovered.find((n) => n.value === 100n)!.nonce, amount: 80n }
        ],
        []
      );
      poolHolds(asNotes(r2.held));
      const c2 = change(0n, 57);
      const run2 = await approvedRun([{ to: BOB, amount: 250n, nonce: 0xc2 }], c2);
      await pay(run2, c2, 0, BOB, 250n, 0xc2); // 300 is the smallest that covers it
      expect(vaultLedger(vaultState).payments).toBe(2n);
    });

    /* what the pool buys, and what is not recoverable at all */

    it('payments against DIFFERENT notes need no order between them', async () => {
      /* A pool has no order between notes, so one stuck payment stalls none behind it: the history with the two
       * payments swapped gives the identical answer. */
      const c = change(0n, 58);
      const run = await approvedRun(
        [
          { to: ALICE, amount: 300n, nonce: 0xb1 },
          { to: BOB, amount: 100n, nonce: 0xb2 }
        ],
        c
      );
      await pay(run, c, 0, ALICE, 300n, 0xb1); // SECOND (400) → change 100
      poolHolds(asNotes([FIRST]));
      await pay(run, c, 1, BOB, 100n, 0xb2); // FIRST (1000) → change 900

      const inOrder: VaultEvent[] = [
        ...OPENING,
        { kind: 'payout', spent: SECOND.nonce, amount: 300n },
        { kind: 'payout', spent: FIRST.nonce, amount: 100n }
      ];
      const swapped: VaultEvent[] = [
        ...OPENING,
        { kind: 'payout', spent: FIRST.nonce, amount: 100n },
        { kind: 'payout', spent: SECOND.nonce, amount: 300n }
      ];

      const a = recover(inOrder, []);
      const b = recover(swapped, []);
      expect(a.held.map((n) => n.value).sort((x, y) => Number(x - y))).toEqual([100n, 900n]);
      expect(b.held.map((n) => n.nonce).sort()).toEqual(a.held.map((n) => n.nonce).sort());
      expect(a.unexplained).toHaveLength(0);
      expect(b.unexplained).toHaveLength(0);
    });

    it('A NOTE NOTHING EXPLAINS IS REPORTED AS SUCH, NEVER GUESSED AT', async () => {
      /* A coin deposited under a secret no filed version records, with this rebuild not handed the deposit's own record:
       * the note is reported as unexplained, and a plausible one is never offered in its place. */
      const OUTSIDER = await deposit(700n, 0x5en);

      const r = recover(OPENING, asNotes([FIRST, SECOND]));
      expect(r.held).toHaveLength(2);
      expect(r.recovered).toHaveLength(0);
      expect(r.unexplained).toEqual([held(OUTSIDER)]);

      /* And it is genuinely the outsider's note, not a mis-derivation of ours. */
      expect(chainNotes()).toContain(held(OUTSIDER));
    });

    it("A PAYEE WHO LOST THEIR PAYSLIP CAN BE SERVED AGAIN, from the payer's history alone", async () => {
      /* A payment built with the wrong encryption key settles into a coin the payee's wallet never shows: the payee's
       * coin falls out of the same replay, which is why every spending event names the note it `spent`. */
      const c = change(0n, 59);
      const run = await approvedRun(
        [
          { to: ALICE, amount: 100n, nonce: 0xa1 },
          { to: BOB, amount: 200n, nonce: 0xa2 }
        ],
        c
      );
      const first = await pay(run, c, 0, ALICE, 100n, 0xa1); // SECOND (400)
      poolHolds(asNotes([FIRST]));
      const second = await pay(run, c, 1, BOB, 200n, 0xa2); // FIRST (1000)

      const alices = paidCoinsTo(first.context.callContext.currentZswapLocalState, toHex(ALICE));
      const bobs = paidCoinsTo(second.context.callContext.currentZswapLocalState, toHex(BOB));

      const { paid } = recover(
        [
          ...OPENING,
          { kind: 'payout', spent: SECOND.nonce, amount: 100n },
          { kind: 'payout', spent: FIRST.nonce, amount: 200n }
        ],
        []
      );

      expect([paid[0]]).toEqual(alices);
      expect([paid[1]]).toEqual(bobs);
    });

    it('the coin that LEAVES and the coin that STAYS are different derivations', () => {
      /* Three derivations, no two the same, two sharing a domain and differing by an argument: neither may stand in for
       * the other. */
      const r = replayVault({
        vault: vaultAddr as Hex,
        chain: [],
        pool: [],
        history: [
          { kind: 'deposit', coin: FIRST },
          { kind: 'payout', spent: FIRST.nonce, amount: 1n }
        ],
        circuits: vaultCircuits,
        nonceSecrets: nonceSecrets()
      });
      const leaving = paidCoinOf(FIRST, 1n, under()).nonce;
      expect(r.paid[0]!.nonce).toBe(leaving);
      expect(leaving).not.toBe(FIRST.nonce);
      /* The staying coin is not on chain here, so it is not in `held` — which is
       * itself the rule: nothing is returned that the chain has not confirmed. */
      expect(r.held).toHaveLength(0);
    });

    it('refuses a history that cannot be true rather than deriving from it', () => {
      const run = (history: VaultEvent[]) => () =>
        replayVault({
          vault: vaultAddr as Hex,
          chain: chainNotes(),
          pool: [],
          history,
          circuits: vaultCircuits,
          nonceSecrets: nonceSecrets()
        });

      /* A note the vault has never held: with a pool, the commonest way a history goes wrong. */
      expect(run([...OPENING, { kind: 'payout', spent: toHex(bytes(0x01)), amount: 1n }])).toThrow(/never held/i);
      /* The same note spent twice — the second spend has nothing to spend. */
      expect(
        run([
          ...OPENING,
          { kind: 'payout', spent: FIRST.nonce, amount: 10n },
          { kind: 'payout', spent: FIRST.nonce, amount: 10n }
        ])
      ).toThrow(/never held|already spent/i);
      expect(run([...OPENING, { kind: 'payout', spent: FIRST.nonce, amount: 5_000n }])).toThrow(/which holds 1000/i);
      expect(run([...OPENING, { kind: 'payout', spent: FIRST.nonce, amount: 0n }])).toThrow(/not a pays/i);
      /* A split has to leave something behind — the contract refuses it, so a
       * history claiming one happened is a history that is wrong. */
      expect(run([...OPENING, { kind: 'split', spent: FIRST.nonce, amount: 1_000n }])).toThrow(
        /leave something behind/i
      );
      /* Two notes cannot share a nonce. */
      expect(run([...OPENING, { kind: 'deposit', coin: FIRST }])).toThrow(/already holds/i);
    });

    it('the rebuilt pool is what the CHAIN holds, not what the history says', async () => {
      /* Every note returned was checked against the set the chain published, so a caller has nothing left to verify. */
      const r = recover(OPENING, []);
      const onChain = new Set(chainNotes());
      expect(r.held).toHaveLength(2);
      for (const n of r.held) {
        expect(onChain.has(n.commitment)).toBe(true);
        expect(n.commitment).toBe(held(n));
      }
    });
  }
);
