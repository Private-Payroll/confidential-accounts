/**
 * The indexer is asked before the paying wallet reads its DUST, over its own socket. A silent indexer is named instead
 * of waited for.
 */
import { anIndexerOverItsSocket } from 'vaults-core/testing/an-indexer-over-its-socket.test-support.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ANSWERS_WITHIN, refuseAnIndexerThatDoesNotAnswer } from './indexer-answers.js';

const INDEXER = { http: 'http://indexer.invalid/graphql', ws: 'ws://indexer.invalid/graphql/ws' };
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('whether the indexer answers', () => {
  it('goes on, saying so, once the newest block and a search of the newest blocks are answered', async () => {
    const notes: string[] = [];
    const asked = anIndexerOverItsSocket({ height: 4_028_000 });
    await refuseAnIndexerThatDoesNotAnswer(INDEXER, (l) => notes.push(l));
    /* RED WHEN: the whole chain is searched, which grows until an indexer that answers is refused for being slow. */
    expect(asked).toMatchObject([{ fromBlock: 4_027_400, toBlock: 4_028_000 }]);
    /* RED WHEN: the person is not told that it answers. */
    expect(notes.join()).toMatch(/the indexer answers: newest block 4028000/);
  });

  it('refuses, naming DUST, when the socket opens and the search is never answered', async () => {
    anIndexerOverItsSocket({ height: 77 }, 'stays silent');
    /* RED WHEN: a silent search is waited on without end, or is told as something else. */
    await expect(
      refuseAnIndexerThatDoesNotAnswer(INDEXER, () => undefined, { newestBlockMs: 2000, dustMs: 300 })
    ).rejects.toThrow(/did not answer where DUST was spent/);
  });

  it('refuses, naming the newest block, when there is none, and searches nothing', async () => {
    const asked = anIndexerOverItsSocket(null);
    /* RED WHEN: an indexer that holds no block is asked for DUST. */
    await expect(refuseAnIndexerThatDoesNotAnswer(INDEXER, () => undefined)).rejects.toThrow(
      /did not answer which block is the newest/
    );
    expect(asked).toEqual([]);
  });

  it('gives up inside a minute', () => {
    /* RED WHEN: the two waits together pass a minute. */
    expect(ANSWERS_WITHIN.newestBlockMs + ANSWERS_WITHIN.dustMs).toBeLessThan(60_000);
  });
});
