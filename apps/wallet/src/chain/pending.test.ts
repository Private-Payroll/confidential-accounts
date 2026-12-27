// @vitest-environment jsdom
import { Buffer as PolyfillBuffer } from 'buffer/';
import { newSecret } from 'midnight-identity';
import { LANDS_BY_MARGIN_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { beforeEach, describe, expect, it } from 'vitest';

import type { PendingDraft, PendingOutcome, PendingSend, ResolutionDoors } from './pending.js';
import {
  dismissPendingSend,
  duplicateUnresolved,
  loadPendingSends,
  observedPendingGuard,
  outcomeOfAnswer,
  pendingGuardFor,
  resolvePendingSends,
  settlePendingSend,
  throwawayPendingGuard,
  unresolvedPendingSends,
  writePendingSend
} from './pending.js';
import { answerFromTransactions, isKnownStatus, ownPartOf } from './seen-on-the-chain.js';

/* The record of a payment on its way: kept before it is sent, settled by the chain alone, and holding a second one back. */

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const draft = (over: Partial<PendingDraft> = {}): PendingDraft => ({
  identifiers: ['aa11', 'bb22'],
  account: 0,
  kind: 'unshielded',
  recipientBech32: 'mn_addr_stagenet1recipient',
  stars: 25_000_000n,
  feeSpecks: 681_461_485_385_268n,
  ttlAt: Date.now() + 60 * 60 * 1000,
  ...over
});

beforeEach(() => {
  localStorage.clear();
});

describe("the record survives, and it is the account's own", () => {
  it('written, read back, exact — bigints and all', () => {
    const secret = newSecret();
    writePendingSend(secret, draft());
    const [record] = loadPendingSends(secret);
    if (!record) throw new Error('nothing was written');
    expect(record.key).toBe('aa11');
    expect(record.identifiers).toEqual(['aa11', 'bb22']);
    expect(record.stars).toBe('25000000');
    expect(record.outcome).toBeNull();
    expect(record.ttlAt).toBeGreaterThan(Date.now());
  });

  it("another account's pending payment is never shown here", () => {
    const mine = newSecret();
    const theirs = newSecret();
    writePendingSend(theirs, draft());
    expect(loadPendingSends(mine)).toEqual([]);
    /* And writing mine does not disturb theirs. */
    writePendingSend(mine, draft({ identifiers: ['cc33'] }));
    expect(loadPendingSends(theirs).length).toBe(1);
    expect(loadPendingSends(mine).length).toBe(1);
  });

  it('a damaged entry is skipped; the healthy ones still answer', () => {
    const secret = newSecret();
    writePendingSend(secret, draft());
    const raw: unknown[] = JSON.parse(localStorage.getItem('midnight-identity:pending-sends') ?? '[]');
    localStorage.setItem('midnight-identity:pending-sends', JSON.stringify([...raw, { half: 'a record' }, 42]));
    expect(loadPendingSends(secret).length).toBe(1);
  });

  it('settle keeps the record until a person dismisses it — an answer must find somebody', () => {
    const secret = newSecret();
    writePendingSend(secret, draft());
    settlePendingSend(secret, 'aa11', { name: 'sent', at: Date.now() });
    expect(loadPendingSends(secret)[0]?.outcome?.name).toBe('sent');
    expect(unresolvedPendingSends(secret)).toEqual([]);
    dismissPendingSend(secret, 'aa11');
    expect(loadPendingSends(secret)).toEqual([]);
  });
});

describe('the double-send question', () => {
  it('same recipient, same exact amount, unresolved: yes; anything else: no', () => {
    const secret = newSecret();
    writePendingSend(secret, draft());
    expect(duplicateUnresolved(secret, 'mn_addr_stagenet1recipient', 25_000_000n)).toBe(true);
    expect(duplicateUnresolved(secret, 'mn_addr_stagenet1recipient', 25_000_001n)).toBe(false);
    expect(duplicateUnresolved(secret, 'mn_addr_stagenet1other', 25_000_000n)).toBe(false);
    /* Resolution unlocks the payment again. */
    settlePendingSend(secret, 'aa11', { name: 'sent', at: Date.now() });
    expect(duplicateUnresolved(secret, 'mn_addr_stagenet1recipient', 25_000_000n)).toBe(false);
  });

  it("the rehearsal's throwaway guard behaves the same and touches no storage", () => {
    const guard = throwawayPendingGuard();
    guard.write({ ...draft(), stars: 1n });
    expect(guard.duplicateUnresolved('mn_addr_stagenet1recipient', 1n)).toBe(true);
    guard.settle('aa11', { name: 'sent', at: Date.now() });
    expect(guard.duplicateUnresolved('mn_addr_stagenet1recipient', 1n)).toBe(false);
    expect(localStorage.getItem('midnight-identity:pending-sends')).toBeNull();
  });
});

describe('what one chain answer means — shared by the engine and the home screen', () => {
  const record = { ttlAt: 1_000_000 };
  it("found SUCCESS is sent; found anything else is failed, in the chain's word", () => {
    expect(outcomeOfAnswer(record, { found: true, status: 'SUCCESS' }, 0)?.name).toBe('sent');
    const failed = outcomeOfAnswer(record, { found: true, status: 'FAILURE' }, 0);
    expect(failed?.name).toBe('failed');
    expect(failed?.name === 'failed' && failed.reason).toMatch(/FAILURE/u);
    expect(outcomeOfAnswer(record, { found: true, status: 'PARTIAL_SUCCESS' }, 0)?.name).toBe('failed');
  });

  it('not found BEFORE the TTL decides nothing — the middle keeps being watched', () => {
    expect(outcomeOfAnswer(record, { found: false }, 999_999)).toBeNull();
    expect(outcomeOfAnswer(record, { found: false }, 1_000_000 + LANDS_BY_MARGIN_MS)).toBeNull();
  });

  it('not found PAST the TTL (plus margin) settles as failed — the middle must end', () => {
    const outcome = outcomeOfAnswer(record, { found: false }, 1_000_001 + LANDS_BY_MARGIN_MS);
    expect(outcome?.name).toBe('failed');
    expect(outcome?.name === 'failed' && outcome.reason).toMatch(/can no longer be included/u);
  });

  it('that failure NEVER claims nothing moved, and never says sending again is safe', () => {
    /* RED WHEN: the words say what the chain did, when all that is known is that it has not shown the payment. */
    const outcome = outcomeOfAnswer(record, { found: false }, 1_000_001 + LANDS_BY_MARGIN_MS);
    const reason = outcome?.name === 'failed' ? outcome.reason : '';
    expect(reason).not.toMatch(/[Nn]othing moved/u);
    expect(reason).not.toMatch(/safe to send/u);
    expect(reason).toMatch(/NOT known/u);
    expect(reason).toMatch(/silence/u);
  });

  it('NO answer at all is not "not found" — silence never becomes failed', () => {
    /* null answer = every ask threw. Even a TTL long past decides nothing,
     * because "the indexer was unreachable" says nothing about the chain. */
    expect(outcomeOfAnswer(record, null, 1_000_001 + LANDS_BY_MARGIN_MS)).toBeNull();
  });
});

describe('resolution runs by itself and believes only answers', () => {
  it('settles what the chain confirms, leaves the silent one alone', async () => {
    const secret = newSecret();
    writePendingSend(secret, draft({ identifiers: ['found1'] }));
    writePendingSend(
      secret,
      draft({
        identifiers: ['quiet1'],
        recipientBech32: 'mn_addr_stagenet1other'
      })
    );
    const doors: ResolutionDoors = {
      status: async (id) => (id === 'found1' ? { found: true, status: 'SUCCESS' } : { found: false }),
      newestBlockTime: async () => Date.now(),
      now: Date.now
    };
    const settled = await resolvePendingSends(secret, doors);
    expect(settled.map((r) => r.key)).toEqual(['found1']);
    expect(unresolvedPendingSends(secret).map((r) => r.key)).toEqual(['quiet1']);
  });

  it('an indexer that cannot be reached resolves NOTHING — even past the TTL', async () => {
    const secret = newSecret();
    writePendingSend(secret, draft({ ttlAt: Date.now() - 24 * 60 * 60 * 1000 }));
    const settled = await resolvePendingSends(secret, {
      status: async () => {
        throw new Error('the indexer is down');
      },
      newestBlockTime: async () => Date.now(),
      now: Date.now
    });
    expect(settled).toEqual([]);
    expect(unresolvedPendingSends(secret).length).toBe(1);
  });

  it('a second identifier answers when the first is silent', async () => {
    const secret = newSecret();
    writePendingSend(secret, draft({ identifiers: ['dead1', 'live2'] }));
    const settled = await resolvePendingSends(secret, {
      status: async (id) => {
        if (id === 'dead1') throw new Error('no answer');
        return { found: true, status: 'SUCCESS' };
      },
      newestBlockTime: async () => Date.now(),
      now: Date.now
    });
    expect(settled[0]?.outcome?.name).toBe('sent');
  });

  it('the guard the engine holds writes through to the same store', () => {
    const secret = newSecret();
    const guard = pendingGuardFor(secret, 3);
    guard.write({
      identifiers: ['gg77'],
      kind: 'unshielded',
      recipientBech32: 'mn_addr_stagenet1recipient',
      stars: 5n,
      feeSpecks: 1n,
      ttlAt: Date.now() + 1000
    });
    expect(loadPendingSends(secret)[0]?.account).toBe(3);
    guard.settle('gg77', { name: 'failed', at: Date.now(), reason: 'test' });
    expect(loadPendingSends(secret)[0]?.outcome?.name).toBe('failed');
  });
});

/* The doors a real send is driven through, judged by what the record holds and never by what a stand-in chain accepts. */
describe('the watched guard reads the record back off disk', () => {
  const observerSpy = () => {
    const wrote: PendingSend[] = [];
    const settled: { key: string; outcome: PendingOutcome }[] = [];
    return {
      wrote,
      settled,
      observer: {
        wrote: (r: PendingSend) => {
          wrote.push(r);
        },
        settled: (key: string, outcome: PendingOutcome) => {
          settled.push({ key, outcome });
        }
      }
    };
  };

  it('THE PIN: what the run reports is what STORAGE holds, not the draft', () => {
    const secret = newSecret();
    const spy = observerSpy();
    const guard = observedPendingGuard(secret, 0, spy.observer);

    guard.write(draft());

    /* Counted on the store, not taken from the call. */
    const onDisk = loadPendingSends(secret);
    expect(onDisk).toHaveLength(1);
    expect(spy.wrote).toHaveLength(1);
    expect(spy.wrote[0]).toEqual(onDisk[0]);
    /* And it is UNRESOLVED at the moment it is written — the whole point is
     * that a tab dying here leaves an open question, not an answer. */
    expect(spy.wrote[0]?.outcome).toBeNull();
  });

  it("THE PIN, sharpened: the STORE's key is reported, not the draft's", () => {
    /* A draft with no identifiers is where the stored record and the draft part: only the stored one answers a later question. */
    const secret = newSecret();
    const spy = observerSpy();
    observedPendingGuard(secret, 0, spy.observer).write(draft({ identifiers: [] }));

    const onDisk = loadPendingSends(secret)[0];
    expect(onDisk?.key).toBe('no-identifier:mn_addr_stagenet1recipient:25000000');
    expect(spy.wrote[0]?.key).toBe(onDisk?.key);
    expect(spy.wrote[0]?.key).not.toBe('');
    expect(spy.wrote[0]).toEqual(onDisk);
  });

  it('THE PIN: the key is an identifier the chain can be asked about', () => {
    const secret = newSecret();
    const spy = observerSpy();
    observedPendingGuard(secret, 0, spy.observer).write(draft());
    /* RED WHEN: the record's key is not one of its own identifiers, so the chain cannot be asked about it. */
    expect(spy.wrote[0]?.key).toBe('aa11');
    expect(spy.wrote[0]?.identifiers).toEqual(['aa11', 'bb22']);
  });

  it('THE PIN: a write that does not land THROWS, so the engine refuses the send', () => {
    const secret = newSecret();
    const spy = observerSpy();
    const guard = observedPendingGuard(secret, 0, spy.observer);

    /* RED WHEN: storage that takes the write and forgets it is reported as kept. */
    const realSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function noop() {
      /* swallowed */
    };
    try {
      expect(() => guard.write(draft())).toThrow(/not in storage/u);
    } finally {
      Storage.prototype.setItem = realSetItem;
    }
    expect(spy.wrote).toHaveLength(0);
    expect(loadPendingSends(secret)).toHaveLength(0);
  });

  it('settling goes through the real guard and is observed with its outcome', () => {
    const secret = newSecret();
    const spy = observerSpy();
    const guard = observedPendingGuard(secret, 0, spy.observer);
    guard.write(draft());
    guard.settle('aa11', { name: 'sent', at: 1_000 });

    expect(spy.settled).toEqual([{ key: 'aa11', outcome: { name: 'sent', at: 1_000 } }]);
    expect(loadPendingSends(secret)[0]?.outcome).toEqual({ name: 'sent', at: 1_000 });
    /* And a settled record is no longer unresolved, which is what stops the
     * duplicate guard refusing the NEXT payment for ever. */
    expect(unresolvedPendingSends(secret)).toHaveLength(0);
  });

  it('the duplicate guard still refuses the same payment while it is unresolved', () => {
    const secret = newSecret();
    const spy = observerSpy();
    const guard = observedPendingGuard(secret, 0, spy.observer);
    guard.write(draft());
    expect(guard.duplicateUnresolved('mn_addr_stagenet1recipient', 25_000_000n)).toBe(true);
    guard.settle('aa11', { name: 'sent', at: 1_000 });
    expect(guard.duplicateUnresolved('mn_addr_stagenet1recipient', 25_000_000n)).toBe(false);
  });

  it("the record is the ACCOUNT's own — another account cannot read it back", () => {
    const secret = newSecret();
    const other = newSecret();
    observedPendingGuard(secret, 0, observerSpy().observer).write(draft());
    expect(loadPendingSends(secret)).toHaveLength(1);
    expect(loadPendingSends(other)).toHaveLength(0);
  });
});

/* An answer this wallet cannot read is never a definite failure, and a partial success names its parts. */
describe('an answer this wallet cannot read resolves nothing', () => {
  const ttl = { ttlAt: 1_000_000 };

  it('THE PIN: an unrecognised status is the null case — keep watching', () => {
    expect(outcomeOfAnswer(ttl, { found: true, status: '%future added value' }, 0)).toBeNull();
    expect(outcomeOfAnswer(ttl, { found: true, status: 'SOMETHING_NEW' }, 0)).toBeNull();
    expect(outcomeOfAnswer(ttl, { found: true, status: '' }, 0)).toBeNull();
  });

  it('THE PIN: an unrecognised status stays unresolved even PAST the deadline', () => {
    /* RED WHEN: a status this wallet cannot read becomes a failure once enough time has passed. */
    expect(
      outcomeOfAnswer(ttl, { found: true, status: '%future added value' }, 2_000_000 + LANDS_BY_MARGIN_MS)
    ).toBeNull();
  });

  it('the three statuses this wallet HAS heard of still resolve', () => {
    expect(outcomeOfAnswer(ttl, { found: true, status: 'SUCCESS' }, 0)?.name).toBe('sent');
    expect(outcomeOfAnswer(ttl, { found: true, status: 'FAILURE' }, 0)?.name).toBe('failed');
    expect(outcomeOfAnswer(ttl, { found: true, status: 'PARTIAL_SUCCESS' }, 0)?.name).toBe('failed');
    expect(isKnownStatus('SUCCESS')).toBe(true);
    expect(isKnownStatus('%future added value')).toBe(false);
  });
});

describe('which part failed is READ, not guessed', () => {
  const ttl = { ttlAt: 1_000_000 };
  const reasonOf = (answer: Parameters<typeof outcomeOfAnswer>[1]): string => {
    const outcome = outcomeOfAnswer(ttl, answer, 0);
    return outcome?.name === 'failed' ? outcome.reason : '';
  };

  it('THE PIN: the segments the query already selects appear in the answer', () => {
    const reason = reasonOf({
      found: true,
      status: 'PARTIAL_SUCCESS',
      segments: [
        { id: 0, success: true },
        { id: 1, success: false }
      ]
    });
    expect(reason).toContain('part 1 failed');
    expect(reason).toContain('part 0 succeeded');
  });

  it('THE PIN: no segments means it SAYS it does not know, and does not guess', () => {
    const reason = reasonOf({ found: true, status: 'PARTIAL_SUCCESS' });
    expect(reason).toContain('did not say which part');
    expect(reason).toContain('does not guess');
    /* And it must not invent a part number out of nothing. */
    expect(reason).not.toMatch(/part \d/u);
  });

  it('an EMPTY segment list is also "did not say" — not "nothing failed"', () => {
    const reason = reasonOf({ found: true, status: 'FAILURE', segments: [] });
    expect(reason).toContain('did not say which part');
  });

  it('the same rule lives here too: this failure does not claim the money is safe', () => {
    const reason = reasonOf({
      found: true,
      status: 'FAILURE',
      segments: [{ id: 0, success: false }]
    });
    expect(reason).not.toMatch(/[Nn]othing moved/u);
    expect(reason).not.toMatch(/safe to send/u);
    expect(reason).toContain('block explorer');
  });

  it('the answer carries segments as the chain gives them, ids and all', () => {
    const reason = reasonOf({
      found: true,
      status: 'PARTIAL_SUCCESS',
      segments: [
        { id: 3, success: false },
        { id: 7, success: false }
      ]
    });
    expect(reason).toContain('part 3, 7 failed');
  });
});

describe('the segments are read OFF THE WIRE, not just handled once inside', () => {
  const regular = (status: string, segments: readonly { readonly id: number; readonly success: boolean }[] | null) => [
    {
      __typename: 'RegularTransaction',
      transactionResult: { status, segments }
    }
  ];

  it('THE PIN: a segment list on the wire reaches the answer', () => {
    /* RED WHEN: the segments the indexer answered are dropped on the way in. */
    const answer = answerFromTransactions(
      regular('PARTIAL_SUCCESS', [
        { id: 0, success: true },
        { id: 1, success: false }
      ])
    );
    expect(answer.found).toBe(true);
    expect(answer.found === true && answer.segments).toEqual([
      { id: 0, success: true },
      { id: 1, success: false }
    ]);
  });

  it('null segments from the server stay ABSENT, not an empty list', () => {
    const answer = answerFromTransactions(regular('FAILURE', null));
    expect(answer.found === true && answer.segments).toBeUndefined();
  });

  it('the status comes through verbatim, including one this wallet cannot read', () => {
    const answer = answerFromTransactions(regular('%future added value', null));
    expect(answer.found === true && answer.status).toBe('%future added value');
    /* An answer off the wire that the wallet cannot read resolves the record to nothing. */
    expect(outcomeOfAnswer({ ttlAt: 1_000_000 }, answer, 0)).toBeNull();
  });

  it('no RegularTransaction in the reply is "not found"', () => {
    expect(answerFromTransactions([]).found).toBe(false);
    expect(answerFromTransactions([{ __typename: 'SomethingElse' }]).found).toBe(false);
  });
});

describe("this wallet's own part of a transaction a fee payer added to", () => {
  const partly = (segments: readonly { id: number; success: boolean }[]) =>
    ({ found: true, status: 'PARTIAL_SUCCESS', segments }) as const;

  it("is read by its own number, never by the whole transaction's status", () => {
    const beside = partly([
      { id: 0, success: true },
      { id: 7, success: true },
      { id: 9, success: false }
    ]);
    /* RED WHEN: a deposit that landed beside a payer's failing part reads as failed. */
    expect(ownPartOf(beside, [7])).toBe('landed');
    expect(ownPartOf(beside, [9])).toBe('failed');
    /* RED WHEN: a payment whose parts are all this wallet's reads as sent though one of them failed. */
    expect(ownPartOf(beside)).toBe('failed');
  });

  it('is unread where the chain does not say how that part ended, and not yet where it shows nothing', () => {
    /* RED WHEN: a part the chain gave no result for, or two that ended differently, is taken as landed or failed. */
    expect(ownPartOf(partly([{ id: 9, success: false }]), [7])).toBe('unread');
    expect(ownPartOf({ found: true, status: 'PARTIAL_SUCCESS' }, [7])).toBe('unread');
    expect(
      ownPartOf(
        partly([
          { id: 7, success: true },
          { id: 9, success: false }
        ]),
        [7, 9]
      )
    ).toBe('unread');
    expect(ownPartOf({ found: false }, [7])).toBe('not-yet');
    expect(ownPartOf(null, [7])).toBe('unread');
  });
});

describe('a payment is over by the time of a block, never by this device', () => {
  it('is kept while no block past its deadline was read, however late the clock here says it is', async () => {
    const secret = newSecret();
    writePendingSend(secret, draft({ ttlAt: 1_000_000 }));
    const asked: string[] = [];
    const doors = (blockTime: () => Promise<number | null>): ResolutionDoors => ({
      newestBlockTime: async () => {
        asked.push('block');
        return blockTime();
      },
      status: async () => {
        asked.push('payment');
        return { found: false };
      },
      now: () => 9_000_000_000_000
    });
    /* RED WHEN: a device clock an hour fast ends a payment the chain can still take. */
    expect(
      await resolvePendingSends(
        secret,
        doors(async () => 1_000_000)
      )
    ).toEqual([]);
    expect(
      await resolvePendingSends(
        secret,
        doors(async () => null)
      )
    ).toEqual([]);
    const unread = async (): Promise<never> => {
      throw new Error('the indexer is down');
    };
    expect(await resolvePendingSends(secret, doors(unread))).toEqual([]);
    const over = await resolvePendingSends(
      secret,
      doors(async () => 1_000_001 + LANDS_BY_MARGIN_MS)
    );
    expect(over[0]?.outcome?.name).toBe('failed');
    /* RED WHEN: the payment is looked for before the block that ends it is read, so one that landed between is missed. */
    expect(asked.slice(0, 2)).toEqual(['block', 'payment']);
  });
});
