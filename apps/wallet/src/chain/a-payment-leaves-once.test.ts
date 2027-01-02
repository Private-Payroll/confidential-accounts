// @vitest-environment jsdom
/** One payment sent from two tabs, driven through the real engine over a pretend chain: what leaves, and what is told. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromWords, newSecret } from 'midnight-identity';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NETWORK } from '../config.js';
import { aBrowserWith } from '../testing/open-wallet.js';
import { aSecondTab } from '../testing/wallets-here.js';
import { readSends, sendRecordsFor, understoodSend } from './pending.js';
import { type Rehearsal, rehearsalDoors, startRehearsal } from './rehearsal.js';
import type * as SeenOnTheChain from './seen-on-the-chain.js';
import type { ChainReader } from './seen-on-the-chain.js';
import { parseRecipient, type SendDoors, type SendState } from './send.js';
import { runSend } from './send-engine.js';
import { unshieldedKeystoreFor } from './unshielded.js';
import { whatBecameOf } from './what-became-of-a-send.js';

/** The wait for the chain to show a final payment, cut short enough for a test and long enough for a third look. */
vi.mock('./seen-on-the-chain.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SeenOnTheChain>()),
  SHOWN_ONCE_FINAL_MS: 4_000
}));

Object.assign(globalThis, { Buffer: PolyfillBuffer });

const ours = identityFromWords(TEST_MNEMONIC);
const secret = newSecret();
const HOUR_MS = 60 * 60 * 1000;
const payeeOf = (account: number) =>
  parseRecipient(unshieldedKeystoreFor(ours, account).getBech32Address().asString(), NETWORK);
const PLAN = { recipient: payeeOf(2), stars: 1_500_000n };

let browser: TestBrowser;
/** How many payments were handed to the network, by any tab. */
let left: number;
const running: Rehearsal[] = [];
beforeEach(async () => {
  vi.restoreAllMocks();
  browser = await aBrowserWith(secret);
  left = 0;
});
afterEach(async () => {
  for (const one of running.splice(0).reverse()) await one.stop();
});

async function aRehearsal(options: Parameters<typeof startRehearsal>[2] = {}): Promise<Rehearsal> {
  const rehearsal = await startRehearsal(ours, 0, options);
  const { facade } = rehearsal;
  const submit = facade.submitTransaction.bind(facade);
  vi.spyOn(facade, 'submitTransaction').mockImplementation((tx) => {
    left += 1;
    return submit(tx);
  });
  running.push(rehearsal);
  return rehearsal;
}

/** Presses Send in one tab and answers how to wait for a state of it, and its controls. */
function pressed(
  start: typeof runSend,
  rehearsal: Rehearsal,
  pending: SendDoors['pending'],
  { plan = PLAN, chain = rehearsal.chain }: { plan?: typeof PLAN; chain?: ChainReader } = {}
) {
  const states: SendState[] = [];
  const doors: SendDoors = {
    ...rehearsalDoors(ours, 0),
    chain,
    facade: async () => rehearsal.facade,
    pending
  };
  const sending = start(doors, plan, (state) => states.push(state));
  const reaches = (...names: readonly SendState['name'][]): Promise<SendState> =>
    vi.waitFor(
      () => {
        const state = states.find(({ name }) => names.includes(name));
        if (state === undefined)
          throw new Error(
            `it stands at ${JSON.stringify(states.at(-1), (_, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`
          );
        return state;
      },
      { timeout: 30_000, interval: 10 }
    );
  return { sending, reaches };
}

const holds = async ({ facade }: Rehearsal): Promise<bigint> => {
  const { unshielded } = await facade.waitForSyncedState();
  return Object.values(unshielded.balances).reduce((sum, stars) => sum + stars, 0n);
};

