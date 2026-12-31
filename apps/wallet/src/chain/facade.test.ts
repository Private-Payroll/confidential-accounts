// @vitest-environment jsdom
// The facade that pays is the same three wallets the balance screens show, and nothing here proves, signs or
// submits: its prover refuses, so a construction path that reaches proving goes red.
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { NoOpTransactionHistoryStorage, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { addressFor, identityFromWords } from 'midnight-identity';
import { EMPTY } from 'rxjs';
import { networkRecord, websocketNodeOf } from 'vaults-core/core/networks.js';
import { describe, expect, it } from 'vitest';

import { NETWORK, NODE_RPC_URL } from '../config.js';
import { SHIELDED_CONFIG, walletFor } from './balance.js';
import { dustAddressFor, dustWalletFor } from './dust.js';
import type { FacadeServiceOverrides } from './facade.js';
import { FACADE_CONFIG, failingProving, seedsFor } from './facade.js';
import { openedWallet } from './opened-wallet.js';
import { unshieldedAddressFor } from './public-address.js';
import { unshieldedWalletFor } from './unshielded.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);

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

const OFFLINE = { proving: failingProving, services: offlineServices };

describe('the facade composes the SAME wallets the screens show', () => {
  it("all three of the facade's wallets report the app's own addresses", async () => {
    const { facade } = await openedWallet(ours, 2, null, {}, OFFLINE);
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

  it('refuses a slot the picker does not offer', async () => {
    await expect(openedWallet(ours, 11, null, {}, OFFLINE)).rejects.toThrow(/not a wallet/);
  });

  it('the private part is read a hundred events at a time', () => {
    /* RED WHEN: the batch goes back to the SDK's ten, and a first private read takes about three fifths longer. */
    expect(SHIELDED_CONFIG.batchUpdates).toEqual({ size: 100 });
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
    const { facade } = await openedWallet(ours, 2, null, {}, OFFLINE);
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
    expect(() => seedsFor(ours, 11)).toThrow(/not a wallet/);
  });
});
