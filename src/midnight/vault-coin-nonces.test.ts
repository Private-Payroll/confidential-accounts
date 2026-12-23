/** The coins a vault makes are named again only with the secret they were made under, against the compiled vault run in
 * process with its account; each named note is then spent, because a note that cannot be spent is not recovered. */
import {
  ACCOUNT_KEYS_ON_DISK,
  ALICE,
  bytes,
  type Coin,
  NEXT_SECRET,
  SECRET,
  secretOf,
  TOKEN_BYTES,
  World
} from 'vaults-contracts/test/a-vault-with-its-account';
import { pureCircuits as V } from 'vaults-contracts/vault';
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { NonceSecretNotTheVaults } from 'vaults-core/midnight/vault-coin-nonces.js';
import { changeCoinOf, paidCoinsTo, type VaultCoin } from 'vaults-core/midnight/vault-coins.js';
import { type Note, smallestNoteCovering } from 'vaults-core/midnight/vault-notes.js';
import { reconcileVaultPool } from 'vaults-core/midnight/vault-pool-reconciled.js';
import { replayVault } from 'vaults-core/midnight/vault-recovery.js';
import { noFurtherNote } from 'vaults-core/midnight/vault-step-notes.js';
import { beforeEach, describe, expect, it } from 'vitest';

const BOB = bytes(0x0b);
const OLD = toHex(SECRET);
const NEW = toHex(NEXT_SECRET);
const WRONG = toHex(secretOf(0x73));
const REFERENCE = bytes(0x40);

const asNotes = (coins: readonly VaultCoin[]): Note[] => coins.map((c) => ({ ...c, index: 0n }));
const vaultCoinOf = (coin: Coin): VaultCoin => ({
  nonce: toHex(coin.nonce),
  token: toHex(coin.color),
  value: coin.value
});

