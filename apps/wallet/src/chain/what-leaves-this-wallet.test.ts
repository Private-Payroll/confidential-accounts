// @vitest-environment node
/** What a balanced transaction can take from this wallet, read on the ledger's own transactions, their proofs left empty. */
import {
  addressFromKey,
  DustActions,
  DustRegistration,
  Intent,
  type PreProof,
  sampleIntentHash,
  sampleRawTokenType,
  sampleSigningKey,
  SignatureEnabled,
  signatureVerifyingKey,
  signData,
  Transaction,
  type UtxoOutput,
  type UtxoSpend,
  type ZswapOffer,
  ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule, WalletTransaction } from '@midnightntwrk/wallet-sdk';
import type { BalancingRecipe } from '@midnightntwrk/wallet-sdk-facade';
import { theFeeFor } from 'vaults-core/testing/a-call-with-only-its-fee-added.test-support.js';
import { describe, expect, it } from 'vitest';

import { aWalletHere, doorsHere, onceRead } from './a-wallet-on-a-stand-in.test-support.js';
import { BalanceRefused } from './balance-refused.js';
import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';
import {
  offerOf,
  type Place,
  privateCoinFor,
  privatelySpent,
  provedEmptily,
  withEachIntent
} from './money-added.test-support.js';
import { runningWallet } from './running-wallet.js';
import { feeFromRecipe } from './send-recipe.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import { type OwnMoney, proven, refuseWhatIsAlreadyOurs, whatLeavesThisWallet } from './what-leaves-this-wallet.js';

const NETWORK = 'undeployed';
const SEGMENT = 5;
const OTHER_SEGMENT = 9;
const TOKEN = sampleRawTokenType();
const OTHER_TOKEN = sampleRawTokenType();
const TTL = new Date(Date.now() + 30 * 60_000);

const ourKey = sampleSigningKey();
const ourPublicKey = signatureVerifyingKey(ourKey);
const strangersKey = signatureVerifyingKey(sampleSigningKey());
const OURS = addressFromKey(ourPublicKey);
const THEIRS = addressFromKey(strangersKey);
const keysOf = (seed: number) => ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(seed));
const zswap = keysOf(1);
const stranger = keysOf(2);
const own: OwnMoney = { address: OURS, zswap };
const ourKeys = { coinPublicKey: zswap.coinPublicKey, encryptionPublicKey: zswap.encryptionPublicKey };

const coin = (value: bigint, type = TOKEN, owner = ourPublicKey): UtxoSpend => ({
  value,
  owner,
  type,
  intentHash: sampleIntentHash(),
  outputNo: 0
});
const to = (owner: string, value: bigint, type = TOKEN): UtxoOutput => ({ value, owner, type });

interface Part {
  readonly guaranteed?: Place;
  readonly fallible?: Place;
  readonly dust?: DustActions<SignatureEnabled, PreProof>;
}

const intentOf = ({ guaranteed, fallible, dust }: Part) => {
  const intent = Intent.new(TTL);
  if (guaranteed !== undefined) intent.guaranteedUnshieldedOffer = offerOf(guaranteed);
  if (fallible !== undefined) intent.fallibleUnshieldedOffer = offerOf(fallible);
  if (dust !== undefined) intent.dustActions = dust;
  return intent;
};
const unprovenOf = (parts: Readonly<Record<number, Part>>, offer?: ZswapOffer<PreProof>) => {
  let tx = Transaction.fromParts(NETWORK, offer);
  for (const [segment, part] of Object.entries(parts))
    tx = tx.addIntent({ tag: 'specific', value: Number(segment) }, intentOf(part));
  return tx;
};
/** A transaction somebody else made: proven as far as its bytes say. */
const handedOf = async (...made: Parameters<typeof unprovenOf>): Promise<Uint8Array> =>
  (await provedEmptily(unprovenOf(...made))).serialize();

