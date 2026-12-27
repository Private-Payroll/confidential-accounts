// @vitest-environment jsdom
import { LedgerParameters } from '@midnightntwrk/ledger-v9';
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { createKeystore } from '@midnightntwrk/wallet-sdk';
import { MidnightBech32m } from '@midnightntwrk/wallet-sdk-address-format';
import { Buffer as PolyfillBuffer } from 'buffer/';
import type { Identity } from 'midnight-identity';
import { addressFor, identityFromWords } from 'midnight-identity';
import { describe, expect, it } from 'vitest';

import { ownedAddressFor } from '../accounts/owned-address.js';
import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import { NETWORK } from '../config.js';
import {
  oneCoinThatCovers,
  shortUnshielded,
  unshieldedAddressFor,
  unshieldedKeystoreFor,
  unshieldedWalletFor
} from './unshielded.js';

/* The unshielded door, held to the same bar as the shielded one. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const ours: Identity = identityFromWords(TEST_MNEMONIC);

describe('the right unshielded door — the address-agreement test', () => {
  it('the wallet that would sync IS the address the card shows, per account', async () => {
    for (const account of [0, 2, 11]) {
      const wallet = await unshieldedWalletFor(ours, account);
      const fromWallet = MidnightBech32m.encode(NETWORK, await wallet.getAddress()).asString();
      await wallet.stop().catch(() => undefined);
      expect(fromWallet).toBe(unshieldedAddressFor(ours, account));
    }
  }, 60_000);

  it('the address carries the network, and is a DIFFERENT string per account', () => {
    const seen = new Set<string>();
    for (const account of WALLET_ACCOUNTS) {
      const address = unshieldedAddressFor(ours, account);
      expect(address).toMatch(new RegExp(`^mn_addr_${NETWORK}1`));
      seen.add(address);
    }
    /* Eleven wallets, eleven addresses — a repeat would mean two subwallets
     * share money. */
    expect(seen.size).toBe(WALLET_ACCOUNTS.length);
  });

  it('the wrong KIND is a different wallet — demonstrated, not described', () => {
    /* The same thirty-two bytes under `'ecdsa'` produce a different address:
     * money paid there is at an address this interface never shows. */
    const bytes = ours.moneyAt(0).night;
    const wrongKind = createKeystore({ kind: 'ecdsa', secret: bytes }, NETWORK).getBech32Address().asString();
    expect(wrongKind).toMatch(new RegExp(`^mn_addr_${NETWORK}1`)); /* plausible-looking… */
    expect(wrongKind).not.toBe(unshieldedAddressFor(ours, 0)); /* …and wrong. */
  });

  it('the wrong BYTES are a different wallet — the zswap key is not the night key', () => {
    /* One field name away: `moneyAt(account).zswap` fed to the unshielded
     * keystore derives an address no route ever pays. */
    const wrongBytes = createKeystore({ kind: 'schnorr', secret: ours.moneyAt(0).zswap }, NETWORK)
      .getBech32Address()
      .asString();
    expect(wrongBytes).not.toBe(unshieldedAddressFor(ours, 0));
  });

  it('is unrelated to the shielded address — two kinds, two strings, one wallet', () => {
    /* Not a trap, a fact worth pinning: the card shows both because neither
     * can be computed from the other by the person holding them. */
    expect(unshieldedAddressFor(ours, 0)).not.toBe(addressFor(ours.moneyAt(0).zswap, NETWORK).bech32);
  });

  it('refuses the reserved account and slots the picker does not offer', () => {
    expect(() => unshieldedKeystoreFor(ours, 1)).toThrow(/authority/);
    expect(() => unshieldedKeystoreFor(ours, 12)).toThrow(/not a wallet/);
  });
});

describe('the unshielded address travels with its owner — the OwnedAddress rule', () => {
  it('ownedAddressFor carries the SAME string the unshielded wallet syncs', () => {
    /* The one door from a slot to a renderable address now carries both kinds — so a screen cannot show an
     * unshielded address that is not the synced wallet's own. */
    for (const account of [0, 2, 11]) {
      expect(ownedAddressFor(ours, account, {}, NETWORK).unshieldedBech32).toBe(unshieldedAddressFor(ours, account));
    }
  });

  it('the short form keeps BOTH ends, applied to the unshielded string', () => {
    const address = unshieldedAddressFor(ours, 0);
    const short = shortUnshielded(address);
    const payload = address.slice(address.lastIndexOf('1') + 1);
    expect(short).toBe(`${address.slice(0, address.lastIndexOf('1') + 1)}${payload.slice(0, 8)}…${payload.slice(-8)}`);
    expect(short.startsWith(`mn_addr_${NETWORK}1`)).toBe(true);
    expect(short.endsWith(payload.slice(-8))).toBe(true);
  });
});

describe('the coin a public payment is made from', () => {
  const NIGHT = '00'.repeat(32);
  const OTHER = 'cd'.repeat(32);
  const coins = (
    [
      [NIGHT, 1n],
      [NIGHT, 700n],
      [NIGHT, 5_000n],
      [NIGHT, 900n],
      [OTHER, 750n]
    ] as const
  ).map(([type, value], i) => ({ type, value, owner: 'me', intentHash: String(i), outputNo: 0 }));
  const prices = LedgerParameters.initialParameters().transactionCostModel;
  /* The balancer asks with what is owed: a negative amount. */
  const chosen = (amount: bigint, type = NIGHT) => oneCoinThatCovers(coins, type, -amount, prices)?.value;

  it('is the smallest one that covers the amount alone, of that token only', () => {
    /* RED WHEN: a wallet holding a coin that covers a deposit starts from a smaller one, so the deposit takes two and is refused. */
    expect(chosen(800n)).toBe(900n);
    expect(chosen(700n)).toBe(700n);
    expect(chosen(901n)).toBe(5_000n);
    expect(chosen(700n, OTHER)).toBe(750n);
  });

  it("is the SDK's own choice when no one coin covers the amount, so a plain send still goes", () => {
    /* RED WHEN: a send that needs several coins finds none. */
    expect(chosen(6_000n)).toBe(1n);
  });
});
