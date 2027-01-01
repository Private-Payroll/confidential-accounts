// @vitest-environment node
/** What the wallet refuses to pay for a conversion, on the calls that the converter's own library makes. */
import {
  addressFromKey,
  nativeToken,
  sampleRawTokenType,
  sampleSigningKey,
  signatureVerifyingKey,
  Transaction,
  ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import { type ConverterRequest, redeemRequest, wrappedColour, wrapRequest } from 'native-token-converter';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { beforeAll, describe, expect, it } from 'vitest';

import { BalanceRefused } from '../../chain/balance-refused.js';
import { privateCoinFor, provedEmptily, withEachIntent } from '../../chain/money-added.test-support.js';
import { type Money, type OwnMoney, proven } from '../../chain/what-leaves-this-wallet.js';
import { NETWORK } from '../../config.js';
import { handedOverFor, privateAddressOf, publicAddressOf } from './a-chain-with-the-converter.test-support.js';
import { onlyThisConversion, refuseNight } from './only-this-conversion.js';

const TOKEN = sampleRawTokenType();
const OTHER = sampleRawTokenType();
const AMOUNT = 60n;
const keysOf = (seed: number) => ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(seed));
const zswap = keysOf(1);
const stranger = keysOf(2);
const address = addressFromKey(signatureVerifyingKey(sampleSigningKey()));
const theirs = addressFromKey(signatureVerifyingKey(sampleSigningKey()));
const own: OwnMoney = { address, zswap };

const wanted = { networkId: NETWORK, token: TOKEN, amount: AMOUNT };
const wrap = wrapRequest({ ...wanted, to: privateAddressOf(zswap) });
const unwrap = redeemRequest({ ...wanted, to: publicAddressOf(address) });
const PRIVATE_ID = toHex(wrappedColour(fromHex(TOKEN), wrap.converter));

const paidInPublic: Money = { kind: 'public', token: TOKEN, amount: AMOUNT };
const paidInPrivate: Money = { kind: 'private', token: PRIVATE_ID, amount: AMOUNT };
let wrapped: Uint8Array;
let unwrapped: Uint8Array;
beforeAll(async () => {
  wrapped = await handedOverFor(wrap, zswap);
  unwrapped = await handedOverFor(unwrap, zswap);
});

const refusal = (handed: Uint8Array, request: ConverterRequest, leaves: readonly Money[]) => () =>
  onlyThisConversion(handed, request, { leaves }, own);

it('lets through a wrap and an unwrap that are what was asked for', () => {
  expect(refusal(wrapped, wrap, [paidInPublic])).not.toThrow();
  expect(refusal(unwrapped, unwrap, [paidInPrivate])).not.toThrow();
});

it('refuses to make NIGHT private, before anything is built', () => {
  const night = nativeToken().raw;
  /* RED WHEN: a person's NIGHT goes where it makes no DUST, so that they cannot pay to bring it back. */
  expect(() => refuseNight({ kind: 'wrap', token: night })).toThrow(BalanceRefused);
  expect(() => refuseNight({ kind: 'redeem', token: night })).not.toThrow();
});

it('refuses a wrap whose private coin has our coin key and somebody else’s encryption key', async () => {
  const unseen = await handedOverFor(wrap, {
    coinPublicKey: zswap.coinPublicKey,
    encryptionPublicKey: stranger.encryptionPublicKey
  });
  const commitment = (raw: Uint8Array) => proven(raw).guaranteedOffer?.outputs.map((output) => output.commitment);
  expect(commitment(unseen)).toEqual(commitment(wrapped));
  /* RED WHEN: the whole amount becomes a coin its owner never sees, though its commitment is the right one. */
  expect(refusal(unseen, wrap, [paidInPublic])).toThrow('is not one this wallet could open and spend');
});

it('refuses a wrap for somebody else, and an unwrap paid to somebody else', async () => {
  const forThem = wrapRequest({ ...wanted, to: privateAddressOf(stranger) });
  const toThem = redeemRequest({ ...wanted, to: publicAddressOf(theirs) });
  /* RED WHEN: a conversion pays an address that is not this wallet's. */
  expect(refusal(await handedOverFor(forThem, zswap), forThem, [paidInPublic])).toThrow(BalanceRefused);
  expect(refusal(await handedOverFor(toThem, zswap), toThem, [paidInPrivate])).toThrow(
    'pays public money to somebody other than this wallet'
  );
});