/** The same transaction with these public coins in place of what each named place held, as balancing leaves it. */
const withPublicCoins = (handed: Uint8Array, parts: Readonly<Record<number, Part>>): Uint8Array =>
  withEachIntent(handed, (intent, segment) => {
    const { guaranteed, fallible } = parts[segment] ?? {};
    if (guaranteed !== undefined) intent.guaranteedUnshieldedOffer = offerOf(guaranteed);
    if (fallible !== undefined) intent.fallibleUnshieldedOffer = offerOf(fallible);
  });

const adopted = WalletTransaction.adopt;
/** The handed transaction as the wallet library leaves it: public coins in it, and the rest in one of its own. */
const balancedTo = (base: Uint8Array, added?: ReturnType<typeof unprovenOf>): BalancingRecipe => ({
  type: 'UNBOUND_TRANSACTION',
  protocolVersion: DefaultForkSchedule.v9,
  baseTransaction: adopted('Unbound', proven(base), DefaultForkSchedule.v9),
  ...(added !== undefined && { balancingTransaction: adopted('Unproven', added, DefaultForkSchedule.v9) })
});

const publicly = (token: string, amount: bigint) => ({ kind: 'public', token, amount });

describe('public money', () => {
  it('leaves as the coins added, less only the change added', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    const balanced = withPublicCoins(handed, {
      [SEGMENT]: { guaranteed: { spends: [coin(50n), coin(50n)], makes: [to(OURS, 40n)] } }
    });
    /* RED WHEN: what leaves is read as all that is spent, or a payment from two coins as one coin's. */
    expect(whatLeavesThisWallet(handed, balancedTo(balanced), own)).toEqual({
      leaves: [publicly(TOKEN, 60n)],
      fee: 0n,
      promised: []
    });
  });

  it('an output to this wallet that was already there never lowers what leaves', async () => {
    const promised = to(OURS, 40n);
    const spends = [coin(50n), coin(50n)];
    const handed = await handedOf({ [SEGMENT]: { guaranteed: { makes: [promised] } } });
    const balanced = withPublicCoins(handed, {
      [SEGMENT]: { guaranteed: { spends, makes: [promised, to(OURS, 40n)] } }
    });
    /* RED WHEN: a page's own output to the person hides as much of what its transaction takes. */
    expect(whatLeavesThisWallet(handed, balancedTo(balanced), own)).toEqual({
      leaves: [publicly(TOKEN, 60n)],
      fee: 0n,
      promised: [publicly(TOKEN, 40n)]
    });
  });

  it('is the same whether another half pays this wallet or that half is taken away', async () => {
    const pays = { [OTHER_SEGMENT]: { fallible: { makes: [to(OURS, 1_000n)] } } };
    const takes = { guaranteed: { spends: [coin(60n)] } };
    const [whole, half] = [await handedOf({ [SEGMENT]: {}, ...pays }), await handedOf({ [SEGMENT]: {} })].map(
      (handed) => whatLeavesThisWallet(handed, balancedTo(withPublicCoins(handed, { [SEGMENT]: takes })), own)
    );
    /* RED WHEN: what one half promises is taken off what the other takes, though one can land without the other. */
    expect(whole?.leaves).toEqual(half?.leaves);
    expect(whole?.leaves).toEqual([publicly(TOKEN, 60n)]);
    expect(whole?.promised).toEqual([publicly(TOKEN, 1_000n)]);
  });

  it('change or too much in one part does not lower what leaves in another', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    const balanced = withPublicCoins(handed, {
      [SEGMENT]: {
        guaranteed: { spends: [coin(10n)], makes: [to(OURS, 40n)] },
        fallible: { spends: [coin(60n)] }
      }
    });
    /* RED WHEN: the parts are added together, so 60 that can leave alone reads as 30. */
    expect(whatLeavesThisWallet(handed, balancedTo(balanced), own).leaves).toEqual([publicly(TOKEN, 60n)]);
  });

  it('that is paid to somebody else counts as leaving', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    const balanced = withPublicCoins(handed, {
      [SEGMENT]: { guaranteed: { spends: [coin(100n)], makes: [to(THEIRS, 40n)] } }
    });
    /* RED WHEN: change made out to a stranger is read as change. */
    expect(whatLeavesThisWallet(handed, balancedTo(balanced), own).leaves).toEqual([publicly(TOKEN, 100n)]);
  });

  it('is refused where a coin of ours was there before, however the bytes are compared', async () => {
    const putThere = await handedOf({ [SEGMENT]: { guaranteed: { spends: [coin(50n)], makes: [to(THEIRS, 50n)] } } });
    /* RED WHEN: a page puts in a coin of the person's, and the wallet library signs it with the rest. */
    expect(() => refuseWhatIsAlreadyOurs(proven(putThere), own)).toThrow(BalanceRefused);
    /* RED WHEN: a transaction compared with itself reads as one that takes nothing. */
    expect(() => whatLeavesThisWallet(putThere, balancedTo(putThere), own)).toThrow(BalanceRefused);
  });

  it('is refused where somebody else’s coin was added, or a coin that was there is gone', async () => {
    const handed = await handedOf({ [SEGMENT]: { guaranteed: { makes: [to(OURS, 40n)] } } });
    const theirs = withPublicCoins(handed, {
      [SEGMENT]: { guaranteed: { spends: [coin(50n, TOKEN, strangersKey)], makes: [to(OURS, 40n)] } }
    });
    const gone = withPublicCoins(handed, { [SEGMENT]: { guaranteed: { spends: [coin(50n)] } } });
    /* RED WHEN: what the balancing had no reason to do is signed. */
    for (const balanced of [theirs, gone])
      expect(() => whatLeavesThisWallet(handed, balancedTo(balanced), own)).toThrow(BalanceRefused);
    const putThere = { spends: [coin(50n)] };
    const withOurs = await handedOf({ [SEGMENT]: { guaranteed: putThere } });
    const both = withPublicCoins(withOurs, {
      [SEGMENT]: { guaranteed: { spends: [...putThere.spends, coin(50n, TOKEN, strangersKey)] } }
    });
    /* RED WHEN: a stranger's coin added stands in the count for one of ours that was put there. */
    expect(() => whatLeavesThisWallet(withOurs, balancedTo(both), own)).toThrow(BalanceRefused);
  });
});

