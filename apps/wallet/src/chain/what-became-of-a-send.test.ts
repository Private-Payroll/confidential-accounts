/** What became of a payment that left, row by row: what each sign says, and what it does not say when another is missing. */
import type { WalletEntry } from '@midnightntwrk/wallet-sdk-facade';
import { type ObservedValueOf, of } from 'rxjs';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { DustPass } from 'vaults-core/midnight/projections-dust-wallet.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChainAnswer, ChainReader } from './seen-on-the-chain.js';
import type { SendAsked } from './send-record.js';
import { liveChain } from './the-live-chain.js';
import { lookedAtOnceMore, type PayingWallet, whatBecameOf } from './what-became-of-a-send.js';

const askIndexer = vi.hoisted(() => vi.fn());
vi.mock('@midnightntwrk/wallet-sdk-indexer-client/effect', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  QueryRunner: { runPromise: askIndexer }
}));

const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
const DEADLINE = 1_800_000_000_000;
const PAST = DEADLINE + LANDS_BY_MARGIN_MS + 1;
const SEND: SendAsked = {
  identifiers: ['aa', 'bb'],
  kind: 'unshielded',
  parts: [7],
  ttlAt: DEADLINE,
  feeSpent: ['7', '8'],
  fromBlock: '1200'
};

/** The chain as each look finds it; every ask of it is noted in order. */
let says: { status: Readonly<Record<string, ChainAnswer | 'silent'>>; block: { height: number; time: number } | null };
let asked: string[];
const chain: ChainReader = {
  status: async (identifier) => {
    asked.push(identifier);
    const said = says.status[identifier] ?? { found: false };
    if (said === 'silent') throw new Error('the indexer did not answer');
    return said;
  },
  newestBlock: async () => {
    asked.push('block');
    if (says.block === null) throw new Error('the indexer did not answer');
    return says.block;
  }
};
const shown = (status: string): ChainAnswer => ({ found: true, status });

const reading = (over: Partial<DustPass> = {}): DustPass => ({
  lookedFrom: 600n,
  readTo: 2_000n,
  unspent: new Set([7n, 8n, 9n]),
  ...over
});
const TWICE = [reading({ readTo: 2_000n }), reading({ readTo: 2_001n })];

type State = ObservedValueOf<ReturnType<PayingWallet['facade']['state']>>;
type Status = State['lifecycle'][number]['status'];
type Lifecycle = WalletEntry['lifecycle'];

/** The wallet that runs, as this device and the wallet SDK have left it. */
const aWallet = ({
  record,
  entry,
  dust = [],
  identifiers = SEND.identifiers
}: {
  record?: Status;
  entry?: { lifecycle: Lifecycle; status?: WalletEntry['status'] };
  dust?: readonly DustPass[];
  identifiers?: readonly string[];
} = {}): PayingWallet => ({
  facade: {
    state: () => of(standIn<State>({ lifecycle: record === undefined ? [] : [{ identifiers, status: record }] })),
    getAllFromTxHistory: async () =>
      entry === undefined ? [] : [standIn<WalletEntry>({ hash: 'h', identifiers: [...identifiers], ...entry })]
  },
  dustReadings: () => dust
});

const FINALIZED: Lifecycle = { status: 'finalized' };
const REJECTED: Lifecycle = { status: 'rejected', rejectedAt: new Date(0) };
const BY_THE_CLOCK: Status = { _tag: 'Rejected', reason: { _tag: 'TTLPassed' } };

