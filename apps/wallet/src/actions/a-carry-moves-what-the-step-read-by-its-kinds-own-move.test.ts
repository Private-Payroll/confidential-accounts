import type * as ActIntentsModule from 'midnight-identity/profile/act-intents';
import type { ActEnded, CalledOver } from 'midnight-identity/profile/channel';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { bodyList } from 'vaults-core/testing/answer-body.js';
import type { RoundOnChain } from 'vaults-web-shared/governed-call-builder.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EN from '../locales/en.json' with { type: 'json' };
import {
  ACCOUNT,
  aCompanyOfOneSeat,
  anActingChannel,
  anActRequest,
  anApprovalReach,
  endedInto,
  HELD
} from './a-company-reach.test-support.js';
import type { ActionDefinition, StepContext } from './definition.js';
import { CARRIED_BY, type MovingKind, thresholdSet } from './holders-moved-here.js';
import {
  approveStep,
  approving,
  type CarryOut,
  carryStep,
  isChainOnly,
  type ProposalKind,
  proposalKinds,
  stopOfAClose
} from './proposal-kinds.js';
import { runAction } from './run.js';
import { viewOverHolders } from './step-views.test-support.js';

vi.mock('midnight-identity/profile/act-intents', async (importOriginal) => {
  const actual = await importOriginal<typeof ActIntentsModule>();
  return {
    ...actual,
    ACT_INTENTS: Object.freeze({
      'approve-proposal': {
        fields: { company: 'record' },
        relays: [],
        calls: [
          { method: 'GET', path: '/api/accounts/:company/directory' },
          { method: 'POST', path: '/api/accounts/:company/manifest/newest', reads: true },
          { method: 'POST', path: '/api/accounts/:record/proposals/:proposal/closed' }
        ]
      }
    })
  };
});

/**
 * A carry moves what the step read by its kind's own move; a call that moves who holds the
 * company and is not the kind's own carry is never sent straight from a carry.
 */

const START = 1_755_000_000_000;
const request = anActRequest(
  { name: 'approve-proposal', fields: { company: 'acc_1', proposal: 'prp_1', threshold: '2' } },
  START + 20 * 60_000
);

/** The company on the chain as this test moves it, and every call the page was handed. */
const aCompany = (round: RoundOnChain = { held: 'open', approvals: 2, needed: 2 }) => {
  const chain = {
    ...holdersAdopting([]),
    seats: ['aa', 'bb'],
    committee: [{ tag: 'schnorr', value: '11' }]
  };
  const posted: string[] = [];
  const ended: ActEnded[] = [];
  const answer = (path: string, body?: string): CalledOver => {
    if (path.endsWith('/directory')) return { of: 'answered', status: 200, body: { filings: [] } };
    if (path.endsWith('/manifest/newest'))
      return {
        of: 'answered',
        status: 200,
        body: { versions: bodyList(JSON.parse(body!), 'records').map(() => 0) }
      };
    return { of: 'answered', status: 200, body: {} };
  };
  const channel = anActingChannel({
    call: async (_at, method, path, body) => {
      posted.push(`${method} ${path}`);
      return answer(path, body);
    },
    answer: endedInto(ended)
  });
  const holders = async () => ({ ...chain, seats: [...chain.seats], account: ACCOUNT });
  /* The company as the carry step reads it: the proposal at its bar, and the step's own door straight to the chain. */
  const read = {
    at: async (ctx: StepContext) =>
      aCompanyOfOneSeat({
        holders,
        builder: aWorkerAnswering({ roundsOnChain: async () => ({ ch_1: round }) }),
        stepView: viewOverHolders(ctx, 'acc_1', { holders })
      }),
    renew: () => undefined
  };
  return { chain, posted, ended, channel, read };
};

const kindOf = (carries?: ProposalKind['carries']): ProposalKind => ({
  fields: [],
  changesTheCompany: true,
  shown: async () => [],
  check: () => null,
  opened: async () => ({ id: 'prp_1', chainId: 'ch_1' }),
  needed: () => 2,
  approve: async () => undefined,
  stateAt: () => null,
  why: (stop) => ({ key: `act.carry-it.why.${stop}` }),
  ...(carries === undefined ? {} : { carries })
});

/* The kind's carry as the shared code sends it: from this wallet, then its close written once the chain shows it. */
const carriedAs =
  (circuit: string, chainMoves: () => void): CarryOut =>
  async (ctx, r) => {
    const view = r.stepView;
    await view.current().holders();
    await ctx.sendStraight(
      async (door) => {
        door.handedOver();
      },
      [],
      [{ circuit, contract: ACCOUNT.toUpperCase() }]
    );
    chainMoves();
    await view.current().write([{ to: 'proposal', id: 'prp_1', act: 'closed', body: {} }]);
  };

