/*
 * A private deposit journals its coin before the call, the product's store keeps what the
 * client wrote, and the circuits take the run, the path and the secret as they stand.
 */
import { pureCircuits as vaultCircuits } from 'vaults-contracts/vault';
import { toHex } from 'vaults-core/core/crypto.js';
import { NoDepositKey } from 'vaults-core/midnight/deposits-on-the-chain.js';
import { sealedOf } from 'vaults-core/midnight/vault-pool.js';
import { aSealedAccount } from 'vaults-core/testing/a-sealed-account-of-members.js';
import { describe, expect, it } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { aCompanyMade } from '../testing/scopes-through-their-checks.js';
import {
  BY,
  EVENTS,
  eventsInUse,
  GBP,
  harness,
  itemAt,
  NIGHT,
  PATH,
  PAYEE,
  payHash,
  payment,
  PUBLIC_PAYEE,
  SECRET,
  VAULT
} from './a-vault-ledger-on-a-fake-chain.test-support.js';

/** A circuit's argument that must be bytes; any other fails the test here. */
const bytesOf = (arg: unknown): Uint8Array => {
  if (!(arg instanceof Uint8Array)) throw new Error('the circuit was not handed bytes');
  return arg;
};
/** A server's notices are not what these tests read. */
const unread = (): void => undefined;

/** Journalling a deposit is the ledger's, not one door's: the coin is recorded before the call, whole, and a ledger
 * with nowhere to record it refuses rather than deposits. */