describe('what leaves is this conversion’s amount of its own token', () => {
  const more = { ...paidInPublic, amount: AMOUNT + 1n };
  it.each([
    ['nothing', []],
    ['another amount', [more]],
    ['another token', [{ ...paidInPublic, token: OTHER }]],
    ['one extra token', [paidInPublic, { ...paidInPublic, token: OTHER, amount: 1n }]],
    ['private money of the same token’s id', [{ ...paidInPublic, kind: 'private' as const }]]
  ])('refuses a wrap that takes %s', (_, leaves) => {
    /* RED WHEN: a wallet signs a wrap that takes more, or something else, than the person approved. */
    expect(refusal(wrapped, wrap, leaves)).toThrow('something other than the amount');
  });

  it.each([
    ['public money', [paidInPublic]],
    ['another amount', [{ ...paidInPrivate, amount: 1n }]],
    ['public money as well', [paidInPublic, paidInPrivate]]
  ])('refuses an unwrap that takes %s', (_, leaves) => {
    /* RED WHEN: a wallet signs an unwrap that takes more, or something else, than the person approved. */
    expect(refusal(unwrapped, unwrap, leaves)).toThrow('something other than the amount');
  });
});

describe('the call is the one this wallet built', () => {
  it('refuses one with a second call beside it, and one with none', () => {
    const twice = withEachIntent(wrapped, (intent) => {
      intent.actions = [...intent.actions, ...intent.actions];
    });
    const none = withEachIntent(wrapped, (intent) => {
      intent.actions = [];
    });
    /* RED WHEN: a call beside the conversion is signed with it. */
    for (const handed of [twice, none])
      expect(refusal(handed, wrap, [paidInPublic])).toThrow('something other than this conversion');
  });

  it('refuses the other kind, another converter and another request of the same size', () => {
    const another = wrapRequest({ ...wanted, to: privateAddressOf(zswap) });
    /* RED WHEN: the wallet pays one conversion for another, and the record it keeps is of neither. */
    expect(refusal(unwrapped, wrap, [paidInPublic])).toThrow(BalanceRefused);
    expect(refusal(wrapped, unwrap, [paidInPrivate])).toThrow(BalanceRefused);
    expect(refusal(wrapped, { ...wrap, converter: 'ab'.repeat(32) }, [paidInPublic])).toThrow(BalanceRefused);
    expect(refusal(wrapped, another, [paidInPublic])).toThrow(BalanceRefused);
    /* RED WHEN: a wrap pays for one token or amount, and makes a private coin of another. */
    const ofOther = { ...wrap, token: OTHER };
    const ofMore = { ...wrap, amount: String(AMOUNT + 1n) };
    expect(refusal(wrapped, ofOther, [{ ...paidInPublic, token: OTHER }])).toThrow('could open and spend');
    expect(refusal(wrapped, ofMore, [{ ...paidInPublic, amount: AMOUNT + 1n }])).toThrow('could open and spend');
  });

  it('refuses a wrap that makes one more coin, and an unwrap that puts in one more', async () => {
    const beside = async (handed: Uint8Array, to: ZswapSecretKeys) => {
      const tx = proven(handed);
      const { guaranteedOffer } = await provedEmptily(
        Transaction.fromParts(NETWORK, privateCoinFor(PRIVATE_ID, 1n, to))
      );
      if (guaranteedOffer === undefined || tx.guaranteedOffer === undefined) throw new Error('no private offer');
      tx.guaranteedOffer = tx.guaranteedOffer.merge(guaranteedOffer);
      return tx.serialize();
    };
    /* RED WHEN: a coin made beside the conversion's own is paid for by this wallet. */
    for (const to of [zswap, stranger]) {
      expect(refusal(await beside(wrapped, to), wrap, [paidInPublic])).toThrow(BalanceRefused);
      expect(refusal(await beside(unwrapped, to), unwrap, [paidInPrivate])).toThrow(BalanceRefused);
    }
  });
});