describe('the same payment confirmed in two tabs', () => {
  it('leaves once: the other gets its coins back and is told it was already sent', async () => {
    const [mine, theirs] = [await aRehearsal(), await aRehearsal()];
    const tab = await aSecondTab(browser, secret);
    const here = pressed(runSend, mine, sendRecordsFor(secret, 0));
    const there = pressed(tab.runSend, theirs, tab.sendRecordsFor(secret, 0));
    await Promise.all([here.reaches('confirm'), there.reaches('confirm')]);
    const released = vi.spyOn(theirs.facade, 'revert');
    here.sending.confirm();
    await here.reaches('sent');
    there.sending.confirm();
    // RED WHEN: a first one that already landed is not looked for as the second is written down.
    expect(await there.reaches('refused')).toMatchObject({ code: 'already-sent' });
    expect(left).toBe(1);
    expect(released).toHaveBeenCalledOnce();
    expect(await holds(theirs)).toBe(5_000_000_000n);
    expect((await readSends(secret)).records).toHaveLength(1);
    tab.store.close();
  }, 60_000);

  it('stops an old confirm screen after the first one was understood and its hour has passed', async () => {
    const rehearsal = await aRehearsal();
    const records = sendRecordsFor(secret, 0);
    const old = pressed(runSend, rehearsal, records);
    await old.reaches('confirm');
    const draft = {
      identifiers: ['first'],
      kind: 'unshielded' as const,
      recipientBech32: unshieldedKeystoreFor(ours, 2).getBech32Address().asString(),
      stars: PLAN.stars,
      feeSpecks: 1n,
      ttlAt: Date.now() + HOUR_MS,
      parts: [1],
      feeSpent: ['7'],
      fromBlock: '1'
    };
    await records.write(draft, new Map());
    await records.settle('first', { name: 'sent', at: Date.now() });
    await understoodSend(secret, 'first');
    const later = Date.now() + 2 * HOUR_MS;
    vi.spyOn(Date, 'now').mockImplementation(() => later);
    old.sending.confirm();
    expect(await old.reaches('refused')).toMatchObject({ code: 'already-sent' });
    expect(left).toBe(0);
  }, 60_000);

  it('stops at one that left and landed between the press and the confirm screen', async () => {
    const rehearsal = await aRehearsal();
    const records = sendRecordsFor(secret, 0);
    let meanwhile: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      meanwhile = resolve;
    });
    const looked = vi.fn();
    const pending: SendDoors['pending'] = {
      ...records,
      atThePress: async (payment) => {
        const before = await records.atThePress(payment);
        looked();
        return before;
      }
    };
    const facade = rehearsal.facade;
    const synced = facade.waitForSyncedState.bind(facade);
    vi.spyOn(facade, 'waitForSyncedState').mockImplementation(async (...args) => {
      await slow;
      return synced(...args);
    });
    const one = pressed(runSend, rehearsal, pending);
    await vi.waitFor(() => expect(looked).toHaveBeenCalled());
    const recipientBech32 = unshieldedKeystoreFor(ours, 2).getBech32Address().asString();
    const ttlAt = Date.now() + HOUR_MS;
    const draft = { identifiers: ['other'], kind: 'unshielded' as const, recipientBech32, stars: PLAN.stars };
    await records.write({ ...draft, feeSpecks: 1n, ttlAt, parts: [1], feeSpent: ['7'], fromBlock: '1' }, new Map());
    await records.settle('other', { name: 'sent', at: Date.now() });
    meanwhile();
    await one.reaches('confirm');
    one.sending.confirm();
    // RED WHEN: what was here is noted as the confirm screen is drawn, and not at the press.
    expect(await one.reaches('refused')).toMatchObject({ code: 'already-sent' });
    expect(left).toBe(0);
  }, 60_000);
});

describe('a press more than an hour old when its confirm screen would be drawn', () => {
  it('gives the coins back, draws no confirm screen and asks for Send again', async () => {
    const rehearsal = await aRehearsal();
    const released = vi.spyOn(rehearsal.facade, 'revert');
    const pressedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(pressedAt);
    const one = pressed(runSend, rehearsal, sendRecordsFor(secret, 0));
    clock.mockReturnValue(pressedAt + HOUR_MS + 1);
    expect(await one.reaches('confirm', 'refused')).toMatchObject({ name: 'refused', code: 'started-long-ago' });
    expect(released).toHaveBeenCalledOnce();
    expect(await readSends(secret)).toEqual({ records: [], unread: [] });
  }, 60_000);
});

describe('what a record cannot do', () => {
  it('one that is refused for any reason stops the payment, and gives the coins back', async () => {
    const rehearsal = await aRehearsal();
    const one = pressed(runSend, rehearsal, sendRecordsFor(secret, 0));
    await one.reaches('confirm');
    const released = vi.spyOn(rehearsal.facade, 'revert');
    browser.fill('for-good');
    one.sending.confirm();
    expect(await one.reaches('refused')).toMatchObject({ code: 'not-saved', details: expect.any(String) });
    expect(left).toBe(0);
    expect(released).toHaveBeenCalledOnce();
  }, 60_000);

  it('a payment that left stays sent when its outcome cannot be written down, and the console says why', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rehearsal = await aRehearsal();
    const records = sendRecordsFor(secret, 0);
    const cause = new Error('the disk is full');
    const one = pressed(runSend, rehearsal, { ...records, settle: () => Promise.reject(cause) });
    await one.reaches('confirm');
    one.sending.confirm();
    expect((await one.reaches('sent', 'failed', 'unknown', 'refused')).name).toBe('sent');
    await vi.waitFor(() => expect(warned).toHaveBeenCalledWith(expect.any(String), cause));
  }, 60_000);
});

