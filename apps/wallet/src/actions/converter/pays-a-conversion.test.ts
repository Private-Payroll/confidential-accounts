// @vitest-environment node
/** The wallet that the converter's library is given for one conversion: what it takes, and what it lets leave. */
import { sampleRawTokenType } from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import type { BalancingRecipe } from '@midnightntwrk/wallet-sdk-facade';
import { converterOn, wrapRequest } from 'native-token-converter';
import { refusedAtTheDoor } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { facadeWith } from '../../chain/a-facade-for-balancing.test-support.js';
import { heldAlone } from '../../chain/coins-in-hand.js';
import { offerOf, withEachIntent } from '../../chain/money-added.test-support.js';
import type * as Recipe from '../../chain/send-recipe.js';
import { NETWORK } from '../../config.js';
import { ChainWithTheConverter, handedOverFor, privateAddressOf } from './a-chain-with-the-converter.test-support.js';
import { FacadeThatPays } from './a-wallet-that-converts.test-support.js';
import { type ConversionPayer, walletThatPaysFor } from './pays-a-conversion.js';

/** By how much the recipe's own fee is misread. */
const misread = vi.hoisted(() => ({ by: 0n }));
vi.mock('../../chain/send-recipe.js', async (real) => {
  const its = await real<typeof Recipe>();
  return { ...its, feeFromRecipe: (recipe: BalancingRecipe) => its.feeFromRecipe(recipe) + misread.by };
});
/* The proofs here are empty, which the ledger's own check refuses. */
vi.mock('../../chain/a-finished-call-checked.js', () => ({ checkedByTheLedger: () => undefined }));

const TOKEN = sampleRawTokenType();
const seeds = { night: new Uint8Array(32).fill(5), zswap: new Uint8Array(32).fill(6) };
let facade: FacadeThatPays;
let request: ReturnType<typeof wrapRequest>;
let doors: string[];
let refusals: unknown[];

beforeEach(() => {
  facade = new FacadeThatPays(
    seeds,
    { token: TOKEN, converter: converterOn(NETWORK).address },
    new ChainWithTheConverter()
  );
  request = wrapRequest({ networkId: NETWORK, token: TOKEN, amount: 60n, to: privateAddressOf(facade.zswap) });
  doors = [];
  refusals = [];
  misread.by = 0n;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const payerWith = (over: Partial<ConversionPayer> = {}) =>
  walletThatPaysFor(request, {
    networkId: NETWORK,
    facade: facadeWith<ConversionPayer['facade']>(['balanceUnboundTransaction', 'submitTransaction'])({ ...facade }),
    untilRead: async () => undefined,
    inHand: heldAlone,
    refused: (refusal, dust) => void refusals.push([refusal.custom, dust.length]),
    own: { address: facade.address, zswap: facade.zswap },
    signSegment: () => Promise.reject(new Error('the facade signs here')),
    confirm: async () => true,
    door: { leave: async () => void doors.push('yes'), notLeft: async () => void doors.push('taken back') },
    ...over
  });
const handle = (raw: Uint8Array) => LedgerTransaction.fromBytes('v9', 'Unbound', raw);
const finishedBy = async (wallet: ReturnType<typeof payerWith>) => {
  const answer = await wallet.walletProvider.balanceTx(handle(await handedOverFor(request, facade.zswap)));
  return LedgerTransaction.fromBytes('v9', 'Finalized', answer.serialize());
};

it('gives the library the account’s own two keys', () => {
  const { walletProvider } = payerWith();
  /* RED WHEN: the private coin is made out to another account's keys. */
  expect([walletProvider.getCoinPublicKey(), walletProvider.getEncryptionPublicKey()]).toEqual([
    facade.zswap.coinPublicKey,
    facade.zswap.encryptionPublicKey
  ]);
});

it('refuses a call with a coin of ours put into it before any coin is chosen', async () => {
  const putThere = withEachIntent(await handedOverFor(request, facade.zswap), (intent) => {
    const makes = [{ value: 5n, owner: 'ab'.repeat(32), type: TOKEN }];
    intent.guaranteedUnshieldedOffer = offerOf({ spends: [facade.coin(5n)], makes });
  });
  /* RED WHEN: the wallet library is handed a coin of the person's that somebody else put there. */
  await expect(payerWith().walletProvider.balanceTx(handle(putThere))).rejects.toMatchObject({
    code: 'Rejected',
    why: 'refused'
  });
  expect(facade.done).toEqual([]);
});

const handedHere = async () => handle(await handedOverFor(request, facade.zswap));

it('refuses where the fee reads as two amounts, before the person is asked', async () => {
  misread.by = 1n;
  const asked = vi.fn<ConversionPayer['confirm']>(async () => true);
  /* RED WHEN: the person approves one fee, and the transaction spends another. */
  await expect(payerWith({ confirm: asked }).walletProvider.balanceTx(await handedHere())).rejects.toThrow(
    'could not read the fee'
  );
  expect(asked).not.toHaveBeenCalled();
  expect(facade.done).toEqual(['balance', 'given back']);
});

it('refuses where a coin it spends came back unsigned', async () => {
  const real = facade.signRecipe;
  facade.signRecipe = async (recipe) => {
    await real(recipe);
    return recipe;
  };
  /* RED WHEN: a payment the chain can only refuse is proved, and sent. */
  await expect(payerWith().walletProvider.balanceTx(await handedHere())).rejects.toThrow('did not sign for all');
  expect(facade.done).toEqual(['balance', 'sign', 'given back']);
});

it('refuses a call that ends later than its record would say, on a device whose clock was set back', async () => {
  const handed = await handedHere();
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 6 * 60_000 });
  /* RED WHEN: the record of a conversion lets go of it while it can still land. */
  await expect(payerWith().walletProvider.balanceTx(handed)).rejects.toThrow('clock of this device');
  expect(facade.done).toEqual([]);
});