beforeEach(() => {
  asked = [];
  says = { status: {}, block: { height: 1_990, time: PAST } };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what the wallet itself was shown by the chain', () => {
  it.each([
    ['a finalized entry that succeeded', { entry: { lifecycle: FINALIZED, status: 'SUCCESS' } }, 'sent'],
    ['a finalized entry that failed', { entry: { lifecycle: FINALIZED, status: 'FAILURE' } }, 'failed'],
    ['a confirmed record', { record: { _tag: 'Confirmed' } }, 'sent'],
    [
      'a record the chain refused',
      { record: { _tag: 'Rejected', reason: { _tag: 'Refused', segments: [] } } },
      'failed'
    ],
    [
      'a record of which its own part failed',
      { record: { _tag: 'PartialSuccess', segments: [{ id: 7, success: false }] } },
      'failed'
    ],
    [
      'a record of which its own part held',
      { record: { _tag: 'PartialSuccess', segments: [{ id: 7, success: true }] } },
      'sent'
    ]
  ] as const)('%s tells it, and the chain is not asked', async (_, held, name) => {
    expect(await whatBecameOf(SEND, chain)(aWallet(held))).toMatchObject({ name });
    expect(asked).toEqual([]);
  });

  it('a failure is told in what it means for the money, never in the words of the chain', async () => {
    says.status = { aa: shown('FAILURE') };
    expect(await whatBecameOf(SEND, chain)(null)).toMatchObject({
      reason:
        'The network refused this payment, so the money was not sent. The network fee may still have been used. Before you send it again, check that the address and amount are right.'
    });
  });

  it('is asked about by the wallet SDK alone while it follows the payment and no block is past the deadline', async () => {
    says = { status: { aa: shown('SUCCESS') }, block: { height: 1_100, time: DEADLINE } };
    const followed = aWallet({ record: { _tag: 'Submitted' }, dust: TWICE });
    /* RED WHEN: every payment on its way is asked about twice over. */
    expect(await whatBecameOf(SEND, chain)(followed)).toBeNull();
    expect(asked).toEqual(['block']);
    says = { status: {}, block: { height: 1_990, time: PAST } };
    /* RED WHEN: a device whose clock is slow holds a payment that never went through as still looked for. */
    expect(await whatBecameOf(SEND, chain)(followed)).toMatchObject({ name: 'never' });
  });
});

describe('a payment the chain applied in part', () => {
  const partly = (...parts: readonly (readonly [number, boolean])[]): ChainAnswer => ({
    found: true,
    status: 'PARTIAL_SUCCESS',
    segments: parts.map(([id, success]) => ({ id, success }))
  });
  const { parts: _, ...older } = SEND;

  it.each([
    ['a private one, which sits in the part that always runs', { kind: 'shielded', parts: [0] }, 'sent'],
    ['a public one whose own part held', { parts: [7] }, 'sent'],
    ['a public one whose own part failed', { parts: [9] }, 'failed'],
    ['one with money in the part that always runs and in one that failed', { parts: [0, 9] }, 'unconfirmed'],
    ['one with money in one that held and in one that failed', { parts: [7, 9] }, 'unconfirmed']
  ] as const)('%s, beside the part of somebody else', async (_name, over, name) => {
    says.status = { aa: partly([0, true], [7, true], [9, false]) };
    /* RED WHEN: money that moved is told as not sent because a part that is not ours failed, and is paid again. */
    expect(await whatBecameOf({ ...SEND, ...over }, chain)(null)).toMatchObject({ name });
  });

  it('is judged by its kind where its record does not say where its money sits', async () => {
    says.status = { aa: partly([0, true], [7, false]) };
    expect(await whatBecameOf({ ...older, kind: 'shielded' }, chain)(null)).toMatchObject({ name: 'sent' });
    /* RED WHEN: nobody can tell which part was the payment, and it is told as failed or looked for for ever. */
    const told = await whatBecameOf(older, chain)(null);
    expect(told).toMatchObject({ name: 'unconfirmed' });
    /* RED WHEN: it says the payment may well have gone through because its fee was spent, which nobody looked at. */
    expect(told).not.toHaveProperty('feeGone');
    expect(await lookedAtOnceMore(older, chain)).toMatchObject({ name: 'let-go' });
  });

  it('is not judged by a history that names no part, but by the chain', async () => {
    says.status = { aa: partly([7, false]) };
    const entry = { lifecycle: FINALIZED, status: 'PARTIAL_SUCCESS' } as const;
    expect(await whatBecameOf(SEND, chain)(aWallet({ entry }))).toMatchObject({ name: 'failed' });
  });
});

describe('what the wallet SDK concludes by itself is no answer', () => {
  it.each([
    ['ended by the clock of this device', { record: BY_THE_CLOCK }],
    ['called rejected in the history', { entry: { lifecycle: REJECTED } }],
    ['called rejected in the history, with a failure beside it', { entry: { lifecycle: REJECTED, status: 'FAILURE' } }],
    ['given back', { record: { _tag: 'Reverted' } }],
    ['ended unsent, as one saved before it left is', { record: { _tag: 'Expired' } }],
    ['saved as finished, before it left', { record: { _tag: 'Finalized' } }],
    ['finalized with no word on how', { entry: { lifecycle: FINALIZED } }]
  ] as const)(
    '%s: one that landed is told as sent, and one the chain does not show yet is looked for',
    async (_, held) => {
      says.status = { aa: { found: false }, bb: shown('SUCCESS') };
      /* RED WHEN: a payment that landed is told as failed because this device stopped waiting for it. */
      expect(await whatBecameOf(SEND, chain)(aWallet(held))).toMatchObject({ name: 'sent' });
      says = { status: {}, block: { height: 1_100, time: DEADLINE - HOUR_MS / 2 } };
      expect(await whatBecameOf(SEND, chain)(aWallet({ ...held, dust: TWICE }))).toBeNull();
    }
  );

  it('a record of another payment says nothing of this one', async () => {
    const other = aWallet({ record: { _tag: 'Confirmed' }, identifiers: ['aa'] });
    expect(await whatBecameOf(SEND, chain)(other)).toBeNull();
  });

  it('a landed payment whose record and entry are both gone is told as sent', async () => {
    says.status = { bb: shown('SUCCESS') };
    expect(await whatBecameOf(SEND, chain)(aWallet())).toMatchObject({ name: 'sent' });
  });

  it('a wallet that cannot be read leaves the chain to be asked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    says.status = { aa: shown('SUCCESS') };
    const broken = aWallet();
    const facade = { ...broken.facade, getAllFromTxHistory: () => Promise.reject(new Error('gone')) };
    expect(await whatBecameOf(SEND, chain)({ ...broken, facade })).toMatchObject({ name: 'sent' });
  });
});