describe('a payment the node calls final', () => {
  const sentOver = async (status: ChainReader['status']) => {
    const rehearsal = await aRehearsal();
    const one = pressed(runSend, rehearsal, sendRecordsFor(secret, 0), { chain: { ...rehearsal.chain, status } });
    await one.reaches('confirm');
    one.sending.confirm();
    return one;
  };

  it('is told as final and not yet seen while the chain says nothing, and corrected by what it says later', async () => {
    const one = await sentOver(() => Promise.resolve({ found: false }));
    /* RED WHEN: silence is told, or recorded, as seen on the chain. */
    expect(await one.reaches('sent', 'failed', 'unknown')).toMatchObject({ name: 'sent', unseen: true });
    await vi.waitFor(
      async () =>
        expect((await readSends(secret)).records).toMatchObject([{ outcome: { name: 'sent', unseen: true } }]),
      10_000
    );
    const [record] = (await readSends(secret)).records;
    if (record === undefined) throw new Error('nothing is kept of the payment');
    const chain: ChainReader = {
      status: () => Promise.resolve({ found: true, status: 'FAILURE' }),
      newestBlock: () => Promise.resolve(null)
    };
    const later = await whatBecameOf(record, chain, true)(null);
    if (later === null) throw new Error('the chain said nothing');
    await sendRecordsFor(secret, 0).settle(record.key, later);
    /* RED WHEN: a payment the network called final and then failed goes on being told as sent. */
    expect((await readSends(secret)).records[0]?.outcome?.name).toBe('failed');
  }, 60_000);

  it('is not held on the screen by a chain that never answers', async () => {
    const one = await sentOver(() => new Promise(() => undefined));
    // RED WHEN: the first look is waited for outside the limit.
    expect(await one.reaches('sent', 'failed', 'unknown')).toMatchObject({ name: 'sent', unseen: true });
  }, 60_000);
});

describe('two different payments open at once', () => {
  it('one in a block is not told as sent before the chain shows that its own part held', async () => {
    const rehearsal = await aRehearsal();
    let looks = 0;
    const chain: ChainReader = {
      ...rehearsal.chain,
      status: () => Promise.resolve(++looks < 3 ? { found: false } : { found: true, status: 'FAILURE' })
    };
    const one = pressed(runSend, rehearsal, sendRecordsFor(secret, 0), { chain });
    await one.reaches('confirm');
    one.sending.confirm();
    // RED WHEN: the first look, a moment too early, is the only one.
    expect((await one.reaches('sent', 'failed', 'unknown', 'refused')).name).toBe('failed');
    expect((await readSends(secret)).records[0]?.outcome?.name).toBe('failed');
  }, 60_000);

  it('that picked the same coin: one lands, the other is told as failed and its coins come back', async () => {
    const mine = await aRehearsal();
    const theirs = await aRehearsal({ simulator: mine.simulator });
    const records = sendRecordsFor(secret, 0);
    const other = { ...PLAN, recipient: payeeOf(3) };
    const { chain } = mine;
    const here = pressed(runSend, mine, records, { chain });
    const there = pressed(runSend, theirs, records, { plan: other, chain });
    await Promise.all([here.reaches('confirm'), there.reaches('confirm')]);
    here.sending.confirm();
    await here.reaches('sent');
    there.sending.confirm();
    // RED WHEN: a payment in a block is told as sent though the chain refused what it pays.
    expect((await there.reaches('sent', 'failed', 'unknown', 'refused')).name).toBe('failed');
    const outcomes = (await readSends(secret)).records.map((r) => r.outcome?.name);
    expect(outcomes.sort()).toEqual(['failed', 'sent']);
    // Only the one that landed is gone from what the refused tab may spend, so it can be pressed again.
    expect(await holds(theirs)).toBe(5_000_000_000n - PLAN.stars);
    const again = pressed(runSend, theirs, records, { plan: other, chain });
    await again.reaches('confirm');
    again.sending.confirm();
    await again.reaches('sent');
    expect(await holds(theirs)).toBe(5_000_000_000n - 2n * PLAN.stars);
  }, 60_000);
});