describe('a private deposit journals its coin before the call', () => {
  const MONEY = { token: GBP, value: 500n };

  it('REFUSES A VAULT CARRYING ITS OWN RETIRED MARK BEFORE ANY COIN IS JOURNALLED OR ANY CALL MADE', async () => {
    const { ledger, depositsJournalled, calls } = harness({ notes: [], retired: true });
    /* RED WHEN: a private deposit into a retired vault journals a coin and calls the vault, which refuses it. */
    await expect(ledger.deposit(VAULT, MONEY, BY)).rejects.toThrow(
      /this vault has been retired, so it takes no more money/
    );
    expect(depositsJournalled).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('records the coin it is about to create, whole, BEFORE the deposit call and before the pool write', async () => {
    const { ledger, depositsJournalled, calls, current, depositedNonce } = harness({ notes: [] });
    await ledger.deposit(VAULT, MONEY, BY);
    expect(depositsJournalled).toHaveLength(1);
    expect(
      itemAt(depositsJournalled, 0).callsMadeSoFar,
      "RED WHEN: the deposit's line is written after the call -- a nonce recorded after the money moved is not on disk when the process stops in between, which is the only moment this record exists for"
    ).toBe(0);
    expect(itemAt(depositsJournalled, 0).savesMadeSoFar).toBe(0);
    expect(calls.map((c) => c.circuit)).toEqual(['deposit']);
    expect(
      itemAt(depositsJournalled, 0).coin,
      'RED WHEN: the line is not the coin the call creates -- a different nonce or value names a note the chain never held, and the real one stays unnameable'
    ).toEqual({ nonce: depositedNonce(), ...MONEY });
    expect(Number.isNaN(Date.parse(itemAt(depositsJournalled, 0).attemptedAt))).toBe(false);
    expect(current().notes.map((n) => n.nonce)).toEqual([depositedNonce()]);
  });

  it("REFUSES, AND FILES NOTHING, when the vault's secret has no deposit key on the chain", async () => {
    const { ledger, depositsJournalled, calls } = harness({ notes: [], depositKey: 'none' });
    await expect(
      ledger.deposit(VAULT, MONEY, BY),
      'RED WHEN: a coin is made with no deposit key on the chain, so its signers could never open its record'
    ).rejects.toBeInstanceOf(NoDepositKey);
    expect(depositsJournalled).toHaveLength(0);
    expect(calls).toEqual([]);
  });

  it('REFUSES a private deposit by name when the ledger has nowhere to write the coin, and calls nothing', async () => {
    const { ledger, calls, saves } = harness({ notes: [], depositJournal: 'none' });
    await expect(
      ledger.deposit(VAULT, MONEY, BY),
      'RED WHEN: a ledger built without a deposit journal deposits anyway -- the first private deposit through any caller but the door reopens the crash window with nothing red'
    ).rejects.toThrow(/nowhere to write it/);
    await expect(
      ledger.deposit(VAULT, MONEY, BY),
      'RED WHEN: the refusal stops naming what resolves it, in terms the reader can act on'
    ).rejects.toThrow(/Construct the ledger with a deposit journal/);
    expect(calls, 'RED WHEN: the refusal arrives after the call').toEqual([]);
    expect(saves).toHaveLength(0);
  });

  it('a deposit journal that cannot be written STOPS the deposit with nothing spent', async () => {
    const { ledger, calls, saves } = harness({ notes: [], depositJournal: 'refuses' });
    await expect(ledger.deposit(VAULT, MONEY, BY)).rejects.toThrow(/deposit journal cannot be written/);
    expect(calls, 'RED WHEN: a journal failure is swallowed and the deposit goes ahead unjournalled').toEqual([]);
    expect(saves).toHaveLength(0);
  });

  it('a deposit of nothing journals NOTHING: the pre-flight comes first', async () => {
    const { ledger, depositsJournalled, calls } = harness({ notes: [] });
    await expect(ledger.deposit(VAULT, { token: GBP, value: 0n }, BY)).rejects.toThrow(/not a deposit/);
    expect(calls).toEqual([]);
    expect(
      depositsJournalled,
      'RED WHEN: the line is written before the pre-flight, so every refused deposit leaves a line naming a coin nobody tried to make'
    ).toHaveLength(0);
  });

  it('a PUBLIC deposit writes no deposit line and needs no deposit journal', async () => {
    const { ledger, depositsJournalled, calls } = harness({ poolThrows: true, depositJournal: 'none' });
    await ledger.depositUnshielded(VAULT, { token: NIGHT, amount: 10n }, BY);
    expect(calls.map((c) => c.circuit)).toEqual(['depositUnshielded']);
    expect(
      depositsJournalled,
      'RED WHEN: a public deposit is journalled or refused for want of a journal -- it creates no note'
    ).toHaveLength(0);
  });

  it('a PRIVATE PAYMENT needs no deposit journal, and a deposit needs no payment journal', async () => {
    const paying = harness({ depositJournal: 'none' });
    await expect(paying.ledger.payout(VAULT, payment(100n), BY, EVENTS, SECRET)).resolves.toBeDefined();
    const depositing = harness({ notes: [], journal: 'none' });
    await expect(depositing.ledger.deposit(VAULT, MONEY, BY)).resolves.toBeDefined();
    expect(depositing.depositsJournalled).toHaveLength(1);
  });
});

/* A pool created, deposited into and paid from through `VaultLedger` with every record in the product's database,
 * then read back and rebuilt by a second connection that shares nothing with the first. */
describe("the product's store, from where a person stands", () => {
  it('CREATES, DEPOSITS AND PAYS through the ledger with every record in the database, and a second connection rebuilds the vault from them', async () => {
    const { default: postgres } = await import('postgres');
    const { openVaultRecords, NOTHING_IS_KEPT_ELSEWHERE } = await import('../db/vault-records.js');
    const { SealedNotePool, openPool } = await import('vaults-core/midnight/vault-pool.js');
    const { PaymentJournalInStore, DepositJournalInStore, attemptsFromJournalVersions } =
      await import('vaults-core/midnight/vault-journal.js');
    const { reconcileVaultPool } = await import('vaults-core/midnight/vault-pool-reconciled.js');
    const { commitmentForNote } = await import('vaults-core/midnight/vault-recovery.js');
    const { newWrappingKeypair } = await import('vaults-core/core/crypto.js');

    const k = newWrappingKeypair();
    const signers = async () => [{ id: 'kc', wrappingPublicKey: k.publicKey }];
    const opener = { id: 'kc', wrappingSecret: k.secret };
    const { sql, url } = await freshDatabase();
    const store = await PostgresStore.open(sql);
    const c1 = await aCompanyMade(store, aSealedAccount('c1', ['kc']));
    const kept = {
      accountId: 'c1',
      vault: VAULT,
      deployedAt: 'now',
      deployRef: 'tx',
      intended: { committee: [], threshold: 1 }
    };
    await store.at(c1).write((ops) => ops.putCompanyVault(kept, 0));
    const one = postgres(url, { onnotice: unread });
    const other = postgres(url, { onnotice: unread });
    try {
      const records = (await openVaultRecords(one, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).under(c1);
      const h = harness({
        notes: [],
        poolExists: false,
        keptIn: {
          pool: new SealedNotePool(records.of('pool'), { signerId: 'kc', wrappingSecret: k.secret }, signers),
          payments: new PaymentJournalInStore(records.of('payment-journal'), VAULT, opener, signers),
          deposits: new DepositJournalInStore(records.of('deposit-journal'), VAULT, opener, signers)
        }
      });

      await h.ledger.openPool(VAULT);
      await h.ledger.deposit(VAULT, { token: GBP, value: 500n }, BY, eventsInUse);
      const DERIVED = h.depositedNonce();
      const paid = await h.ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
      if (paid.kind !== 'shielded') throw new Error('a private payee was paid through another door');
      expect(paid.spentNote).toBe(DERIVED);

      /* A second connection, and a store object that shares nothing with the one that wrote. */
      const theirs = (await openVaultRecords(other, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE })).under(c1);
      const versions = await theirs.of('pool').versions(VAULT);
      expect(
        versions.map((v) => v.version),
        'RED WHEN: the pool the client created, deposited into and paid from is not the record the database holds - one version per write'
      ).toEqual([1, 2, 3]);
      const now = openPool(sealedOf(versions[2]!), 'kc', k.secret);
      expect(
        now.notes.map((n) => [n.value, n.createdIn]),
        'RED WHEN: the change note the payment made is not what the store now says the vault holds'
      ).toEqual([[300n, payHash(1)]]);

      const attempted = attemptsFromJournalVersions({
        payments: await theirs.of('payment-journal').versions(VAULT),
        opener
      });
      const lines = (await new DepositJournalInStore(theirs.of('deposit-journal'), VAULT, opener, signers).open())
        .attempts;
      expect(
        lines.map(({ nonce, token, value }) => ({ nonce, token, value })),
        'RED WHEN: the deposit was made without its coin written down first, in the store'
      ).toEqual([{ nonce: DERIVED, token: GBP, value: 500n }]);
      expect(
        attempted.payments,
        'RED WHEN: the payment moved money without its amount written down first, in the store'
      ).toEqual([{ spent: { nonce: DERIVED, token: GBP, value: 500n }, amount: 200n }]);

      /* And the rebuild, from nothing but what the store holds and what the chain holds. */
      const change = now.notes[0]!;
      const rebuilt = reconcileVaultPool({
        vault: VAULT,
        chain: [commitmentForNote(vaultCircuits, VAULT, change)],
        versions: versions.map((v) => ({ version: v.version, notes: openPool(sealedOf(v), 'kc', k.secret).notes })),
        attempted,
        circuits: vaultCircuits
      });
      expect(rebuilt.held.map((n) => n.value)).toEqual([300n]);
      expect(rebuilt.unexplained).toEqual([]);
    } finally {
      await one.end({ timeout: 2 });
      await other.end({ timeout: 2 });
    }
  });
});

/* Both payment circuits take the run as one value: a field dropped or swapped is a payment the account refuses after
 * a proof and a fee, and a secret not handed over is a private payment that cannot be proved. */
describe('the run, the path and the secret, as the vault circuits take them', () => {
  const expectedRun = () => ({
    terms: {
      proposal: Buffer.from('11'.repeat(32), 'hex'),
      runVault: Buffer.from(VAULT, 'hex'),
      root: Buffer.from('22'.repeat(32), 'hex'),
      payees: 3n,
      opensAt: 1_800_000_000n,
      closesAt: 1_800_604_800n,
      required: 2n,
      salt: Buffer.from('33'.repeat(32), 'hex')
    },
    nonce: Buffer.from('66'.repeat(32), 'hex'),
    asset: Buffer.from(GBP, 'hex'),
    path: PATH
  });
  const asPlain = (run: unknown): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(run ?? {}).map(([k, v]) => [
        k,
        v instanceof Uint8Array ? toHex(v) : k === 'terms' ? asPlain(v) : v
      ])
    );

  it("a private payment hands the circuit the whole run, the payee, and the vault's current secret", async () => {
    const { ledger, calls, secretsRead } = harness();
    await ledger.payout(VAULT, payment(200n), BY, EVENTS, SECRET);
    const call = calls.find((c) => c.circuit === 'payout')!;
    /* RED WHEN a field of the run is dropped, renamed, swapped with another, or a step of the path is lost or rewritten. */
    expect(asPlain(call.args[0])).toEqual(asPlain(expectedRun()));
    /* RED WHEN the recipient, token, amount or blinding moves, or is taken from somewhere other than the payment. */
    expect([
      toHex(bytesOf(call.args[1])),
      toHex(bytesOf(call.args[2])),
      call.args[3],
      toHex(bytesOf(call.args[4]))
    ]).toEqual([PAYEE.coinPublicKey, GBP, 200n, '55'.repeat(32)]);
    /* RED WHEN the secret the caller supplied is not the one the circuit is handed. */
    expect(secretsRead).toEqual([SECRET]);
  });

  it('a public payment hands its circuit the same run, and never reads a secret', async () => {
    const { ledger, calls, secretsRead } = harness({ poolThrows: true });
    await ledger.payout(VAULT, { ...payment(200n), payee: PUBLIC_PAYEE, token: NIGHT }, BY);
    const call = calls.find((c) => c.circuit === 'payoutUnshielded')!;
    /* RED WHEN the public payment builds its run differently from the private one. */
    expect(asPlain(call.args[0])).toEqual(asPlain(expectedRun()));
    /* RED WHEN the token, amount or blinding moves on the public path. */
    expect([toHex(bytesOf(call.args[2])), call.args[3], toHex(bytesOf(call.args[4]))]).toEqual([
      NIGHT,
      200n,
      '55'.repeat(32)
    ]);
    expect(secretsRead).toEqual([]);
  });

  it('REFUSES a private payment given no nonce secret, before a note is chosen or anything is written down', async () => {
    const { ledger, calls, saves, journalled } = harness();
    /* RED WHEN a private payment goes ahead, or reaches the journal, without the vault's secret. */
    await expect(ledger.payout(VAULT, payment(200n), BY, EVENTS)).rejects.toThrow(
      /none was given\. Nothing is proved or paid\. Open the company\x27s nonce secret/
    );
    expect(calls).toEqual([]);
    expect(saves).toEqual([]);
    expect(journalled).toEqual([]);
  });

  it('REFUSES a secret that is not 32 bytes, or is all zeros, before anything is written down', async () => {
    for (const bad of ['51'.repeat(31), '00'.repeat(32), 'zz'.repeat(32)]) {
      const { ledger, calls, journalled } = harness();
      /* RED WHEN a secret of the wrong shape is passed through to the circuit. */
      await expect(ledger.payout(VAULT, payment(200n), BY, EVENTS, bad), bad).rejects.toThrow(/not a 32-byte secret/);
      expect(calls).toEqual([]);
      expect(journalled).toEqual([]);
    }
  });

  it('REFUSES a path that is not sixteen steps, on either kind of payment, before anything is called', async () => {
    for (const p of [
      { ...payment(200n), path: PATH.slice(1) },
      { ...payment(200n), payee: PUBLIC_PAYEE, token: NIGHT, path: [...PATH, PATH[0]!] }
    ]) {
      const { ledger, calls, journalled } = harness({ poolThrows: p.payee === PUBLIC_PAYEE });
      /* RED WHEN a path of the wrong length is handed to either circuit. */
      await expect(ledger.payout(VAULT, p, BY, EVENTS, SECRET)).rejects.toThrow(
        /path in the run's sum tree has 16 steps/
      );
      expect(calls).toEqual([]);
      expect(journalled).toEqual([]);
    }
  });

  it('REFUSES a step that is not a node, a sum and a side', async () => {
    const { ledger, calls } = harness();
    const broken = PATH.map((step, d) => (d === 5 ? { ...step, siblingSum: 7 } : step));
    /* RED WHEN a step of the wrong shape is passed through to the circuit. */
    await expect(
      // @ts-expect-error a sum that is not a bigint, as a page's wire may carry one
      ledger.payout(VAULT, { ...payment(200n), path: broken }, BY, EVENTS, SECRET)
    ).rejects.toThrow(/step 5 of this payee's path is not a node, a sum and a side/);
    expect(calls).toEqual([]);
  });
});
