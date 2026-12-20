/**
 * A deposit's coin chosen on the device, against in-memory stores; the same journey over the real route, with a rebuild
 * and a spend, is `contracts/test/a-deposit-made-on-the-device.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import type { Hex } from '../../../src/core/crypto.js';
import {
  newNonceSecret,
  openNonceSecrets,
  recordsKeypairFrom,
  rotateNonceSecret,
  startNonceSecret,
  startNonceSecretAgain
} from '../../../src/midnight/company-nonce-secret.js';
import type { WireRecord } from '../../../src/midnight/sealed-record-wire.js';
import { DepositJournalInStore } from '../../../src/midnight/vault-journal.js';
import { MemorySealedPoolStore, type PoolSigner } from '../../../src/midnight/vault-pool.js';
import { aSeat, readerOf } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import {
  depositCoinOnThisDevice,
  type DepositCoinRead,
  type DeviceRecords,
  type DeviceSigner,
  fileTheChainsSecretAsTheNewest,
  startVaultNonceSecretAgainOnThisDevice,
  startVaultNonceSecretOnThisDevice,
  VaultSecretBeingChanged
} from './deposit-on-device.js';

const VAULT = 'ab'.repeat(32) as Hex;
const TOKEN = 'aa'.repeat(32) as Hex;
/* A signer: their seat, whose leaf is their signer id, and their device holding the opener of the seat's own copies. */
const person = (fill: number) => {
  const w = recordsKeypairFrom(new Uint8Array(32).fill(fill));
  const seat = aSeat(fill);
  return {
    seat,
    reader: readerOf(seat),
    me: {
      signerId: seat.seat,
      wrappingSecret: w.secret,
      companyKey: new Uint8Array(32).fill(fill),
      ownCopy: seat.open
    } as DeviceSigner,
    who: { id: seat.seat, wrappingPublicKey: w.publicKey } as PoolSigner
  };
};
const storesFor = (): { records: DeviceRecords; kept: Map<WireRecord, MemorySealedPoolStore> } => {
  const kept = new Map<WireRecord, MemorySealedPoolStore>();
  return { kept, records: (r) => kept.get(r) ?? kept.set(r, new MemorySealedPoolStore()).get(r)! };
};
/** What the chain shows for a new deposit into a vault with no signer removed. */
const COIN = { nonce: 'ee'.repeat(32) as Hex, token: TOKEN, value: 70n };
const shown = (over: Partial<DepositCoinRead> = {}): DepositCoinRead => ({
  coin: COIN,
  sender: 5n,
  secretMadeAt: 0,
  removals: 0,
  ...over
});

