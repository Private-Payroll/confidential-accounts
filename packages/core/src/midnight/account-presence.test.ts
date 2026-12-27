/** Whether an indexer holds the company's account is read by the chain's own time, and never guessed. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { accountPresenceAt, newestBlockNamed } from './account-presence.js';

describe("WHETHER THE COMPANY'S ACCOUNT IS ON THE CHAIN, READ BY THE CHAIN'S OWN TIME", () => {
  const INDEXER = 'https://indexer.example/api/v4/graphql';
  const answering =
    (status: number, body: unknown): typeof fetch =>
    async () =>
      new Response(JSON.stringify(body), { status });
  const BLOCK = { height: 950444, timestamp: 1_792_492_326_000 };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('SAYS NOT HELD ONLY ON A CLEAN ANSWER THAT NAMES THE NEWEST BLOCK AND HOLDS NO CONTRACT, AND HELD WHEN IT HOLDS ONE', async () => {
    /* RED WHEN: an indexer that holds no contract at the address is read as held, or its block time is lost. */
    expect(
      await accountPresenceAt(
        INDEXER,
        'ab'.repeat(32),
        undefined,
        answering(200, { data: { block: BLOCK, contractAction: null } })
      )
    ).toEqual({ held: false, blockHeight: BLOCK.height, blockTime: BLOCK.timestamp });
    expect(
      await accountPresenceAt(
        INDEXER,
        'ab'.repeat(32),
        undefined,
        answering(200, { data: { block: BLOCK, contractAction: { __typename: 'ContractCall' } } })
      )
    ).toEqual({ held: true, blockHeight: BLOCK.height, blockTime: BLOCK.timestamp });
  });

  it('THROWS, NEVER SAYS NOT HELD, WHEN THE INDEXER IS DOWN, REFUSES, NAMES NO BLOCK OR DOES NOT ANSWER FOR THE ADDRESS', async () => {
    const cases: [string, typeof fetch][] = [
      ['a server error', answering(503, { data: { block: BLOCK, contractAction: null } })],
      ['an error in the reply', answering(200, { errors: [{ message: 'x' }], data: null })],
      ['no data', answering(200, {})],
      ['no block', answering(200, { data: { block: null, contractAction: null } })],
      ['a block with no time', answering(200, { data: { block: { height: 1 }, contractAction: null } })],
      ['no answer for the address', answering(200, { data: { block: BLOCK } })],
      [
        'a network failure',
        (async () => {
          throw new Error('offline');
        }) as typeof fetch
      ]
    ];
    /* RED WHEN: any failure of the read is taken for "no contract here", which sets a landed creation aside. */
    for (const [what, f] of cases)
      await expect(accountPresenceAt(INDEXER, 'ab'.repeat(32), undefined, f), what).rejects.toThrow();
  });

  it('ENDS A READ THAT IS NEVER ANSWERED AFTER TWENTY SECONDS, WHERE THE READER BRINGS NO BOUND OF ITS OWN', async () => {
    const stopper = new AbortController();
    const bound = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stopper.signal);
    const neverAnswers: typeof fetch = (_at, init) =>
      new Promise((_, refuse) => {
        init?.signal?.addEventListener('abort', () => {
          refuse(new Error('aborted'));
        });
      });
    const read = accountPresenceAt(INDEXER, 'ab'.repeat(32), undefined, neverAnswers);
    stopper.abort();
    /* RED WHEN: the read is sent with no signal, so a silent indexer holds its reader for ever. */
    await expect(read).rejects.toThrow('aborted');
    expect(bound).toHaveBeenCalledWith(20_000);
  });
});

describe('THE NEWEST BLOCK IS NAMED BY ITS HASH AND ITS OWN TIME', () => {
  const naming = async (block: unknown) =>
    newestBlockNamed(
      'https://indexer.example/api/v4/graphql',
      undefined,
      async () => new Response(JSON.stringify({ data: { block } }), { status: 200 })
    );

  it('answers both of one block, null when none is named, and throws for one without its hash or its time', async () => {
    /* RED WHEN: the time is lost, or taken from another block than the hash. */
    expect(await naming({ hash: 'ab', timestamp: 1_800_000_000_000 })).toEqual({ hash: 'ab', time: 1_800_000_000_000 });
    expect(await naming(null)).toBeNull();
    /* RED WHEN: a block with no time is read as one, so a payment is judged over by a time nobody read. */
    await expect(naming({ hash: 'ab' })).rejects.toThrow(/without its hash and time/u);
    await expect(naming({ timestamp: 5 })).rejects.toThrow(/without its hash and time/u);
  });
});
