// @vitest-environment jsdom
// The facade that pays is the same three wallets the balance screens show, and nothing here proves, signs or
// submits: its prover refuses, so a construction path that reaches proving goes red.
import { coinCommitment, coinNullifier, shieldedToken, ZswapLocalState } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { NoOpTransactionHistoryStorage, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { addressFor, identityFromWords } from 'midnight-identity';
import { EMPTY, firstValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { networkRecord, websocketNodeOf } from '../../../../src/core/networks.js';
import { NETWORK } from '../config.js';
import { secretKeysFor, shieldedKeysFor, walletFor } from './balance.js';
import { dustAddressFor, dustWalletFor } from './dust.js';
import type { FacadeServiceOverrides } from './facade.js';
import { FACADE_CONFIG, facadeFor, failingProving, NODE_RPC_URL, seedsFor, startForAPage } from './facade.js';
import { unshieldedAddressFor, unshieldedWalletFor } from './unshielded.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** A wallet snapshot as JSON, refused when it is not an object. */
const snapshotFields = (text: string): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error('a wallet snapshot that is not an object');
  return parsed;
};

/** A private part's snapshot, as far as these tests read its state and its coin key. */
const isShieldedSnapshot = (x: unknown): x is { state: string; publicKeys: { coinPublicKey: string } } =>
  isRecord(x) &&
  typeof x.state === 'string' &&
  isRecord(x.publicKeys) &&
  typeof x.publicKeys.coinPublicKey === 'string';

// The SDK's default submission and lifecycle services dial the network during init, so these offline ones stand in
// through its own seams; anything submitted through them is refused, never taken as sent.
const offlineServices: FacadeServiceOverrides = {
  submissionService: () => ({
    submitTransaction: (): Promise<never> => Promise.reject(new Error('offline test: nothing may submit')),
    close: () => Promise.resolve()
  }),
  transactionLifecycleService: () => ({
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    state: () => EMPTY,
    balanced: () => Promise.resolve(),
    finalized: () => Promise.resolve(),
    submitted: () => Promise.reject(new Error('offline test: nothing may submit')),
    reverted: () => Promise.resolve(),
    orphanBeyond: () => Promise.resolve(),
    included: () => Promise.resolve(),
    serializeState: () => Promise.resolve('{}')
  })
};

describe('the facade composes the SAME wallets the screens show', () => {
  it("all three of the facade's wallets report the app's own addresses", async () => {
    const facade = await facadeFor(ours, 2, failingProving, offlineServices);
    try {
      const shielded = MidnightBech32m.encode(NETWORK, await facade.shielded.getAddress()).asString();
      const unshielded = MidnightBech32m.encode(NETWORK, await facade.unshielded.getAddress()).asString();
      const dust = MidnightBech32m.encode(NETWORK, await facade.dust.getAddress()).asString();
      expect(shielded).toBe(addressFor(ours.moneyAt(2).zswap, NETWORK).bech32);
      expect(unshielded).toBe(unshieldedAddressFor(ours, 2));
      expect(dust).toBe(dustAddressFor(ours, 2));
    } finally {
      await facade.stop();
    }
  }, 60_000);

  it('refuses the reserved account — the guard holds through the facade too', async () => {
    await expect(facadeFor(ours, 1, failingProving, offlineServices)).rejects.toThrow(/authority/);
  });

  it('the no-prover prover refuses instead of proving nothing', async () => {
    const nothing: unknown = undefined;
    // @ts-expect-error no transaction at all is the input: the refusal must not depend on one
    await expect(failingProving.prove(nothing, nothing)).rejects.toThrow(/without a prover on purpose/);
  });

  it("the endpoints are the built network's, read from its record", () => {
    /* RED WHEN the wallet's node or indexer is written anywhere but the
     * network's record, or is another network's. */
    const recorded = networkRecord(NETWORK).endpoints!;
    expect(new URL(NODE_RPC_URL).host).toBe(new URL(websocketNodeOf(recorded)).host);
    expect(FACADE_CONFIG.networkId).toBe(NETWORK);
    expect(FACADE_CONFIG.relayURL.protocol).toBe('wss:');
    expect(new URL(FACADE_CONFIG.indexerClientConnection.indexerHttpUrl).host).toBe(new URL(recorded.indexer).host);
    /* The guide's own fee margin, and a whole number of blocks. */
    expect(FACADE_CONFIG.costParameters.feeBlocksMargin).toBe(5);
  });

  // This wallet proves on the person's machine: the SDK's server prover posts the serialized preimage, which carries
  // the private data the proof hides, to another host, so these pins keep that trade from being made quietly.
  it("the config can never quietly grow the SDK's server prover", async () => {
    // RED WHEN the config names a prover backend (provers) or its server shorthand (provingServerUrl): either one
    // builds the SDK's default proving service, where a facade with no injected service must refuse instead.
    expect('provers' in FACADE_CONFIG).toBe(false);
    expect('provingServerUrl' in FACADE_CONFIG).toBe(false);
    await expect(
      WalletFacade.init({
        configuration: { ...FACADE_CONFIG, txHistoryStorage: new NoOpTransactionHistoryStorage() },
        shielded: () => walletFor(ours, 2),
        unshielded: () => unshieldedWalletFor(ours, 2),
        dust: () => dustWalletFor(ours, 2),
        /* no provingService — the exact omission this test exists to catch */
        ...offlineServices
      })
    ).rejects.toThrow(/provingServerUrl|provingService/);
  }, 60_000);

  it('the facade carries EXACTLY the proving service it was handed', async () => {
    const facade = await facadeFor(ours, 2, failingProving, offlineServices);
    try {
      // RED WHEN a layer between the seam and the facade substitutes a prover: the facade keeps the very object handed in.
      expect(facade.provingService).toBe(failingProving);
    } finally {
      await facade.stop();
    }
  }, 60_000);

  it('the facade is started from the seeds every key this wallet shows is derived from', () => {
    const seeds = seedsFor(ours, 2);
    /* RED WHEN: the facade is started from seeds other than the account's own, so it pays from a wallet the screens do not show. */
    expect(seeds.shielded).toEqual(ours.moneyAt(2).zswap);
    expect(seeds.dust).toEqual(ours.moneyAt(2).dust);
    expect(seeds.unshielded).toEqual(ours.moneyAt(2).night);
    expect(dustAddressFor(ours, 2)).toContain(`mn_dust_${NETWORK}1`);
    expect(() => seedsFor(ours, 1)).toThrow(/authority/);
  });
});

describe("A PAGE'S PAYMENT STARTS WHAT IT PAYS FROM, FROM WHERE THIS WALLET LAST GOT TO", () => {
  it('starts the private part, the public part and the transaction lifecycle - and never the DUST wallet', async () => {
    const started: string[] = [];
    const part = (name: string) => ({
      start: async () => {
        started.push(name);
      }
    });
    const parts = {
      shielded: part('shielded'),
      unshielded: part('unshielded'),
      transactionLifecycleService: part('lifecycle'),
      dust: part('dust')
    };
    await startForAPage(
      // @ts-expect-error a page's facade stood in by parts that only start, without the wallet types they lack
      parts,
      { shielded: shieldedKeysFor(ours, 2) }
    );
    /* RED WHEN: the payment starts DUST's read from the beginning of the chain beside the one it waits for, or stops letting a failed transaction go. */
    expect(started.sort()).toEqual(['lifecycle', 'shielded', 'unshielded']);
  });

  it('rebuilds the private part from a snapshot of this account, which says it is not connected until it hears the network', async () => {
    const cold = await walletFor(ours, 2);
    /* A snapshot that has read to event 4242, so a part rebuilt from it can be told apart from one started cold. */
    const serialized = JSON.stringify({ ...snapshotFields(await cold.serializeState()), offset: '4242' });
    await cold.stop();
    const facade = await facadeFor(ours, 2, failingProving, offlineServices, { restoreShieldedFrom: serialized });
    try {
      /* RED WHEN: the snapshot is ignored and the part starts from nothing, or it comes back as another account's. */
      expect(MidnightBech32m.encode(NETWORK, await facade.shielded.getAddress()).asString()).toBe(
        addressFor(ours.moneyAt(2).zswap, NETWORK).bech32
      );
      const first = await firstValueFrom(facade.shielded.state);
      /* RED WHEN: the snapshot is not used, and the payment reads the private chain from the beginning again. */
      expect(first.progress.appliedIndex).toBe(4242n);
      /* RED WHEN: a restored part reports itself connected before it has heard the network - balancing could then run on the snapshot's own view. */
      expect(first.progress.isConnected).toBe(false);
    } finally {
      await facade.stop();
    }
    // And only a snapshot of this account, from this network, with nothing in flight: each below is the same snapshot
    // bent one way, read to event 4242 so a part rebuilt from it is told by where it starts.
    const other = await walletFor(ours, 0);
    const account0 = JSON.stringify({ ...snapshotFields(await other.serializeState()), offset: '4242' });
    await other.stop();
    const ownSnapshot = snapshotFields(serialized);
    if (!isShieldedSnapshot(ownSnapshot)) throw new Error("this account's snapshot carries no state and coin key");
    const local = ZswapLocalState.deserialize(Uint8Array.from(Buffer.from(ownSnapshot.state, 'hex')));
    const coin = { type: shieldedToken().raw, nonce: '11'.repeat(32), value: 5n };
    const expecting = local.watchFor(ownSnapshot.publicKeys.coinPublicKey, coin);
    /* The SDK restores a snapshot only with the hashes of every coin it holds or expects, as its own snapshots carry them. */
    const hashes = {
      [coin.nonce]: {
        commitment: coinCommitment(coin, ownSnapshot.publicKeys.coinPublicKey),
        nullifier: coinNullifier(coin, secretKeysFor(ours, 2).coinSecretKey)
      }
    };
    for (const [why, bent] of [
      ["another account's", account0],
      ["another network's", JSON.stringify({ ...ownSnapshot, networkId: 'another-network' })],
      [
        'one with a coin expected',
        JSON.stringify({
          ...ownSnapshot,
          state: Buffer.from(expecting.serialize()).toString('hex'),
          coinHashes: hashes
        })
      ]
    ] as const) {
      const refused = await facadeFor(ours, 2, failingProving, offlineServices, { restoreShieldedFrom: bent });
      try {
        /* RED WHEN: the named snapshot is restored: another account's coins paid from under this one's name, another
         * network's view balanced against this one, or a coin in flight kept in flight for good. */
        expect(MidnightBech32m.encode(NETWORK, await refused.shielded.getAddress()).asString(), why).toBe(
          addressFor(ours.moneyAt(2).zswap, NETWORK).bech32
        );
        expect((await firstValueFrom(refused.shielded.state)).progress.appliedIndex, why).not.toBe(4242n);
      } finally {
        await refused.stop();
      }
    }
    const damaged = await facadeFor(ours, 2, failingProving, offlineServices, {
      restoreShieldedFrom: 'not a snapshot'
    });
    try {
      /* RED WHEN: a snapshot the SDK refuses stops the payment instead of reading from the beginning. */
      expect(MidnightBech32m.encode(NETWORK, await damaged.shielded.getAddress()).asString()).toBe(
        addressFor(ours.moneyAt(2).zswap, NETWORK).bech32
      );
    } finally {
      await damaged.stop();
    }
  }, 60_000);
});