it('tells the console the name of an error and none of its words', async () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  facade.first.sign = () => Promise.reject(new Error('no signature'));
  facade.revert = () => Promise.reject(new TypeError('60 of the token'));
  await expect(payerWith().walletProvider.balanceTx(await handedHere())).rejects.toThrow('no signature');
  /* RED WHEN: what a wallet holds is read off the browser's console. */
  expect(said.mock.calls).toEqual([[expect.any(String), 'TypeError']]);
});

it('sends the transaction it finished, once, and no other', async () => {
  const wallet = payerWith();
  const other = await finishedBy(payerWith());
  await expect(wallet.midnightProvider.submitTx(other)).rejects.toThrow('not the transaction this wallet finished');
  const finished = await finishedBy(wallet);
  facade.done.length = 0;
  /* RED WHEN: the library, or a fault in it, has this wallet send what nobody approved. */
  await expect(wallet.midnightProvider.submitTx(other)).rejects.toThrow('not the transaction this wallet finished');
  expect(facade.done).toEqual([]);
  expect(wallet.hasLeft()).toBe(false);
  await wallet.midnightProvider.submitTx(finished);
  await expect(wallet.midnightProvider.submitTx(finished)).rejects.toThrow('not the transaction this wallet finished');
  expect(facade.done).toEqual(['submit']);
  await wallet.end();
  /* RED WHEN: the coins of a payment that left are free for another. */
  expect(facade.done).toEqual(['submit']);
});

it('gives back what it finished and the library did not send on', async () => {
  const wallet = payerWith();
  await finishedBy(wallet);
  facade.done.length = 0;
  await wallet.end();
  /* RED WHEN: a payment the library refuses after the signature holds its coins until they expire. */
  expect(facade.done).toEqual(['given back']);
});

it.each(['leave', 'saveNow'] as const)('sends nothing where it was over by the end of the %s', async (at) => {
  const wallet = payerWith({
    door: {
      leave: async () => void doors.push('yes'),
      notLeft: async () => void doors.push('taken back'),
      [at]: async () => {
        await wallet.end();
        if (at === 'leave') doors.push('yes');
      }
    }
  });
  const finished = await finishedBy(wallet);
  /* RED WHEN: coins already given back are spent by a payment that leaves after all. */
  await expect(wallet.midnightProvider.submitTx(finished)).rejects.toThrow('over before it left');
  expect(facade.done).not.toContain('submit');
  expect(doors).toEqual(['yes', 'taken back']);
  expect(facade.done.filter((step) => step === 'given back')).toHaveLength(1);
  expect(wallet.hasLeft()).toBe(false);
});

it('gives the coins back once, the moment the door refuses', async () => {
  const wallet = payerWith({ door: { leave: () => Promise.reject(new Error('stopped')) } });
  const finished = await finishedBy(wallet);
  await expect(wallet.midnightProvider.submitTx(finished)).rejects.toThrow('stopped');
  /* RED WHEN: the coins wait for the library to be done looking for a payment that never left. */
  expect(facade.done.slice(-1)).toEqual(['given back']);
  await wallet.end();
  expect(facade.done.filter((step) => step === 'given back')).toHaveLength(1);
});

it('has the running wallet hear of the node’s refusal, with the DUST that was spent', async () => {
  const wallet = payerWith();
  const finished = await finishedBy(wallet);
  facade.first.submit = () => refusedAtTheDoor(1010, 'Custom error: 196').then((why) => Promise.reject(why));
  await expect(wallet.midnightProvider.submitTx(finished)).rejects.toThrow();
  /* RED WHEN: a wallet whose DUST the chain no longer knows goes on choosing the same coin. */
  expect(refusals).toEqual([[196, 1]]);
});