const go = (c: ReturnType<typeof aCompany>, kind: ProposalKind, carryOut: CarryOut) => {
  const here = { ...approving(), round: { id: 'prp_1', chainId: 'ch_1' } };
  return runAction({
    definition: {
      headline: 'ask.act.headline',
      shown: async () => [],
      checks: [],
      check: async () => null,
      steps: () => [carryStep(kind, request.intent, c.read, here, { key: 'ask.act.headline' }, carryOut)]
    } as ActionDefinition,
    request,
    channel: c.channel,
    held: HELD,
    stop: new AbortController().signal,
    now: () => Date.now()
  });
};

beforeEach(() => {
  vi.useFakeTimers({ now: START });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a carry moves what the step read by its kind's own move", () => {
  const threshold = kindOf(() => ({ kind: 'threshold', move: thresholdSet(2) }));

  it("writes the close after a carry the wallet sent, the company moved by the kind's move and by nothing more", async () => {
    for (const to of [2, 3]) {
      const c = aCompany();
      await go(
        c,
        threshold,
        carriedAs('setThreshold', () => {
          c.chain.approvals = to;
        })
      );
      /* RED WHEN: the carry step declares no move for the carry it sends, so its own change is taken for another signer's, or a change beyond it passes. */
      expect(c.posted.includes('POST /api/accounts/acc_1/proposals/prp_1/closed'), String(to)).toBe(to === 2);
      expect(c.ended[0], String(to)).toMatchObject(to === 2 ? { ended: 'done' } : { ended: 'stopped' });
    }
  });

  it('sends no call that moves who holds the company straight from a carry whose kind does not carry it out by that call', async () => {
    for (const kind of [kindOf(), threshold]) {
      const c = aCompany();
      const straight: string[] = [];
      const carryOut: CarryOut = async (ctx) => {
        await ctx.sendStraight(
          async (door) => {
            door.handedOver();
            straight.push('sent');
          },
          [],
          [{ circuit: 'setPolicyBar', contract: ACCOUNT }]
        );
      };
      await go(c, kind, carryOut);
      /* RED WHEN: a carry sends straight to the chain a call no table entry of its kind declares a move for. */
      expect(straight).toEqual([]);
      expect(c.ended[0]).toMatchObject({ ended: 'stopped' });
    }
  });

  it('moves what the step read once for a carry sent straight to the chain, though its close is written on the same proposal after it', async () => {
    const c = aCompany();
    let applied = 0;
    const counted = kindOf(() => ({
      kind: 'threshold',
      move: (h) => {
        applied += 1;
        return thresholdSet(2)(h);
      }
    }));
    const once: CarryOut = async (ctx, r) => {
      const view = r.stepView;
      await view.current().holders();
      await ctx.sendStraight(
        async (door) => {
          door.handedOver();
        },
        [],
        [{ circuit: 'setThreshold', contract: ACCOUNT }]
      );
      c.chain.approvals = 2;
      await view.current().write([{ to: 'proposal', id: 'prp_1', act: 'closed', body: {} }]);
    };
    await go(c, counted, once);
    expect(c.ended[0]).toMatchObject({ ended: 'done' });
    /* RED WHEN: the close written on the proposal after a straight carry takes the carry's move again. */
    expect(applied).toBe(1);
  });

  it('says a carry that may be on the chain may have been sent, never that it was not carried', async () => {
    const c = aCompany();
    const onItsWay: CarryOut = async (ctx, _r, _intent, _round, handed) => {
      await ctx.sendStraight(
        async (door) => {
          door.handedOver();
          handed.over = true;
        },
        [],
        [{ circuit: 'setThreshold', contract: ACCOUNT }]
      );
      throw new MayStillLand('the chain your wallet reads has not shown it');
    };
    await go(
      c,
      kindOf(() => ({ kind: 'threshold', move: thresholdSet(2) })),
      onItsWay
    );
    /* RED WHEN: a carry the wallet handed over and the chain has not shown is said as not carried out. */
    expect(c.ended[0]).toMatchObject({ ended: 'stopped', refused: 'act.carry-it.why.may-be-sent' });
  });

  it('names, for each kind the table lists, the move of that kind and no other, and no move for any other kind', () => {
    const VAULT = 'ab'.repeat(32);
    const fields: Readonly<Record<MovingKind, Record<string, string>>> = {
      threshold: { threshold: '2' },
      'vault-threshold': { threshold: '2', vault: VAULT },
      removal: { leaf: 'cd'.repeat(32), threshold: '0' },
      'spending-policy': { vault: VAULT },
      'policy-bar': { bar: '2' },
      'adopt-vault': { vault: VAULT },
      'retire-vault': { vault: VAULT }
    };
    const round = {
      id: 'prp_1',
      chainId: 'ch_1',
      read: { asset: 'a', chainId: 'ch_1', opening: { terms: { bands: [{ approvals: '2' }] } } }
    };
    const isMoving = (n: string): n is MovingKind => n in fields;
    const kinds = proposalKinds(anApprovalReach());
    for (const [name, kind] of Object.entries(kinds)) {
      if (isChainOnly(kind)) continue;
      const listed = name in CARRIED_BY;
      /* RED WHEN: a kind the table lists carries out with no move named, or names another kind's, or a kind it does not list names one. */
      expect(kind.carries !== undefined, name).toBe(listed);
      if (listed) {
        if (!isMoving(name)) throw new Error(`${name} is listed by the table and has no fields here`);
        expect(kind.carries!({ name: 'approve-proposal', fields: fields[name] }, round).kind, name).toBe(name);
      }
    }
  });
});

