// @vitest-environment node
/** What a look makes of the chain's word on each part of a conversion, whose call the ledger may run in either. */
import { ZswapSecretKeys } from '@midnightntwrk/ledger-v9';
import { LedgerTransaction, type PublicDataProvider } from '@midnightntwrk/midnight-js-types';
import { converterOn, wrapRequest } from 'native-token-converter';
import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { expect, it } from 'vitest';

import { facadeWith } from '../../chain/a-facade-for-balancing.test-support.js';
import { provedEmptily } from '../../chain/money-added.test-support.js';
import type { ChainAnswer, ChainReader } from '../../chain/seen-on-the-chain.js';
import { NETWORK } from '../../config.js';
import { ChainWithTheConverter, privateAddressOf } from './a-chain-with-the-converter.test-support.js';
import { whatBecameOfIt } from './what-became-of-it.js';

const { address: converter } = converterOn(NETWORK);
const to = privateAddressOf(ZswapSecretKeys.fromSeed(new Uint8Array(32).fill(1)));
const request = wrapRequest({ networkId: NETWORK, token: 'ab'.repeat(32), amount: 1n, to });
const { zkConfigProvider: keys } = new ChainWithTheConverter().doors;
const LANDS_BY = 1_000_000;
const PAST = LANDS_BY + 5 * 60_000 + 1;

const aCall = (part: 'guaranteed' | 'fallible') =>
  callsIn([[converter, 'wrap', part === 'guaranteed' ? {} : { guaranteed: null, fallible: {} }]]);

/** Looks for one conversion under these ids, on a chain that answers so for each. */
async function looked(
  answers: Readonly<Record<string, ChainAnswer | 'silent'>>,
  { part = 'guaranteed', time = 0 }: { readonly part?: 'guaranteed' | 'fallible'; readonly time?: number } = {}
) {
  const tx = (await provedEmptily(aCall(part), await keys.getVerifierKey('wrap'))).bind();
  const record = { era: 'v9', tx: LedgerTransaction.fromBytes('v9', 'Finalized', tx.serialize()), txHash: 'hash' };
  const publicDataProvider = facadeWith<PublicDataProvider>(['watchForTxData'])({ watchForTxData: async () => record });
  const chain: ChainReader = {
    status: async (id) => {
      const answer = answers[id];
      if (answer === undefined || answer === 'silent') throw new Error('no answer');
      return answer;
    },
    newestBlock: async () => ({ height: 1, time })
  };
  const look = { txIds: Object.keys(answers), landsBy: LANDS_BY };
  return whatBecameOfIt({ publicDataProvider }, chain, request, look);
}

const [[segment = 0] = []] = [...(aCall('fallible').intents ?? [])];
const inPart = (id: number, success: boolean): ChainAnswer => ({
  found: true,
  status: 'PARTIAL_SUCCESS',
  segments: [{ id, success }]
});

it('a call in the part that always runs has landed where another part failed', async () => {
  /* RED WHEN: a payment whose own part was applied is told as refused because another part was not. */
  expect(await looked({ a: inPart(segment, false) })).toEqual({ landed: 'hash' });
});

it('a call whose own part failed is refused at once, since that transaction never runs again', async () => {
  /* RED WHEN: a conversion that can never land holds its token until its time. */
  expect(await looked({ a: inPart(segment, false) }, { part: 'fallible' })).toEqual({ looked: 'refused' });
  expect(await looked({ a: inPart(segment, true) }, { part: 'fallible' })).toEqual({ landed: 'hash' });
  /* RED WHEN: a part nobody told of is taken as failed. */
  expect(await looked({ a: { found: true, status: 'PARTIAL_SUCCESS' } }, { part: 'fallible' })).toEqual({
    looked: 'not-known'
  });
});

it('is not known while one of its tries is, and has landed where any did', async () => {
  const failed: ChainAnswer = { found: true, status: 'FAILURE' };
  /* RED WHEN: one try that failed closes a conversion whose other can still land. */
  expect(await looked({ a: failed, b: 'silent' }, { time: PAST })).toEqual({ looked: 'not-known' });
  expect(await looked({ a: failed, b: { found: false } }, { time: PAST })).toEqual({ looked: 'refused' });
  expect(await looked({ a: failed, b: { found: true, status: 'SUCCESS' } }, { time: PAST })).toEqual({
    landed: 'hash'
  });
  expect(await looked({ a: { found: true, status: 'A_NEW_ONE' } }, { time: PAST })).toEqual({ looked: 'not-known' });
  expect(await looked({})).toEqual({ looked: 'not-known' });
});
