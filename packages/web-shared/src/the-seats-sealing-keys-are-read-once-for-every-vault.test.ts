/*
 * The sealing keys the seats published on the company's account are read once for every vault a step gives a secret
 * for, since they are the account's; a read that fails at one vault is made again at the next.
 */
import { readAccountAddress } from 'midnight-identity/profile/company-label';
import { describe, expect, it } from 'vitest';

import { type Hex, toHex } from '../../../src/core/crypto.js';
import { sealingKeyPairOf } from '../../../src/midnight/on-chain-seal.js';
import { publishedKeysOnce, type SealingKeysDoors } from './sealing-keys-here.js';

const VAULT_A = 'a0'.repeat(32) as Hex;
const VAULT_B = 'b0'.repeat(32) as Hex;
const ADA = 'ad'.repeat(32);
const BO = 'b1'.repeat(32);
const ACCOUNT = readAccountAddress('cc'.repeat(32))!;
const ADA_KEY = sealingKeyPairOf(new Uint8Array(32).fill(0x0a)).publicKey;
const BO_KEY = sealingKeyPairOf(new Uint8Array(32).fill(0x0b)).publicKey;
const CY = 'c1'.repeat(32);
const DEE = 'de'.repeat(32);
const KEYS: Readonly<Record<string, string>> = {
  [ADA]: toHex(ADA_KEY),
  [BO]: toHex(BO_KEY),
  [CY]: toHex(new Uint8Array(ADA_KEY.length).fill(0xff)),
  [DEE]: '0d'.repeat(32)
};

/* Doors over a chain that holds the vaults named at one block, counting each read of the chain and of the keys. */
const doorsOver = (held: ReadonlySet<string>) => {
  const reads = { chain: 0, keys: 0 };
  const doors: SealingKeysDoors = {
    account: ACCOUNT,
    indexer: async () => ({ indexerUri: 'http://indexer', indexerWsUri: 'ws://indexer' }),
    builder: {
      chainAtOneBlock: async ({ vault }: { vault: string }) => {
        reads.chain += 1;
        return held.has(vault)
          ? { blockHash: 'b', vaultState: '', zswapState: '', parameters: '', accountState: 'state' }
          : null;
      },
      sealingKeys: async (_state: string, seats: readonly string[]) => {
        reads.keys += 1;
        return seats.map((s) => KEYS[s] ?? null);
      },
      eventsOf: async () => [],
      createdBy: async () => null
    }
  };
  return { doors, reads };
};

describe('THE SEATS SEALING KEYS ARE READ ONCE FOR EVERY VAULT', () => {
  it('reads the chain and the keys once however many vaults ask', async () => {
    const { doors, reads } = doorsOver(new Set([VAULT_A, VAULT_B]));
    const keysOf = publishedKeysOnce(doors, [ADA, BO]);
    const a = await keysOf(VAULT_A, [ADA, BO]);
    const b = await keysOf(VAULT_B, [BO]);
    /* RED WHEN: a second vault reads the account's keys again. */
    expect(reads).toEqual({ chain: 1, keys: 1 });
    /* RED WHEN: a seat is answered with another seat's key, or a seat asked alone loses its key. */
    expect([a, b]).toEqual([[ADA_KEY, BO_KEY], [BO_KEY]]);
  });

  it('reads again at the next vault after a read that failed', async () => {
    const { doors, reads } = doorsOver(new Set([VAULT_B]));
    const keysOf = publishedKeysOnce(doors, [ADA]);
    await expect(keysOf(VAULT_A, [ADA])).rejects.toThrow(/at one block yet/u);
    /* RED WHEN: the failed read is kept, so every later vault fails without reading the chain again. */
    expect(await keysOf(VAULT_B, [ADA])).toEqual([ADA_KEY]);
    expect(reads).toEqual({ chain: 2, keys: 1 });
  });

  it('reads a published key the seal cannot use as no key at all', async () => {
    const { doors } = doorsOver(new Set([VAULT_A]));
    const keys = await publishedKeysOnce(doors, [ADA, CY, DEE])(VAULT_A, [ADA, CY, DEE]);
    /* RED WHEN: a key of the wrong form or length is taken as a seat's, so every secret sealed to it fails. */
    expect(keys).toEqual([ADA_KEY, null, null]);
  });
});