describe('A PROPOSAL THE CHAIN CLOSED IS SAID AS IT CLOSED', () => {
  it('one that pays is said to be paid only when the chain closed it by paying, and unsaid when its close does not say', () => {
    const pays = { changesTheCompany: false };
    for (const [closedBy, stop] of [
      [['recordPaymentFromVault'], 'paid'],
      [['recordBatchFromVault'], 'paid'],
      [['closeDeadProposal'], 'expired'],
      [['cancel'], 'withdrawn'],
      [['cancel', 'recordPaymentFromVault'], 'closed'],
      [[], 'closed']
    ] as const)
      /* RED WHEN: a payment made is said to have ended unpaid, or one whose close does not say is said either way. */
      expect(stopOfAClose(pays, { held: 'closed', approvals: 1, closedBy }), closedBy.join()).toBe(stop);
    /* RED WHEN: a change whose close says nothing is told in no words, or in those of one carried out. */
    for (const [name, kind] of Object.entries(proposalKinds(anApprovalReach())))
      if (!isChainOnly(kind) && kind.changesTheCompany) {
        expect(Object.keys(EN), name).toContain(kind.why('unsaid').key);
        expect(kind.why('unsaid').key, name).not.toBe(kind.why('closed').key);
      }
    /* RED WHEN: a stop a payment can end on has no words of its own. */
    const kinds = proposalKinds(anApprovalReach());
    for (const name of ['payroll', 'one-off'] as const)
      for (const stop of ['paid', 'expired', 'closed', 'withdrawn'] as const) {
        const kind = kinds[name];
        if (kind === undefined || isChainOnly(kind)) throw new Error(`${name} is no kind a signer approves`);
        expect(Object.keys(EN), `${name} ${stop}`).toContain(kind.why(stop).key);
      }
  });

  it('past its time or withdrawn is never said to be carried out, approving it or carrying it', async () => {
    for (const [closedBy, stop] of [
      [['closeDeadProposal'], 'expired'],
      [['cancel'], 'withdrawn'],
      [['setThreshold'], 'closed'],
      [[], 'unsaid'],
      [['cancel', 'setThreshold'], 'unsaid'],
      [['notOneThisWalletKnows'], 'unsaid']
    ] as const) {
      const round: RoundOnChain = { held: 'closed', approvals: 1, needed: 2, closedBy };
      const carried = aCompany(round);
      await go(carried, kindOf(), async () => undefined);
      /* RED WHEN: a change the chain closed because its time passed is told as done, so nobody raises it again. */
      expect(carried.ended[0]).toMatchObject({ ended: 'stopped', refused: `act.carry-it.why.${stop}` });
      const approved = aCompany(round);
      const kind = { ...kindOf(), afterClosed: async () => (stop === 'closed' ? null : 'finished-here') };
      await runAction({
        definition: {
          headline: 'ask.act.headline',
          shown: async () => [],
          checks: [],
          check: async () => null,
          steps: () => [approveStep(kind, request.intent, approved.read, approving(), { key: 'ask.act.headline' })]
        },
        request,
        channel: approved.channel,
        held: HELD,
        stop: new AbortController().signal,
        now: () => START
      });
      /* RED WHEN: what is owed after a carrying out is done after a close that carried nothing. */
      expect(approved.ended[0]).toMatchObject({ ended: 'stopped', refused: `act.carry-it.why.${stop}` });
    }
  });
});