describe('a registration of this wallet’s key for DUST', () => {
  const intentToSign = Intent.new(TTL);
  const signed = new DustRegistration(
    'signature',
    ourPublicKey,
    5n,
    0n,
    new SignatureEnabled(signData(ourKey, intentToSign.signatureData(SEGMENT)))
  );
  const dust = () => new DustActions<SignatureEnabled, PreProof>('signature', 'pre-proof', TTL, [], [signed]);

  it('is refused before anything is balanced, though its signature is ours', async () => {
    const putThere = await handedOf({ [SEGMENT]: {}, [OTHER_SEGMENT]: { dust: dust() } });
    /* RED WHEN: a page has the DUST of the person's NIGHT made out to another key. */
    expect(() => refuseWhatIsAlreadyOurs(proven(putThere), own)).toThrow(BalanceRefused);
    const harmless = await handedOf({ [SEGMENT]: { guaranteed: { makes: [to(OURS, 1n)] } } });
    expect(() => refuseWhatIsAlreadyOurs(proven(harmless), own)).not.toThrow();
  });

  it('is refused in what the wallet was about to add', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    /* RED WHEN: a registration in the balancing is signed as if it were part of the fee. */
    expect(() => whatLeavesThisWallet(handed, balancedTo(handed, unprovenOf({ 1: { dust: dust() } })), own)).toThrow(
      BalanceRefused
    );
  });
});

