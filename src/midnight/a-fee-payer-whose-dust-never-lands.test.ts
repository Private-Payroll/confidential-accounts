/** What the fee payer tells whoever holds its wallet of a fee, and what it waits for before it gives one. */
import type { LifecycleEntry } from '@midnightntwrk/wallet-sdk/facade';
import {
  heldAsItIs,
  lifecycleEntry,
  sponsorWalletStandIn
} from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import type { FeePayerView, ViewTiming } from 'vaults-core/midnight/fee-payer-view.js';
import { mayLandUntil } from 'vaults-core/midnight/intent-lifetime.js';
import { ASK_THE_CHAIN_AGAIN_MS } from 'vaults-core/midnight/payer-time.js';
import { type SponsorWallet, type SponsorWalletHeld, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import { describe, expect, it } from 'vitest';

const spending = (coins: readonly bigint[]) =>
  new Map([[1, { dustActions: { spends: coins.map((oldNullifier) => ({ vFee: 1n, oldNullifier })) } }]]);

/** A wallet that pays each fee from the coins named in turn, on a chain past every deadline that shows only `landed`. */
const payingFrom = (coins: bigint[][], landed = new Set<string>(), over: object = {}): SponsorWallet => {
  let paid = 0;
  const view: FeePayerView = {
    lastAccepted: null,
    applied: () => 30n,
    tip: () => Promise.resolve(30n),
    shows: (hash) => Promise.resolve(landed.has(hash)),
    numbers: () => '',
    note: () => undefined,
    chainTime: () => Promise.resolve(Date.now() + 60_000)
  };
  return sponsorWalletStandIn({
    handleOf: (tx: unknown) => tx,
    ledgerTransactionOf: (tx: unknown) => tx,
    balanceFinalizedTransaction: (tx: unknown) => Promise.resolve({ originalTransaction: tx }),
    finalizeRecipe: () => {
      const at = paid;
      paid += 1;
      return Promise.resolve({ intents: spending(coins[at] ?? []), transactionHash: () => `h${at}` });
    },
    revert: () => Promise.resolve(),
    estimateFee: () => Promise.resolve(1n),
    paidFee: () => Promise.resolve(1n),
    balances: () => Promise.resolve({ dust: 1n, night: 1n }),
    lifecycle: () => Promise.resolve([]),
    view,
    ...over
  });
};

const payerOver = (wallet: SponsorWallet, over: Partial<SponsorWalletHeld>, timing?: ViewTiming) =>
  new WalletFeeSponsor(wallet, { perTransaction: 1_000n }, undefined, undefined, timing, {
    ...heldAsItIs,
    ...over
  });

describe('A FEE THAT NEVER LANDED BY ITS DEADLINE', () => {
  const telling = (wallet: SponsorWallet, next: SponsorWalletHeld['next'] = () => null) => {
    const told: { tx: object; coins: readonly bigint[] }[] = [];
    const payer = payerOver(wallet, { next, neverLanded: (tx, coins) => told.push({ tx, coins }) });
    const paid = async (customer: object = {}) => (await payer.addFeeToHandBack(customer, new Date())).finalised;
    return { told, payer, paid };
  };

  it('is told with the coins this payer paid it from, and one that landed is not', async () => {
    const { told, payer, paid } = telling(payingFrom([[8n, 7n], [9n]], new Set(['h1'])));
    const [never, landed] = [await paid(), await paid()];
    expect(await payer.landed?.(never, new Date())).toBe(false);
    expect(await payer.landed?.(landed, new Date())).toBe(true);
    /* RED WHEN: whoever holds the wallet never hears that a fee did not land, or hears it of one that did. */
    expect(told).toEqual([{ tx: never, coins: [8n, 7n] }]);
  });

  it("is never taken from a caller's word: neither the DUST a customer spends, nor a fee this payer did not add", async () => {
    const { told, payer, paid } = telling(payingFrom([[1n, 7n]]));
    await payer.landed?.(await paid({ intents: spending([7n]) }), new Date());
    await payer.landed?.({ intents: spending([1n]), transactionHash: () => 'theirs' }, new Date());
    /* RED WHEN: anybody can have the payer doubt a coin, with a coin or a transaction of their own. */
    expect(told.map(({ coins }) => coins)).toEqual([[1n]]);
  });

  it('is not told of a fee the wallet before the rebuilt one paid', async () => {
    let next: SponsorWallet | null = null;
    const { told, payer, paid } = telling(payingFrom([[7n]]), () => next);
    const old = await paid();
    next = payingFrom([[7n]]);
    await paid();
    expect(await payer.landed?.(old, new Date())).toBe(false);
    /* RED WHEN: what the old wallet paid counts against the DUST just read from the chain. */
    expect(told).toEqual([]);
  });
});

describe('WHEN NO FEE IS GIVEN, AND UNTIL WHEN', () => {
  const now = 1_000_000;
  const at = (): ViewTiming => ({ waitMs: 1, pollMs: 1, now: () => now, sleep: () => Promise.resolve() });
  const refusedUntil = (payer: WalletFeeSponsor) =>
    payer.addFeeToHandBack({}, new Date(now + 5)).then(
      () => 'paid',
      (e: unknown) => e
    );

  it('each fee is told with its deadline before it is handed out, and before the wallet is written down', async () => {
    const heard: unknown[] = [];
    const payer = payerOver(payingFrom([[7n]]), {
      feeGiven: async (until) => heard.push(until),
      save: async () => heard.push('saved')
    });
    await payer.addFeeToHandBack({}, new Date(77_000));
    /* RED WHEN: a restart cannot know that a fee is out, or a save older than the fee reads as one that knows it. */
    expect(heard).toEqual([77_000, 'saved']);
  });

  it('a payer that does not know which of its coins are out gives none before the last of them can land', async () => {
    const payer = payerOver(payingFrom([[7n]]), { noFeeBefore: () => now + 9 }, at());
    /* RED WHEN: a coin given before a restart is given again after it. */
    expect(await refusedUntil(payer)).toMatchObject({ code: 'fee-not-paid', nothingWasSent: true, until: now + 9 });
  });

  it('once a wallet built again waits, the old one gives no new fee, and says until when', async () => {
    const waiting = (last: number | null, entries: LifecycleEntry[], waits = true) =>
      payerOver(
        payingFrom([[7n]], undefined, { lifecycle: () => Promise.resolve(entries) }),
        { waits: () => waits, lastFeeEnds: () => last },
        at()
      );
    const open = [lifecycleEntry(['h'], { _tag: 'Finalized' })];
    /* RED WHEN: on a busy payer new fees keep the old wallet, with its spent coin, paying for ever. */
    expect(await refusedUntil(waiting(now + 9, open))).toMatchObject({
      code: 'fee-not-paid',
      until: mayLandUntil(now + 9)
    });
    /* RED WHEN: a time already past is named, while the chain has yet to say what became of the last fee. */
    expect(await refusedUntil(waiting(now - mayLandUntil(9), open))).toMatchObject({
      until: now + ASK_THE_CHAIN_AGAIN_MS
    });
    /* RED WHEN: a payer with no other wallet to change to stops for a fee that is still open. */
    expect(await refusedUntil(waiting(now + 9, open, false))).toBe('paid');
  });

  it('a wallet that cannot say what it awaits is let go once the last fee given can no longer land', async () => {
    const heard: string[] = [];
    const next = payingFrom([[7n]]);
    const over = (last: number) =>
      payerOver(
        payingFrom([], undefined, { lifecycle: () => Promise.reject(new Error('unreadable')) }),
        {
          waits: () => true,
          lastFeeEnds: () => last,
          next: () => {
            heard.push('taken over');
            return next;
          }
        },
        at()
      );
    expect(await refusedUntil(over(now))).toMatchObject({ code: 'fee-not-paid' });
    expect(heard).toEqual([]);
    /* RED WHEN: a lifecycle that never reads stops every fee for good. */
    expect(await refusedUntil(over(now - (mayLandUntil(0) + 1)))).toBe('paid');
    expect(heard).toEqual(['taken over']);
  });
});