describe("a deposit's coin, chosen on the device", () => {
  it('FILES THE COIN THE CHAIN SHOWS AS A SEALED LINE, for every signer, and hands the read back', async () => {
    const ada = person(1);
    const bo = person(2);
    const { records, kept } = storesFor();
    const read = shown();
    const byBo = await depositCoinOnThisDevice({
      vault: VAULT,
      me: bo.me,
      signers: async () => [ada.who, bo.who],
      records,
      chain: read
    });
    expect(byBo, 'RED WHEN: the device builds on a coin other than the one it filed').toEqual({
      ...read,
      journalled: true
    });
    expect(
      await kept.get('deposit-journal')!.versions(VAULT),
      'RED WHEN: the line is not filed before the coin is handed back'
    ).toHaveLength(1);
    expect(
      JSON.stringify(await kept.get('deposit-journal')!.versions(VAULT)),
      'RED WHEN: the line is filed in the clear'
    ).not.toContain(read.coin.nonce);
    const opened = await new DepositJournalInStore(
      records('deposit-journal'),
      VAULT,
      { id: ada.me.signerId, wrappingSecret: ada.me.wrappingSecret },
      async () => [ada.who, bo.who]
    ).open();
    expect(
      opened.attempts.map((a) => a.nonce),
      'RED WHEN: a signer other than the depositor cannot read the line, or it names another coin'
    ).toEqual([read.coin.nonce]);
  });

  it("DEPOSITS WHEN THE LINE CANNOT BE FILED: the line is for the check panel, and the coin is the chain's", async () => {
    const bo = person(2);
    const refusing = new (class extends MemorySealedPoolStore {
      override async put(): Promise<void> {
        throw new Error('the service refused the line');
      }
    })();
    const read = shown();
    const chosen = await depositCoinOnThisDevice({
      vault: VAULT,
      me: bo.me,
      signers: async () => [bo.who],
      records: () => refusing,
      chain: read
    });
    /* RED WHEN: a store that refuses or is gone stops a deposit whose coin and record are the chain's. */
    expect(chosen).toEqual({ ...read, journalled: false });
  });

  it('REFUSES A SECOND SECRET FOR A VAULT THAT HAS ONE, and a first one for a vault that already made coins', async () => {
    const ada = person(1);
    const { records } = storesFor();
    await expect(
      startVaultNonceSecretOnThisDevice(VAULT, [ada.reader], records, new Set(['made'])),
      'RED WHEN: a vault that already holds money and has lost its secret is given a new one, and every earlier deposit loses its name'
    ).rejects.toThrow(/already made coins for this vault/);
    expect(await records('nonce-secret').versions(VAULT)).toEqual([]);
    await startVaultNonceSecretOnThisDevice(VAULT, [ada.reader], records, new Set());
    await expect(startVaultNonceSecretOnThisDevice(VAULT, [ada.reader], records, new Set())).rejects.toThrow(
      /already has a nonce secret/
    );
  });

  it('HANDS BACK THE RECORD IT MADE, so the device that made the secret builds on that and not on what is read back', async () => {
    const ada = person(1);
    const { records } = storesFor();
    const made = await startVaultNonceSecretOnThisDevice(VAULT, [ada.reader], records, new Set());
    /* RED WHEN: what is handed back is not the record filed. */
    expect(made).toEqual(await records('nonce-secret').get(VAULT));
  });

  it('A FRESH FIRST SECRET IS FILED AS THE NEXT VERSION, ONLY OVER THE VERSION READ, AND NEVER FOR A VAULT WITH MONEY', async () => {
    const ada = person(1);
    const bo = person(2);
    const { records } = storesFor();
    const first = await startVaultNonceSecretOnThisDevice(VAULT, [ada.reader, bo.reader], records, new Set());
    const opened = (r: Awaited<typeof first>, who = ada) => openNonceSecrets(r, VAULT, who.seat);
    /* RED WHEN: a vault the chain has made coins for has its secret replaced, and its deposits lose their names. */
    await expect(
      startVaultNonceSecretAgainOnThisDevice(VAULT, [bo.reader, ada.reader], records, new Set(['made']), first)
    ).rejects.toThrow(/already made coins for this vault/);
    const again = await startVaultNonceSecretAgainOnThisDevice(
      VAULT,
      [bo.reader, ada.reader],
      records,
      new Set(),
      first
    );
    /* RED WHEN: the fresh secret is the one before, or is not the newest version, or is not one epoch, or misses a signer. */
    expect(again.version).toBe(2);
    expect(await records('nonce-secret').get(VAULT)).toEqual(again);
    expect(opened(again).secrets).toHaveLength(1);
    expect(opened(again).secrets[0]).not.toBe(opened(first).secrets[0]);
    expect(opened(again, bo).secrets).toEqual(opened(again).secrets);
    /* RED WHEN: a fresh secret is anything but newly random - worked out from the vault or the record before, say. */
    const twice = [0, 1].map(() => opened(startNonceSecretAgain(first, VAULT, [ada.reader])).secrets[0]);
    expect(twice[0]).not.toBe(twice[1]);
    /* RED WHEN: a fresh secret is filed over a version the device did not read - somebody filed another since. */
    await expect(startVaultNonceSecretAgainOnThisDevice(VAULT, [bo.reader], records, new Set(), first)).rejects.toThrow(
      /another secret was filed for this vault/
    );
    expect(await records('nonce-secret').versions(VAULT)).toHaveLength(2);
    /* RED WHEN: a record of another vault is taken as the one a fresh secret follows. */
    const other = storesFor();
    const elsewhere = await startVaultNonceSecretOnThisDevice(
      'cd'.repeat(32) as Hex,
      [ada.reader],
      other.records,
      new Set()
    );
    await other.records('nonce-secret').put(VAULT, startNonceSecret(VAULT, [ada.reader]));
    await expect(
      startVaultNonceSecretAgainOnThisDevice(VAULT, [ada.reader], other.records, new Set(), {
        ...elsewhere,
        version: 1
      })
    ).rejects.toThrow(/is not this vault's, so nothing is written/);
  });

  it("REFUSES A DEPOSIT WHILE THE ACCOUNT'S REMOVAL COUNT IS PAST THE ONE THE SECRET WAS MADE UNDER, before the journal", async () => {
    const ada = person(1);
    const { records, kept } = storesFor();
    const deposit = (over: Partial<DepositCoinRead>) =>
      depositCoinOnThisDevice({
        vault: VAULT,
        me: ada.me,
        signers: async () => [ada.who],
        records,
        chain: shown(over)
      });
    await expect(
      deposit({ secretMadeAt: 1, removals: 2 }),
      'RED WHEN: a deposit is made under a secret a signer who left may still hold'
    ).rejects.toBeInstanceOf(VaultSecretBeingChanged);
    expect(kept.get('deposit-journal'), 'RED WHEN: a refused deposit leaves a journal line').toBeUndefined();
    await expect(
      deposit({ secretMadeAt: 0, removals: 1 }),
      'RED WHEN: the check misses a secret made before the first removal'
    ).rejects.toBeInstanceOf(VaultSecretBeingChanged);
    await expect(
      deposit({ removals: Number.NaN }),
      'RED WHEN: a deposit goes ahead with the count unread'
    ).rejects.toThrow(/was not read from the chain/);
    await expect(
      deposit({ secretMadeAt: -1 }),
      'RED WHEN: a deposit goes ahead with the secret count unread'
    ).rejects.toThrow(/was not read from the chain/);
    expect(
      (await deposit({ secretMadeAt: 2, removals: 2 })).coin,
      "RED WHEN: a secret made under the account's count is refused"
    ).toBe(COIN);
    expect(
      (await deposit({ secretMadeAt: 3, removals: 2 })).secretMadeAt,
      'RED WHEN: a secret made under a higher count is refused'
    ).toBe(3);
  });

  it('NEVER FILES AGAIN A VERSION THAT WOULD DROP AN EPOCH A NEWER ONE HOLDS, whatever a stale read says the chain holds', async () => {
    const ada = person(1);
    const { records, kept } = storesFor();
    const by = ada.seat;
    const me = [ada.reader];
    const store = records('nonce-secret');
    const v1 = startNonceSecret(VAULT, me);
    await store.put(VAULT, v1);
    await store.put(VAULT, rotateNonceSecret(v1, VAULT, by, { remaining: me, leaving: [] }, newNonceSecret(), 0));
    const older = openNonceSecrets(v1, VAULT, by).secrets[0]!;
    expect(
      await fileTheChainsSecretAsTheNewest({
        vault: VAULT,
        me: ada.me,
        records,
        secretIsTheVaults: (s) => s === older
      }),
      'RED WHEN: the version before a rotation is filed over it'
    ).toBe('none-names-it');
    expect((await kept.get('nonce-secret')!.versions(VAULT)).length).toBe(2);
  });

  it("NEVER FILES AGAIN A VERSION OF THE SAME COUNT WHOSE EARLIER SECRET DIFFERS FROM THE NEWER ONE'S", async () => {
    const ada = person(1);
    const { records, kept } = storesFor();
    const by = ada.seat;
    const me = [ada.reader];
    const store = records('nonce-secret');
    const a = startNonceSecret(VAULT, me);
    const ab = rotateNonceSecret(a, VAULT, by, { remaining: me, leaving: [] }, newNonceSecret(), 0);
    const c = startNonceSecretAgain(ab, VAULT, me);
    const cd = rotateNonceSecret(c, VAULT, by, { remaining: me, leaving: [] }, newNonceSecret(), 0);
    for (const v of [a, ab, c, cd]) await store.put(VAULT, v);
    const b = openNonceSecrets(ab, VAULT, by).secrets[1]!;
    expect(
      await fileTheChainsSecretAsTheNewest({ vault: VAULT, me: ada.me, records, secretIsTheVaults: (s) => s === b }),
      'RED WHEN: a version of the same count with a different earlier secret is filed over the newest'
    ).toBe('none-names-it');
    expect((await kept.get('nonce-secret')!.versions(VAULT)).length).toBe(4);
  });
});