describe('a payment that never went through', () => {
  it('is told when a block is past its deadline, the chain holds none of it, and its fee is unspent twice', async () => {
    expect(await whatBecameOf(SEND, chain)(aWallet({ record: BY_THE_CLOCK, dust: TWICE }))).toMatchObject({
      name: 'never'
    });
    /* RED WHEN: the payment is looked for before that block is read, so one that landed in between is missed. */
    expect(asked).toEqual(['block', 'aa', 'bb']);
  });

  const missing: readonly {
    readonly why: string;
    readonly set?: () => void;
    readonly dust?: readonly DustPass[];
    readonly over?: Partial<SendAsked>;
  }[] = [
    { why: 'no block could be read', set: () => (says.block = null) },
    { why: 'no block is past the deadline', set: () => (says.block = { height: 1_990, time: DEADLINE - 1 }) },
    { why: 'a block is within the margin', set: () => (says.block = { height: 1_990, time: PAST - 1 }) },
    { why: 'one ask of the two failed', set: () => (says.status = { bb: 'silent' }) },
    {
      why: 'the indexer is down',
      set: () => (says = { status: { aa: 'silent', bb: 'silent' }, block: null })
    },
    { why: 'its status is one nobody knows', set: () => (says.status = { aa: shown('SOMETHING_NEW') }) },
    { why: 'the DUST was read once', dust: [reading()] },
    { why: 'the DUST was read twice to one block', dust: [reading(), reading()] },
    { why: 'a reading ended before that block', dust: [reading({ readTo: 1_989n }), reading()] },
    {
      why: 'a reading looked from a later block',
      dust: [reading({ lookedFrom: 1_201n, readTo: 2_001n }), reading()]
    },
    { why: 'the DUST of its fee is not known', over: { feeSpent: [] } },
    {
      why: 'the DUST had been read to no block',
      dust: TWICE.map((one) => ({ ...one, lookedFrom: 0n })),
      over: { fromBlock: '0' }
    }
  ];
  it.each(missing)('is not told, and no button is offered, while $why', async ({ set, dust = TWICE, over }) => {
    set?.();
    /* RED WHEN: any one of the signs is taken for the others. */
    expect(await whatBecameOf({ ...SEND, ...over }, chain)(aWallet({ record: BY_THE_CLOCK, dust }))).toBeNull();
  });

  it('is not told by a wallet with no reading, whatever this device takes the time to be', async () => {
    for (const off of [2 * HOUR_MS, -2 * HOUR_MS]) {
      vi.useFakeTimers({ toFake: ['Date'], now: DEADLINE + off });
      says.block = { height: 1_100, time: DEADLINE - HOUR_MS / 2 };
      /* RED WHEN: a clock two hours fast ends a payment the chain can still take. */
      expect(await whatBecameOf(SEND, chain)(aWallet({ record: BY_THE_CLOCK, dust: TWICE }))).toBeNull();
      says.block = { height: 1_990, time: PAST };
      expect(await whatBecameOf(SEND, chain)(aWallet({ record: BY_THE_CLOCK, dust: TWICE }))).toMatchObject({
        name: 'never'
      });
    }
  });

  it('of an indexer that was behind, is told as sent once it has caught up', async () => {
    const look = whatBecameOf(SEND, chain);
    says.block = { height: 1_100, time: DEADLINE - HOUR_MS / 2 };
    expect(await look(aWallet({ record: BY_THE_CLOCK, dust: TWICE }))).toBeNull();
    says = { status: { bb: shown('SUCCESS') }, block: { height: 1_990, time: PAST } };
    expect(await look(aWallet({ record: BY_THE_CLOCK, dust: TWICE }))).toMatchObject({ name: 'sent' });
  });

  it('is still looked for on the chain after that, and only what the chain says is told', async () => {
    const look = whatBecameOf(SEND, chain, true);
    expect(await look(aWallet({ dust: TWICE }))).toBeNull();
    says.status = { aa: shown('SUCCESS') };
    /* RED WHEN: a payment told as never gone through is never corrected. */
    expect(await look(aWallet({ dust: TWICE }))).toMatchObject({ name: 'sent' });
  });
});