describe.skipIf(!ACCOUNT_KEYS_ON_DISK)(
  'naming the coins a vault made, with the secret each was made under [needs contracts/managed/keys; `npm run compact` builds them]',
  () => {
    let w: World;
    let FIRST: VaultCoin;
    let SECOND: VaultCoin;

    const chainNotes = (): Hex[] => [...w.ledger.notes].map((c) => toHex(c));
    const commitmentNow = (): Hex => toHex(w.ledger.nonceCommitment);
    const splitJournal = (): Map<Hex, Hex> => new Map([...w.ledger.splitJournal].map(([k, v]) => [toHex(k), toHex(v)]));
    const spending = (notes: readonly Note[], amount: bigint): Note => {
      const n = smallestNoteCovering(notes, toHex(TOKEN_BYTES), amount);
      if (n === undefined) throw new Error(`the test pool has no note covering ${amount}`);
      w.priv = { ...w.priv, coin: { nonce: fromHex(n.nonce), color: fromHex(n.token), value: n.value, mt_index: 0n } };
      return n;
    };
    const pay = async (notes: readonly Note[], to: Uint8Array, amount: bigint, seed: number) => {
      spending(notes, amount);
      const leaves = [
        { details: toHex(V.payoutDetails(to, TOKEN_BYTES, amount, REFERENCE)), nonce: toHex(bytes(seed)) }
      ];
      const run = await w.approved(leaves, [amount], seed);
      await w.call('payout', run.runOf(0), to, TOKEN_BYTES, amount, REFERENCE, noFurtherNote());
      return w.lastZswap;
    };
    const split = async (notes: readonly Note[], amount: bigint, seed: number) => {
      const n = spending(notes, amount);
      const spent = V.noteNullifierOf(w.self, { nonce: fromHex(n.nonce), color: fromHex(n.token), value: n.value });
      const leaves = [
        { details: toHex(V.splitDetails(w.self, spent, TOKEN_BYTES, amount)), nonce: toHex(bytes(seed)) }
      ];
      const run = await w.approved(leaves, [0n], seed);
      await w.call('splitNote', run.runOf(0), TOKEN_BYTES, amount);
    };
    const changeLeftBy = async (paid: Promise<unknown>) => changeCoinOf(await paid, w.addr)?.value;

    beforeEach(async () => {
      w = await World.make();
      await w.setSecret(SECRET);
      FIRST = vaultCoinOf(await w.deposit({ color: TOKEN_BYTES, value: 1_000n }, 0x77n));
      SECOND = vaultCoinOf(await w.deposit({ color: TOKEN_BYTES, value: 400n }, 0x88n));
    });

    it("A PAYMENT'S CHANGE IS NAMED ONLY WITH THE SECRET IT WAS MADE UNDER, and then it spends", async () => {
      const made = changeCoinOf(await pay(asNotes([FIRST, SECOND]), ALICE, 250n, 0xe1), w.addr);
      const versions = [{ version: 1, notes: asNotes([FIRST, SECOND]) }];
      const attempted = { payments: [{ spent: SECOND, amount: 250n }] };
      const rebuild = (nonceSecrets?: { secrets: Hex[]; commitment: Hex }) =>
        reconcileVaultPool({
          vault: w.addr,
          chain: chainNotes(),
          versions,
          attempted,
          circuits: V,
          ...(nonceSecrets ? { nonceSecrets } : {})
        });

      const named = rebuild({ secrets: [WRONG, OLD], commitment: commitmentNow() });
      expect(
        named.recovered.map((n) => [n.nonce, n.value]),
        'RED WHEN: the change the vault made is not named from the secret it was made under'
      ).toEqual([[made?.nonce, 150n]]);
      expect(
        () => rebuild({ secrets: [WRONG], commitment: commitmentNow() }),
        "RED WHEN: secrets none of which is the vault's are used to name coins rather than refused by name"
      ).toThrow(NonceSecretNotTheVaults);
      const without = rebuild();
      expect(without.unexplained, 'RED WHEN: without the secret a change is still guessed at').toHaveLength(1);
      expect(
        without.unnamedWithoutTheSecret,
        'RED WHEN: a rebuild without the secret does not say which events it could not name'
      ).toEqual([2]);

      await expect(
        changeLeftBy(pay(asNotes(named.held), BOB, 120n, 0xe2)),
        'RED WHEN: the change named again cannot be spent'
      ).resolves.toBe(30n);
    });

    it("A SPLIT'S TWO PIECES ARE NAMED WITH THEIR AMOUNTS FROM THE VAULT'S SPLIT JOURNAL, and the piece spends", async () => {
      await split(asNotes([FIRST, SECOND]), 300n, 0x5a);
      const versions = [{ version: 1, notes: asNotes([FIRST, SECOND]) }];
      const r = reconcileVaultPool({
        vault: w.addr,
        chain: chainNotes(),
        versions,
        circuits: V,
        nonceSecrets: { secrets: [OLD], commitment: commitmentNow() },
        splitJournal: splitJournal()
      });
      expect(
        r.recovered.map((n) => n.value).sort((a, b) => Number(a - b)),
        "RED WHEN: a split's pieces are not both named, with the amount the journal holds"
      ).toEqual([100n, 300n]);
      expect(
        () =>
          reconcileVaultPool({
            vault: w.addr,
            chain: chainNotes(),
            versions,
            circuits: V,
            splitJournal: splitJournal()
          }),
        'RED WHEN: a split journal is read without the secret and its pieces left unnamed in silence'
      ).toThrow(/nonce secret/);

      await expect(
        changeLeftBy(pay(asNotes(r.held), ALICE, 250n, 0xc1)),
        'RED WHEN: the piece named again cannot be spent'
      ).resolves.toBe(50n);
    });

    it('A VAULT WHOSE SECRET WAS ROTATED NAMES WHAT IT MADE UNDER THE OLD SECRET AND THE NEW', async () => {
      const before = await pay(asNotes([SECOND]), ALICE, 250n, 0xa1);
      await w.setSecret(NEXT_SECRET);
      const after = await pay(asNotes([FIRST]), BOB, 100n, 0xa2);
      const versions = [{ version: 1, notes: asNotes([FIRST, SECOND]) }];
      const attempted = {
        payments: [
          { spent: SECOND, amount: 250n },
          { spent: FIRST, amount: 100n }
        ]
      };
      const rebuild = (secrets: Hex[]) =>
        reconcileVaultPool({
          vault: w.addr,
          chain: chainNotes(),
          versions,
          attempted,
          circuits: V,
          nonceSecrets: { secrets, commitment: commitmentNow() }
        });

      expect(
        rebuild([NEW]).held.map((n) => n.value),
        'RED WHEN: the change made under the old secret is named with only the new one'
      ).toEqual([900n]);
      const both = rebuild([OLD, NEW]);
      expect(
        both.held.map((n) => n.value).sort((a, b) => Number(a - b)),
        'RED WHEN: a coin made under a secret since rotated is not named'
      ).toEqual([150n, 900n]);
      expect(
        () => rebuild([OLD]),
        "RED WHEN: a record older than the vault's current secret is used rather than refused by name"
      ).toThrow(NonceSecretNotTheVaults);

      const { paid, paidUnsettled } = replayVault({
        vault: w.addr,
        chain: chainNotes(),
        pool: [],
        circuits: V,
        history: [
          { kind: 'deposit', coin: FIRST },
          { kind: 'deposit', coin: SECOND },
          { kind: 'payout', spent: SECOND.nonce, amount: 250n },
          { kind: 'payout', spent: FIRST.nonce, amount: 100n }
        ],
        nonceSecrets: { secrets: [OLD, NEW], commitment: commitmentNow() }
      });
      expect(paidUnsettled, "RED WHEN: the chain's answer about which secret made a payment is not used").toEqual([]);
      expect(paid, 'RED WHEN: a payee coin is named under a secret that did not make it').toEqual([
        ...paidCoinsTo(before, toHex(ALICE)),
        ...paidCoinsTo(after, toHex(BOB))
      ]);

      await expect(
        changeLeftBy(pay(asNotes(both.held), ALICE, 140n, 0xa3)),
        'RED WHEN: the change made under the old secret cannot be spent'
      ).resolves.toBe(10n);
    });
  }
);
