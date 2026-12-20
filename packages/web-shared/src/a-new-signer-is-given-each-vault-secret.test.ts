import { describe, expect, it } from 'vitest';

import { openNonceSecrets, startNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { MemorySealedPoolStore, type SealedPoolStore } from '../../../src/midnight/vault-pool.js';
import { aSeat, readerOf } from '../../../src/testing/a-seat-that-opens-its-own-copy.js';
import { type DeviceSigner } from './deposit-on-device.js';
import { giveEachVaultSecretHere } from './vault-secret-given.js';

/* A new signer is given each vault's nonce secret from a signer's own device, with the chain's sealing keys and the records
   in memory and the copies made and opened by the real record code. */
const VAULTS = ['ab'.repeat(32), 'cd'.repeat(32)];

/** A seat, with the sealing key it publishes and the opener of its own copies only its wallet holds. */
const signer = (n: number) => {
  const own = aSeat(n);
  const device: DeviceSigner = {
    signerId: own.seat,
    wrappingSecret: '00'.repeat(32),
    companyKey: new Uint8Array(32).fill(n + 100),
    ownCopy: own.open
  };
  return { seat: own.seat, own, device };
};
const ADA = signer(1);
const CAROL = signer(3);
const DAN = signer(4);

/** A company's records in memory, and the sealing key each seat published on the account. */
const company = (o: { published?: (typeof ADA)[] } = {}) => {
  const stores = new Map<string, MemorySealedPoolStore>();
  const records = (record: string) =>
    stores.get(record) ?? stores.set(record, new MemorySealedPoolStore()).get(record)!;
  /* Every version filed, per vault, so a test counts the puts. */
  const puts: string[] = [];
  const counted = (record: string): SealedPoolStore => {
    const store = records(record);
    return {
      get: (v) => store.get(v),
      versions: (v) => store.versions(v),
      at: (v, version) => store.at(v, version),
      put: async (v, rec) => {
        puts.push(v);
        return store.put(v, rec);
      }
    };
  };
  /* The sealing key each seat published on the account: every seat here published one, unless the test says otherwise. */
  const published = o.published ?? [ADA, CAROL, DAN];
  const sealingKeys = async (_vault: string, seats: readonly string[]) =>
    seats.map((s) => published.find((p) => p.seat === s.toLowerCase())?.own.sealingKey ?? null);
  return { records: counted, puts, sealingKeys };
};
const started = async (c: ReturnType<typeof company>) => {
  for (const v of VAULTS) await c.records('nonce-secret').put(v, startNonceSecret(v, [readerOf(ADA.own)]));
};

const opens = async (c: ReturnType<typeof company>, who: typeof ADA, v: string) =>
  openNonceSecrets((await c.records('nonce-secret').get(v))!, v, who.own).secrets;

describe("a new signer is given each vault's nonce secret", () => {
  /* RED WHEN: a signer lacking a copy cannot open a vault's secret with their own records key after it is given, the secret changes, or a signer who had it loses it. */
  it("every vault, sealed to the sealing key each new signer's seat published on the account, the secret unchanged", async () => {
    const c = company();
    await started(c);
    const was = await Promise.all(VAULTS.map((v) => opens(c, ADA, v)));
    const done = await giveEachVaultSecretHere({
      vaultIds: VAULTS,
      me: ADA.device,
      seats: [CAROL.seat],
      records: c.records,
      sealingKeys: c.sealingKeys
    });
    expect(done).toEqual({ given: VAULTS, had: [], skipped: [] });
    for (const [i, v] of VAULTS.entries()) {
      expect(await opens(c, CAROL, v)).toEqual(was[i]);
      expect(await opens(c, ADA, v)).toEqual(was[i]);
    }
    /* RED WHEN: a vault whose secret every seat named can already open is filed again. */
    expect(
      await giveEachVaultSecretHere({
        vaultIds: VAULTS,
        me: ADA.device,
        seats: [CAROL.seat],
        records: c.records,
        sealingKeys: c.sealingKeys
      })
    ).toEqual({ given: [], had: VAULTS, skipped: [] });
    expect((await c.records('nonce-secret').versions(VAULTS[0]!)).length).toBe(2);
  });

  /* RED WHEN: two signers lacking a vault's secret are given it in two versions, one per signer, instead of one version that admits both. */
  it("files one version per vault for every seat that lacks it, found by the chain's spelling of its seat", async () => {
    const c = company();
    await started(c);
    const was = await Promise.all(VAULTS.map((v) => opens(c, ADA, v)));
    c.puts.length = 0;
    const done = await giveEachVaultSecretHere({
      vaultIds: VAULTS,
      me: ADA.device,
      seats: [CAROL.seat.toUpperCase(), DAN.seat],
      records: c.records,
      sealingKeys: c.sealingKeys
    });
    expect(done).toEqual({ given: VAULTS, had: [], skipped: [] });
    expect(c.puts).toEqual(VAULTS);
    for (const [i, v] of VAULTS.entries()) {
      expect((await c.records('nonce-secret').versions(v)).length).toBe(2);
      expect(await opens(c, CAROL, v)).toEqual(was[i]);
      expect(await opens(c, DAN, v)).toEqual(was[i]);
      /* RED WHEN: a signer who already held the vault's secret loses it when the others are admitted. */
      expect(await opens(c, ADA, v)).toEqual(was[i]);
    }
  });

  /* RED WHEN: a seat that published no sealing key is given a copy no key opens, is passed over without its name, or stops the others. */
  it('gives nothing to a seat that published no sealing key, names it and why, and still gives every other seat its copy', async () => {
    const c = company({ published: [ADA, DAN] });
    await started(c);
    const done = await giveEachVaultSecretHere({
      vaultIds: VAULTS,
      me: ADA.device,
      seats: [CAROL.seat, DAN.seat],
      records: c.records,
      sealingKeys: c.sealingKeys
    });
    expect(done.skipped).toEqual([{ seat: CAROL.seat, why: expect.stringMatching(/published no sealing key/) }]);
    expect(done.given).toEqual(VAULTS);
    for (const v of VAULTS) {
      await expect(opens(c, CAROL, v)).rejects.toThrow(/no copy is sealed/);
      expect(await opens(c, DAN, v)).toEqual(await opens(c, ADA, v));
    }
  });

  /* RED WHEN: a vault with no secret filed is passed over silently, so the new signer is told they hold every secret. */
  it('refuses a vault with no secret filed', async () => {
    const c = company();
    await giveEachVaultSecretHere({
      vaultIds: [],
      me: ADA.device,
      seats: [CAROL.seat],
      records: c.records,
      sealingKeys: c.sealingKeys
    });
    await expect(
      giveEachVaultSecretHere({
        vaultIds: VAULTS,
        me: ADA.device,
        seats: [CAROL.seat],
        records: c.records,
        sealingKeys: c.sealingKeys
      })
    ).rejects.toThrow(/no nonce secret filed/);
  });
});