describe('private money', () => {
  it('leaves as what is spent, less change this wallet can open', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    const added = unprovenOf({}, privatelySpent(zswap, TOKEN, 100n, [privateCoinFor(TOKEN, 40n, zswap)]));
    /* RED WHEN: private money that leaves is not told. */
    expect(whatLeavesThisWallet(handed, balancedTo(handed, added), own).leaves).toEqual([
      { kind: 'private', token: TOKEN, amount: 60n }
    ]);
  });

  it.each([
    ['another coin key', { ...ourKeys, coinPublicKey: stranger.coinPublicKey }],
    ['another encryption key', { ...ourKeys, encryptionPublicKey: stranger.encryptionPublicKey }]
  ])('is refused where change is made out with %s, alone and beside a good one', async (_, keys) => {
    const handed = await handedOf({ [SEGMENT]: {} });
    /* RED WHEN: change is lost to a key that is not the person's, since the net amount is the same. */
    for (const change of [
      [privateCoinFor(TOKEN, 40n, keys)],
      [privateCoinFor(TOKEN, 10n, zswap), privateCoinFor(TOKEN, 30n, keys)]
    ]) {
      const added = unprovenOf({}, privatelySpent(zswap, TOKEN, 100n, change));
      expect(() => whatLeavesThisWallet(handed, balancedTo(handed, added), own)).toThrow(BalanceRefused);
    }
  });

  it('that was already made out to this wallet is a promise', async () => {
    const handed = await handedOf({ [SEGMENT]: {} }, privateCoinFor(OTHER_TOKEN, 7n, zswap));
    /* RED WHEN: a promised private coin is told as leaving, or taken off. */
    expect(whatLeavesThisWallet(handed, balancedTo(handed), own)).toEqual({
      leaves: [],
      fee: 0n,
      promised: [{ kind: 'private', token: OTHER_TOKEN, amount: 7n }]
    });
  });
});

it('tells the DUST that is spent for the fee, as the recipe itself does', async () => {
  const handed = await handedOf({ [SEGMENT]: {} });
  const recipe = balancedTo(handed, theFeeFor(unprovenOf({ [SEGMENT]: {} })));
  const { fee } = whatLeavesThisWallet(handed, recipe, own);
  /* RED WHEN: a person is asked for less DUST than the transaction spends. */
  expect(fee).toBeGreaterThan(0n);
  expect(fee).toBe(feeFromRecipe(recipe));
});

describe('what cannot be read', () => {
  it('is refused: other bytes, another kind of transaction, a part that was changed', async () => {
    const handed = await handedOf({ [SEGMENT]: {} });
    const another = await handedOf({ [SEGMENT]: {}, [OTHER_SEGMENT]: {} });
    const unproven = adopted('Unproven', unprovenOf({ [SEGMENT]: {} }), DefaultForkSchedule.v9);
    const other: BalancingRecipe = {
      type: 'UNPROVEN_TRANSACTION',
      protocolVersion: DefaultForkSchedule.v9,
      transaction: unproven
    };
    /* RED WHEN: the wallet signs what it did not understand. */
    expect(() => proven(new Uint8Array([1, 2, 3]))).toThrow(BalanceRefused);
    expect(() => whatLeavesThisWallet(handed, other, own)).toThrow(BalanceRefused);
    expect(() => whatLeavesThisWallet(handed, balancedTo(another), own)).toThrow(BalanceRefused);
  });
});

it('reads what the wallet library itself makes of a transaction that owes public money', async () => {
  const here = aWalletHere();
  const running = await runningWallet(here.open, 0, doorsHere());
  await onceRead(running);
  const address = String(unshieldedKeystoreFor(here.open, 0).getAddress());
  const mine: OwnMoney = { address, zswap: ZswapSecretKeys.fromSeed(here.open.moneyAt(0).zswap) };
  const handed = await handedOf({
    [SEGMENT]: { guaranteed: { makes: [to(THEIRS, 11_000n, NIGHT_UNSHIELDED_RAW)] } }
  });
  const recipe = await running.facade.balanceUnboundTransaction(running.facade.adoptTransaction(handed, 'Unbound'), {
    ttl: TTL,
    tokenKindsToBalance: ['unshielded']
  });
  /* RED WHEN: the library balances in a way this reading does not know, which would refuse every payment. */
  expect(whatLeavesThisWallet(handed, recipe, mine)).toEqual({
    leaves: [publicly(NIGHT_UNSHIELDED_RAW, 11_000n)],
    fee: 0n,
    promised: []
  });
  await running.release();
});
