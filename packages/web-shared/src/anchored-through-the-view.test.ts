// What an anchor reads held through, and how a step holds one view at a time: the directory's held read and the
// anchor's are one, and a replaced view is ended.
import { describe, expect, it } from 'vitest';

import { FOUNDING_KEY_EPOCH, stateRecordId } from '../../../src/core/founding-state.js';
import { ROSTER_ID } from '../../../src/core/roster-record.js';
import { aOneSeatDirectory } from '../../../src/testing/a-companys-records-read-here.js';
import { aServedProposal } from '../../../src/testing/sealed-records.js';
import { anchorServiceThrough, heldHere, throughTheView } from './anchored-through-the-view.js';
import { viewHeldOver } from './company-view.js';
import { anchorDoorsServing, aReadHere, aViewServing, NOTHING_LANDED } from './company-view.test-support.js';

const OWN = { store: 'company' as const, kind: 'policy', id: 'pol_1' };

describe("AN ANCHOR'S HELD READ THROUGH THE VIEW", () => {
  it("declares what it asks before the view's directory is read, then reads held from the same view", async () => {
    const order: unknown[] = [];
    const declared = await aReadHere();
    const directory = await aOneSeatDirectory('c1', 'person', 'aa'.repeat(32));
    const view = aViewServing({
      declare: (asked) => {
        order.push(['declared', asked]);
      },
      held: async (asked) => {
        order.push(['held', asked]);
        return declared;
      },
      directory: async () => {
        order.push(['directory']);
        return directory;
      }
    });
    const doors = anchorDoorsServing({
      view: { current: () => view, again: () => view },
      directory: async () => {
        order.push(["the caller's directory"]);
        return directory;
      }
    });
    expect(await heldHere(doors, { everyPending: true, records: [OWN] })).toBe(declared);
    /* RED WHEN: the directory is read before the anchor's asks are declared (held is read twice), or through the caller's door, not the view. */
    expect(order).toEqual([
      ['declared', { records: [OWN], everyPending: true }],
      ['directory'],
      ['held', { everyPending: true, records: [OWN] }]
    ]);
  });
});

describe("A STEP'S ONE VIEW", () => {
  it('ends the view it replaces, and reads from the fresh one from then on', () => {
    const opened: { ended: string | null }[] = [];
    const open = () => {
      const v = { ended: null as string | null };
      opened.push(v);
      return aViewServing({
        get ended() {
          return v.ended;
        },
        end: (why) => {
          v.ended = why;
        }
      });
    };
    const held = viewHeldOver(open);
    const first = held.current();
    const fresh = held.again('raced');
    /* RED WHEN: the view replaced is left open beside the fresh one, or the step goes on reading the old one. */
    expect(opened.map((v) => v.ended)).toEqual(['raced', null]);
    expect(held.current()).toBe(fresh);
    expect(held.current()).not.toBe(first);
  });
});

const PROPOSAL = aServedProposal('c1', 'prp_1');

describe("THE SERVICE'S READS AND THE ANCHOR'S SEND, THROUGH THE VIEW", () => {
  it('reads the proposals, the founding records and the anchors through the view, and sends through its write', async () => {
    const asked: unknown[] = [];
    let listed: unknown[] = [PROPOSAL];
    const ofNothing = aViewServing({});
    const view = aViewServing({
      list: async (kind) => {
        asked.push(['list', kind]);
        return listed;
      },
      records: async (r) => {
        asked.push(['records', r]);
        return [{ versions: [] }, { versions: [] }];
      },
      write: async (b) => {
        asked.push(['write', b]);
        return ['sent'];
      },
      doors: {
        ...ofNothing.doors,
        onChain: async () => {
          asked.push(['onChain']);
          return NOTHING_LANDED;
        }
      },
      stores: {}
    });
    const refuse = async (): Promise<never> => {
      throw new Error('read around the view');
    };
    const doors = throughTheView(
      anchorDoorsServing({
        accountId: 'c1',
        onChain: refuse,
        service: { callState: refuse, sendProven: refuse, sealedProposals: refuse, foundingRecords: refuse },
        view: { current: () => view, again: () => view }
      })
    );
    /* RED WHEN: the anchor reads the proposals, the founding records or the chain, or sends, around the view. */
    expect(await doors.service.sealedProposals('c1')).toEqual([PROPOSAL]);
    expect(await doors.service.foundingRecords('c1')).toEqual({ state: null, roster: null });
    expect(await doors.onChain()).toBe(NOTHING_LANDED);
    expect(await doors.service.sendProven('c1', 'tx')).toBe('sent');
    expect(asked).toEqual([
      ['list', 'proposals'],
      [
        'records',
        [
          { kind: 'state', id: stateRecordId(FOUNDING_KEY_EPOCH), every: true },
          { kind: 'roster', id: ROSTER_ID, every: true }
        ]
      ],
      ['onChain'],
      ['write', [{ to: 'proven', tx: 'tx' }]]
    ]);
    listed = [{ id: 'prp_1' }];
    /* RED WHEN: the proposals are cast, not read through their schema - a half-shaped one reaches the anchor. */
    await expect(doors.service.sealedProposals('c1')).rejects.toThrow(/did not answer with the company's proposals/u);
  });
});

const CALL_STATE = { account: 'acct', blockHash: 'b', accountState: 'c', parameters: 'd' };

describe("THE ANCHOR'S SERVICE A STEP BUILDS FROM ITS VIEW", () => {
  it("reads the call state through the step's current view, and reads or sends nothing else itself", async () => {
    const asked: unknown[] = [];
    const viewOf = (n: number) =>
      aViewServing({
        company: 'c1',
        callState: async () => {
          asked.push([n, 'callState']);
          return CALL_STATE;
        },
        list: async () => {
          asked.push([n, 'list']);
          return [];
        },
        records: async () => {
          asked.push([n, 'records']);
          return [];
        },
        write: async () => {
          asked.push([n, 'write']);
          return [];
        }
      });
    let now = viewOf(1);
    const service = anchorServiceThrough({ current: () => now });
    now = viewOf(2);
    /* RED WHEN: the call state the anchor is built on is read from a view the step has moved past. */
    expect(await service.callState('c1')).toEqual(CALL_STATE);
    /* RED WHEN: this door reads or sends what each attempt reads and sends through its own view, a second way the send could go. */
    await expect(service.sendProven('c1', 'tx')).rejects.toThrow(/each attempt's own view/u);
    await expect(service.sealedProposals('c1')).rejects.toThrow(/each attempt's own view/u);
    await expect(service.foundingRecords('c1')).rejects.toThrow(/each attempt's own view/u);
    expect(asked).toEqual([[2, 'callState']]);
  });
});