describe('a payment nobody can say of', () => {
  const later = (ms: number, height: number): void => {
    says.block = { height, time: PAST + ms };
  };

  it('is told as not known only when the DUST could not be read for seven minutes of the chain', async () => {
    const look = whatBecameOf(SEND, chain);
    expect(await look(null)).toBeNull();
    later(7 * MINUTE_MS - 1, 2_060);
    expect(await look(null)).toBeNull();
    later(7 * MINUTE_MS, 2_070);
    const told = await look(null);
    expect(told).toMatchObject({ name: 'unconfirmed' });
    expect(told).not.toHaveProperty('feeGone');
  });

  it('with DUST of its fee gone, may well have gone through: it is told after the chain was asked past a later block', async () => {
    const gone = aWallet({ dust: [reading(), reading({ readTo: 2_001n, unspent: new Set([7n, 9n]) })] });
    const look = whatBecameOf(SEND, chain);
    /* RED WHEN: the button comes while an indexer that is behind may yet show the payment. */
    expect(await look(gone)).toBeNull();
    expect(await look(gone)).toBeNull();
    later(6_000, 1_991);
    expect(await look(gone)).toMatchObject({ name: 'unconfirmed', feeGone: true });
  });

  it('counts DUST found gone before the deadline, but not by a pass from before the payment', async () => {
    const early = { lookedFrom: 1_200n, readTo: 1_300n, unspent: new Set([8n]) };
    const look = whatBecameOf(SEND, chain);
    expect(await look(aWallet({ dust: [early] }))).toBeNull();
    later(6_000, 1_991);
    /* RED WHEN: the pass that found the spend is passed over because it was read too early to show a payment unspent. */
    expect(await look(aWallet({ dust: [early] }))).toMatchObject({ name: 'unconfirmed', feeGone: true });
    const before = whatBecameOf(SEND, chain);
    const older = aWallet({ dust: [{ ...early, lookedFrom: 500n, readTo: 1_199n }] });
    expect(await before(older)).toBeNull();
    later(12_000, 1_992);
    /* RED WHEN: DUST made after that pass, and paid with later, reads as spent. */
    expect(await before(older)).toBeNull();
  });

  it('with DUST of its fee gone, is never told as never gone through, whatever is read next', async () => {
    const look = whatBecameOf(SEND, chain);
    await look(aWallet({ dust: [reading({ unspent: new Set() })] }));
    later(6_000, 1_991);
    expect(await look(aWallet({ dust: TWICE }))).toMatchObject({ name: 'unconfirmed', feeGone: true });
  });

  it('is not told by a chain that stands still, however long this device waits', async () => {
    const look = whatBecameOf(SEND, chain);
    await look(null);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 24 * HOUR_MS });
    expect(await look(null)).toBeNull();
  });
});

describe('the chain asked once more as the person asks to pay the same again', () => {
  it('lets it go only when a block past the deadline is read and the chain holds none of it', async () => {
    expect(await lookedAtOnceMore(SEND, chain)).toMatchObject({ name: 'let-go' });
    says.status = { bb: 'silent' };
    /* RED WHEN: the press frees a second payment that nothing was asked about. */
    expect(await lookedAtOnceMore(SEND, chain)).toBeNull();
    says = { status: {}, block: null };
    expect(await lookedAtOnceMore(SEND, chain)).toBeNull();
    says.block = { height: 1, time: DEADLINE };
    expect(await lookedAtOnceMore(SEND, chain)).toBeNull();
  });

  it('tells that it landed after all, where the chain shows it', async () => {
    says.status = { aa: shown('SUCCESS') };
    expect(await lookedAtOnceMore(SEND, chain)).toMatchObject({ name: 'sent' });
  });

  it('ends though the indexer takes the question and never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    askIndexer.mockImplementation(() => new Promise(() => undefined));
    const asking = lookedAtOnceMore(SEND, liveChain);
    /* RED WHEN: a question has no end, so one that hangs holds the look for ever. */
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await asking).toBeNull();
  });
});
