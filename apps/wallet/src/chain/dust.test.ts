// @vitest-environment jsdom
/** The DUST address shown is the one the running wallet syncs. Nothing here touches the network. */
import { DustSecretKey } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { DustAddress, MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { identityFromWords } from 'midnight-identity';
import { describe, expect, it } from 'vitest';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { NETWORK } from '../config.js';
import { dustAddressFor, dustSecretKeyFor, dustWalletFor } from './dust.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);

describe('the right DUST door — the address-agreement test', () => {
  it('the wallet that would sync IS the address the app derives, per account', async () => {
    for (const account of [0, 1, 10]) {
      const wallet = await dustWalletFor(ours, account);
      const fromWallet = MidnightBech32m.encode(NETWORK, await wallet.getAddress()).asString();
      await wallet.stop().catch(() => undefined);
      expect(fromWallet).toBe(dustAddressFor(ours, account));
    }
  }, 60_000);

  it('the address carries the network, and is a DIFFERENT string per account', () => {
    const seen = new Set<string>();
    for (const account of WALLET_ACCOUNTS) {
      const address = dustAddressFor(ours, account);
      expect(address).toMatch(new RegExp(`^mn_dust_${NETWORK}1`));
      seen.add(address);
    }
    expect(seen.size).toBe(WALLET_ACCOUNTS.length);
  });

  it('the wrong BYTES are a different wallet — demonstrated, not described', () => {
    /* One field name away, twice over: the zswap key and the night key each
     * derive a plausible-looking DUST address that is not this wallet's. */
    for (const role of ['zswap', 'night'] as const) {
      const wrong = DustAddress.encodePublicKey(NETWORK, DustSecretKey.fromSeed(ours.moneyAt(0)[role]).publicKey);
      expect(wrong).toMatch(new RegExp(`^mn_dust_${NETWORK}1`)); /* plausible-looking… */
      expect(wrong).not.toBe(dustAddressFor(ours, 0)); /* …and wrong. */
    }
  });

  it('refuses a slot the picker does not offer', async () => {
    expect(() => dustSecretKeyFor(ours, 11)).toThrow(/not a wallet/);
    await expect(dustWalletFor(ours, 11)).rejects.toThrow(/not a wallet/);
  });
});
