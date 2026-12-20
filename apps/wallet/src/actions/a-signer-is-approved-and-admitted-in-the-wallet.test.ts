import { readFileSync } from 'node:fs';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoundOnChain } from '../../../../packages/web-shared/src/account-calls-read.js';
import { InvitationOutrun } from '../../../../packages/web-shared/src/company-change-carried-here.js';
import type * as RosterFiled from '../../../../packages/web-shared/src/roster-filed-here.js';
import type * as RosterHere from '../../../../packages/web-shared/src/roster-here.js';
import type * as SeatInvited from '../../../../packages/web-shared/src/seat-invited-on-device.js';
import type * as ProposalFiling from '../../../../src/core/proposal-filing.js';
import { SeatKeyNotFromTheInvitee } from '../../../../src/core/seat-invite-proof.js';
import type { Signer } from '../../../../src/core/types.js';
import { MidnightCommitments } from '../../../../src/midnight/commitments.js';
import { aOneSeatDirectory } from '../../../../src/testing/a-companys-records-read-here.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { aServedProposal } from '../../../../src/testing/sealed-records.js';
import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  HELD,
  intent,
  judgesServing,
  refusedAs,
  rosterReadsServing,
  WORDS
} from './a-company-reach.test-support.js';
import type { AdmitSignerReach } from './admit-signer.js';
import type { ApproveProposalReach } from './approve-proposal.js';
import { type StepContext } from './definition.js';
import { handedInFor, marksInMemory, pinnedIn } from './seats-the-words-make.test-support.js';
import { stepOverItsCall, viewOverItsApi } from './step-views.test-support.js';
import type * as Upkeep from './upkeep.js';

/* A signer invited by address is approved, then admitted, from another seat's wallet: the shared code is stood in for,
 * and what it is asked with is pinned: what the window showed, the wallet's own keys, no raise, and every stop's words. */

type ApprovalAsked = Parameters<typeof SeatInvited.approveSeatInvitationOnDevice>;
type AdmissionAsked = Parameters<typeof RosterFiled.admitSignerHere>;
const t = vi.hoisted(() => ({
  calls: [] as string[],
  approve: null as null | ((...a: ApprovalAsked) => Promise<unknown>),
  admit: null as null | ((...a: AdmissionAsked) => Promise<void>),
  rosterSigners: [] as unknown[],
  waitingSigners: [] as unknown[],
  called: [] as string[],
  approved: 0,
  filed: null as unknown,
  body: undefined as unknown,
  onChain: null as null | RoundOnChain
}));
/* The proposal's identity on the chain, and where the chain shows it at each read: one approval of the two it needs, then two. */
const { CHAIN_ID } = vi.hoisted(() => ({ CHAIN_ID: 'dd'.repeat(32) }));
vi.mock('../../../../packages/web-shared/src/seat-invited-on-device.js', async (real) => ({
  ...(await real<typeof SeatInvited>()),
  approveSeatInvitationOnDevice: async (...a: ApprovalAsked) => {
    t.calls.push('approve');
    const done = await t.approve!(...a);
    t.approved += 1;
    return done;
  }
}));
vi.mock('../../../../packages/web-shared/src/roster-filed-here.js', async (real) => ({
  ...(await real<typeof RosterFiled>()),
  admitSignerHere: (...a: AdmissionAsked) => {
    t.calls.push('admit');
    return t.admit!(...a);
  }
}));
vi.mock('../../../../packages/web-shared/src/roster-here.js', async (real) => ({
  ...(await real<typeof RosterHere>()),
  rosterHere: async () => {
    t.calls.push('roster');
    return { account: { signers: t.rosterSigners }, opened: { signers: [...t.rosterSigners, ...t.waitingSigners] } };
  }
}));
/* The checked reading of a listed add-signer record: by default it names this proposal's identity. */
vi.mock('../../../../src/core/proposal-filing.js', async (real) => ({
  ...(await real<typeof ProposalFiling>()),
  addSignerByAddressIn: () => (t.body === undefined ? { chainId: CHAIN_ID } : t.body)
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof Upkeep>();
  return {
    ...actual,
    upkeepSteps: (company: { reach: (c: unknown) => Promise<unknown>; renew: () => void }) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: unknown) => {
          t.calls.push('upkeep-first');
          await company.reach(c);
          company.renew();
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: unknown) => {
          t.calls.push('upkeep-last');
          await company.reach(c);
        }
      }
    })
  };
});

const { approveProposalAction } = await import('./approve-proposal.js');
/* No removal is carried out in these tests: the hook that changes the vault secrets after one is never reached. */
const AFTER_A_REMOVAL = {
  afterCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  },
  beforeCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  }
};
const { addSignerKind } = await import('./add-signer-kind.js');
const { admitSignerAction, ADMIT_STATE } = await import('./admit-signer.js');
const { InvitationNotBound } = await import('../../../../packages/web-shared/src/company-change-on-device.js');
const { ApprovalNotOwed, NothingToApprove } =
  await import('../../../../packages/web-shared/src/proposal-approved-on-device.js');
const { runAction } = await import('./run.js');
const { FiledNotEntered } = await import('../../../../packages/web-shared/src/record-entered-here.js');
const { WaitingIdTaken } = await import('../../../../packages/web-shared/src/seat-request-here.js');
const { SeatNotReadOnTheChain } = await import('../../../../packages/web-shared/src/seat-not-read-on-the-chain.js');
const { governanceDoorsFor } = await import('./company-reach.js');

const LABEL = drawCompanyLabel();
const ALL = MidnightCommitments.allVaults().toLowerCase();
const SOURCES = {
  'approve-proposal': readFileSync(new URL('./approve-proposal.ts', import.meta.url), 'utf8'),
  'admit-signer': readFileSync(new URL('./admit-signer.ts', import.meta.url), 'utf8')
};
const BASE = { record: 'acc_1', company: LABEL, account: ACCOUNT };
const APPROVE = {
  ...BASE,
  proposal: 'prp_abcdefghijkl',
  kind: 'add-signer',
  personName: 'Eve',
  role: 'approver',
  address: 'aa'.repeat(32),
  scope: ALL,
  coinKey: 'cc'.repeat(32)
};
const ADMIT = { ...BASE, signer: 'sig_eve', personName: 'Eve' };

/* Another add-signer proposal's identity, already at its bar. */
const OTHER = 'de'.repeat(32);
const KEYS = aCompanyKeyHere();
/* A signer of the roster, seated at `leaf`. */
const signerOf = (id: string, leaf: string): Signer => ({
  id,
  leafCommitment: leaf,
  userId: null,
  name: id,
  status: 'active',
  signingPublicKey: '0a'.repeat(32),
  wrappingPublicKey: '0b'.repeat(32)
});
const reachOf = (signers: Signer[] = [], notBelieved: readonly string[] = []) =>
  viewOverItsApi({
    ...aCompanyReachServing({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: {
        signerId: 's1',
        signingSecret: '01'.repeat(32),
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: ALL
      },
      leaf: 'aa'.repeat(32),
      companyKey: '11'.repeat(32),
      companyKeys: KEYS,
      holders: async () => ({ ...holdersAdopting([]), seats: ['aa'.repeat(32)], account: ACCOUNT }),
      judges: judgesServing({
        /* The directory as this wallet believes it: the seat the chain holds, with every right. */
        directoryHereFor: () => async () => {
          const one = await aOneSeatDirectory('acc_1', 's1', '0a'.repeat(32), 'aa'.repeat(32));
          return { ...one, dir: { ...one.dir, seats: one.dir.seats.map((s) => ({ ...s, rights: { every: true } })) } };
        },
        leavesFor: () => async () => [],
        rosterReadsFor: () => rosterReadsServing({})
      }),
      roster: async () => ({ ...acmeAccountOf('acc_1', signers, ACCOUNT, LABEL), notBelieved, refused: [] }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) =>
          Object.fromEntries(
            chainIds.map((id) => [
              id,
              id === OTHER
                ? { held: 'open', approvals: 2, needed: 2, raisedAt: 1 }
                : (t.onChain ?? { held: 'open', approvals: 1 + t.approved, needed: 2, raisedAt: 1 })
            ])
          ),
        companyWide: async () => 'cc'.repeat(32),
        runsOutrun: async () => ({})
      }),
      chain: aChainServing({
        callState: async () => ({ blockHash: 'b'.repeat(64), accountState: 'AS', parameters: 'PP' })
      })
    }),
    api: async (path: string, init?: RequestInit) => {
      t.called.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/api/accounts/acc_1/proposals')
        return [t.filed ?? aServedProposal('acc_1', APPROVE.proposal, { chainId: CHAIN_ID })];
      return /\/proposals\/[^/]+\/(approve|standing)$/u.test(path)
        ? { id: APPROVE.proposal, chainId: CHAIN_ID, status: 'open' }
        : [];
    }
  });
const neverInThisTest = (what: string) => (): never => {
  throw new Error(`an approval and an admission never ${what}`);
};
const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const ctx: StepContext = stepOverItsCall({
    intent: i,
    asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
    person: 'usr_a',
    held: HELD,
    at: { step: 3, steps: 4 },
    signal: new AbortController().signal,
    relay: async () => {
      throw new Error('an approval and an admission are sent through their calls, never a bare relay');
    },
    call: async (method: string, path: string) => {
      t.called.push(`${method} ${path}`);
      return { status: 404, body: {} };
    },
    tell: (x: Readonly<Record<string, string | number>>) => {
      told.push(x);
    },
    show: neverInThisTest('show the window anything'),
    confirm: neverInThisTest('wait on a Confirm'),
    releaseReadKeys: neverInThisTest('hand a page read keys'),
    sentByTheWallet: neverInThisTest('send straight to the chain'),
    seenOnTheChain: neverInThisTest('wait to be seen on the chain'),
    keyring: {
      open: () => ({
        read: () => ({ accounts: {} }),
        metadata: neverInThisTest('read the metadata of the keys'),
        seal: neverInThisTest('seal the keys'),
        letGo: neverInThisTest('let the keys go')
      }),
      keep: async () => undefined
    }
  });
  return { ctx, told };
};
const reach = (
  signers: Signer[] = [],
  notBelieved: readonly string[] = []
): ApproveProposalReach & AdmitSignerReach => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: async () => undefined,
  now: () => 0,
  secrets: neverInThisTest("keep a vault's secret"),
  commitments: async () => MidnightCommitments,
  reachFor: async () => reachOf(signers, notBelieved),
  ...AFTER_A_REMOVAL
});
const run = async (a: ReturnType<typeof approveProposalAction>, i: ActIntent, ctx: StepContext): Promise<void> => {
  for (const step of a.steps(i)) await step.run(ctx);
};
const refusedWith = async (p: Promise<unknown>): Promise<string> => (await refusedAs(p)).words.key;
const refusalOf = async (p: Promise<unknown>): Promise<{ key: string; code: string | undefined }> => {
  const e = await refusedAs(p);
  return { key: e.words.key, code: e.code };
};
/* Runs the act whole, as the wallet runs it for the page, and gives back the lines it writes to the page's report and its end. */
const REQUESTER = { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' };
const ranWhole = async (def: ReturnType<typeof approveProposalAction>, i: ActIntent) => {
  const lines: string[] = [];
  const ended: unknown[] = [];
  await runAction({
    definition: def,
    request: {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: REQUESTER,
      purpose: 'A test.',
      nonce: 'n1',
      expiresAt: Date.now() + 20 * 60_000,
      hearsProgress: true,
      intent: i,
      person: 'usr_a',
      keyring: handedInFor(
        HELD.identity,
        REQUESTER,
        'usr_a',
        pinnedIn({ accounts: {} }, i.fields['company']!, i.fields['account']!)
      )
    },
    channel: {
      step: () => true,
      relay: async () => 'relayed',
      answer: (a: unknown) => {
        ended.push(a);
        return true;
      },
      keep: neverInThisTest('keep the saved keys through the page'),
      call: neverInThisTest('call through the page'),
      refuse: neverInThisTest('refuse the page'),
      progress: neverInThisTest('tell the page its progress'),
      over: neverInThisTest('ask whether the page is gone'),
      stop: neverInThisTest('stop the page')
    },
    held: HELD,
    stop: new AbortController().signal,
    log: (line) => {
      lines.push(line);
    },
    marks: marksInMemory()
  });
  return { lines, ended };
};

beforeEach(() => {
  t.calls.length = 0;
  t.called.length = 0;
  t.approve = async () => ({ state: 'waiting-for-the-invitee', round: { id: 'prp_abcdefghijkl', approvalCount: 2 } });
  t.admit = async () => undefined;
  t.approved = 0;
  t.filed = null;
  t.body = undefined;
  t.onChain = null;
  t.rosterSigners = [];
  t.waitingSigners = [];
});

describe('A SIGNER INVITED BY ADDRESS IS APPROVED IN THE WALLET, EXACTLY AS THE WINDOW SHOWED', () => {
  it("the approval is asked of the shared code with what the window showed and the wallet's own keys, between the upkeep's two steps", async () => {
    const asked: ApprovalAsked[] = [];
    t.approve = async (...a) => {
      asked.push(a);
      return { state: 'waiting-for-the-invitee', round: { id: 'p', approvalCount: 2 } };
    };
    const { ctx, told } = ctxOf(intent('approve-proposal', APPROVE));
    await run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx);
    expect(t.calls).toEqual(['upkeep-first', 'approve', 'upkeep-last']);
    /* RED WHEN: the proposal approved is held to anything but what the window showed. */
    const [doors, input, inviteAddressOf] = asked[0]!;
    expect(input.shown).toEqual({
      proposal: APPROVE.proposal,
      name: 'Eve',
      role: 'approver',
      address: APPROVE.address,
      scope: ALL,
      coinPublicKey: APPROVE.coinKey
    });
    expect(Object.values(input)).toContain(KEYS);
    /* RED WHEN: an approval that sets a new threshold cannot anchor the company's directory first, so it refuses instead. */
    expect(typeof doors.anchorDirectory).toBe('function');
    /* RED WHEN: the coin key is held to an address by anything but the account's own commitments. */
    expect(inviteAddressOf('cc'.repeat(32), '0d'.repeat(32))).toBe(
      MidnightCommitments.inviteAddressOf('cc'.repeat(32), '0d'.repeat(32))
    );
    /* RED WHEN: the page is told a count or a bar the service or the shared code answered, not the chain's after the approval. */
    expect(told).toContainEqual({ state: 'waiting-for-the-invitee', approvals: 2, needed: 2 });
  });

  it("the proposal's identity is the one its signed filing and invitation name, never the one the service lists beside it", async () => {
    t.filed = aServedProposal('acc_1', APPROVE.proposal, { chainId: OTHER });
    const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
    await run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx);
    /* RED WHEN: the service lists another proposal's identity, one at its bar, under this proposal's name, and the approval is skipped as if this one were. */
    expect(t.calls).toContain('approve');
    t.calls.length = 0;
    t.body = null;
    /* RED WHEN: a listed record whose signed filing or invitation does not check out is approved, or decides anything. */
    expect(
      await refusedWith(
        run(
          approveProposalAction(reach()),
          intent('approve-proposal', APPROVE),
          ctxOf(intent('approve-proposal', APPROVE)).ctx
        )
      )
    ).toBe('act.approve-proposal.why.not-approved');
    expect(t.calls).not.toContain('approve');
  });

  it('a proposal the chain shows at its bar is not approved again, and the page is told its approvals and its bar from the chain', async () => {
    t.onChain = { held: 'open', approvals: 2, needed: 2, raisedAt: 1 };
    const { ctx, told } = ctxOf(intent('approve-proposal', APPROVE));
    await run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx);
    /* RED WHEN: a proposal another seat raised that already has the approvals the account needs is approved again, or the page is not told it waits for the invitee. */
    expect(t.calls).not.toContain('approve');
    expect(told).toContainEqual({ state: 'waiting-for-the-invitee', approvals: 2, needed: 2 });
  });

  it('a proposal filed and never raised on the chain, or one a removal has outrun, is not approved', async () => {
    for (const [onChain, says] of [
      [{ held: 'never', approvals: 0 }, 'act.approve-proposal.why.not-approved'],
      [{ held: 'open', approvals: 1, needed: 2, raisedAt: 1, outrun: true }, 'act.approve-proposal.why.outrun']
    ] as const) {
      t.onChain = onChain;
      const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
      /* RED WHEN: a proposal the chain never held is read as open and approved, or one the account will never carry out is approved. */
      expect(await refusedWith(run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx))).toBe(
        says
      );
    }
    expect(t.calls).not.toContain('approve');
  });

  it('an invitation a removal outran while it was being approved is never told as waiting for the invitee, and one the shared code finds outrun is refused as outrun', async () => {
    Object.defineProperty(t, 'onChain', {
      configurable: true,
      enumerable: true,
      get: () =>
        t.approved === 0
          ? { held: 'open', approvals: 1, needed: 2, raisedAt: 1 }
          : { held: 'open', approvals: 2, needed: 2, raisedAt: 1, outrun: true },
      set: () => undefined
    });
    try {
      const { ctx, told } = ctxOf(intent('approve-proposal', APPROVE));
      await run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx);
      /* RED WHEN: an invitation that reached its bar after a signer was removed is told as waiting for the invitee, who can never take its seat. */
      expect(told).toContainEqual({ state: 'outrun', approvals: 2, needed: 2 });
      expect(told.some((x) => (x as { state?: string }).state === 'waiting-for-the-invitee')).toBe(false);
    } finally {
      delete (t as { onChain?: unknown }).onChain;
      t.onChain = null;
    }
    t.approved = 0;
    t.approve = async () => {
      throw new InvitationOutrun();
    };
    const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
    /* RED WHEN: the shared code's refusal of an outrun invitation is told as the wallet not approving, not as outrun with what to do next. */
    expect(await refusedWith(run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx))).toBe(
      'act.approve-proposal.why.outrun'
    );
  });

  it('RED WHEN: a proposal is approved that the wallet found changed, or found not raised, and the person is told it was', async () => {
    for (const e of [
      new InvitationNotBound('The proposal invites another person. Nothing was sent.'),
      new NothingToApprove()
    ]) {
      t.approve = async () => {
        throw e;
      };
      const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
      expect(await refusedWith(run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx))).toBe(
        'act.approve-proposal.why.not-approved'
      );
    }
  });

  /* RED WHEN: an approval the network already counts, or one of a proposal the network already carried out, is told as the wallet not approving, with no word of what to press next, or any other refusal is told in those words. */
  it('an approval already counted, and one of a proposal already carried out, are refused in words of their own that say to press Finish adding', async () => {
    const asked = async (e: unknown) => {
      t.approve = async () => {
        throw e;
      };
      const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
      return refusedWith(run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx));
    };
    expect(await asked(new ApprovalNotOwed('counted'))).toBe('act.approve-proposal.why.already-counted');
    expect(await asked(new ApprovalNotOwed('carried-out'))).toBe('act.approve-proposal.why.carried-out');
    expect(await asked(new NothingToApprove())).toBe('act.approve-proposal.why.not-approved');
    expect(await asked(new Error('the role this seat holds may not approve'))).toBe(
      'act.approve-proposal.why.not-approved'
    );
    for (const k of ['already-counted', 'carried-out']) {
      expect(WORDS[`act.approve-proposal.why.${k}`]).toMatch(/nothing was sent/iu);
      expect(WORDS[`act.approve-proposal.why.${k}`]).toMatch(/press Finish adding/iu);
    }
  });

  /* RED WHEN: a refusal of an approval or an admission does not carry the kind of error that caused it, or carries anything but its class. */
  it('every refusal of an approval or an admission carries the kind of error that caused it, by its class alone', async () => {
    const approving = async (e: unknown) => {
      t.approve = async () => {
        throw e;
      };
      const { ctx } = ctxOf(intent('approve-proposal', APPROVE));
      return refusalOf(run(approveProposalAction(reach()), intent('approve-proposal', APPROVE), ctx));
    };
    expect(await approving(new NothingToApprove())).toEqual({
      key: 'act.approve-proposal.why.not-approved',
      code: 'nothing-to-approve'
    });
    expect(await approving(new InvitationNotBound(`The coin key ${'cc'.repeat(32)} is not the one shown.`))).toEqual({
      key: 'act.approve-proposal.why.not-approved',
      code: 'invitation-not-bound'
    });
    expect(await approving(new ApprovalNotOwed('carried-out'))).toEqual({
      key: 'act.approve-proposal.why.carried-out',
      code: 'approval-not-owed'
    });
    expect(
      await approving(Object.assign(new Error('you have already approved this proposal'), { name: 'CallNotBuilt' }))
    ).toEqual({ key: 'act.approve-proposal.why.not-approved', code: 'call-not-built' });
    expect(await approving(new Error(`a key ${'dd'.repeat(32)}`))).toEqual({
      key: 'act.approve-proposal.why.not-approved',
      code: 'error'
    });
    t.admit = async () => {
      throw new SeatNotReadOnTheChain();
    };
    const { ctx } = ctxOf(intent('admit-signer', ADMIT));
    expect(await refusalOf(run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx))).toEqual({
      key: 'act.admit-signer.why.chain-unread',
      code: 'seat-not-read-on-the-chain'
    });
  });

  /* RED WHEN: the line the wallet writes when an approval stops names only the generic refusal, and not the error that caused it; or it carries what the error said. */
  it("the wallet's line for an approval refused names the refusal and the kind of error that caused it, and nothing the error said", async () => {
    const SAID = `the proposal names ${'ee'.repeat(32)}`;
    t.approve = async () => {
      throw new NothingToApprove();
    };
    const gone = await ranWhole(approveProposalAction(reach()), intent('approve-proposal', APPROVE));
    expect(gone.lines).toContain(
      'action approve-proposal in the wallet: stopped at step 3 of 4: check-failed (relayed 0, unconfirmed 0) ' +
        '(refused: act.approve-proposal.why.not-approved nothing-to-approve)'
    );
    expect(gone.ended[0]).toMatchObject({
      ended: 'stopped',
      refused: 'act.approve-proposal.why.not-approved',
      code: 'nothing-to-approve'
    });
    t.approve = async () => {
      throw new ApprovalNotOwed('carried-out');
    };
    const done = await ranWhole(approveProposalAction(reach()), intent('approve-proposal', APPROVE));
    expect(done.lines).toContain(
      'action approve-proposal in the wallet: stopped at step 3 of 4: check-failed (relayed 0, unconfirmed 0) ' +
        '(refused: act.approve-proposal.why.carried-out approval-not-owed)'
    );
    t.approve = async () => {
      throw new InvitationNotBound(SAID);
    };
    const bound = await ranWhole(approveProposalAction(reach()), intent('approve-proposal', APPROVE));
    expect(bound.lines.join('\n')).toContain('(refused: act.approve-proposal.why.not-approved invitation-not-bound)');
    expect(bound.lines.join('\n')).not.toContain('ee'.repeat(32));
  });

  it('RED WHEN: an approval is asked with any of what the window shows missing', async () => {
    for (const k of ['proposal', 'personName', 'role', 'address', 'scope', 'coinKey']) {
      expect(
        (await approveProposalAction(reach()).check(intent('approve-proposal', { ...APPROVE, [k]: undefined }), HELD))
          ?.key
      ).toBe('act.approve-proposal.why.not-a-proposal');
    }
  });

  it('RED WHEN: an approval is asked for a role that is none of the four a seat may hold', async () => {
    for (const role of ['owner', 'Admin', 'admin ']) {
      expect(
        (await approveProposalAction(reach()).check(intent('approve-proposal', { ...APPROVE, role }), HELD))?.key
      ).toBe('act.approve-proposal.why.not-a-proposal');
    }
    expect(await approveProposalAction(reach()).check(intent('approve-proposal', APPROVE), HELD)).toBeNull();
  });

  it('RED WHEN: the window does not show the role the seat is invited with, in words of its own for each role', async () => {
    for (const role of ['admin', 'approver', 'initiator']) {
      const lines = await approveProposalAction(reach()).shown(intent('approve-proposal', { ...APPROVE, role }));
      expect(lines.filter((l) => l.key.startsWith('act.approve-proposal.shown.role.')).map((l) => l.key)).toEqual([
        `act.approve-proposal.shown.role.${role}`
      ]);
    }
  });

  it("a seat that sets a new threshold is shown with it, approved only at it, and counted by the rights its invitation's role gives", async () => {
    const withThreshold = intent('approve-proposal', { ...APPROVE, threshold: '3' });
    const lines = await approveProposalAction(reach()).shown(withThreshold);
    /* RED WHEN: the window does not show the threshold the seat sets once taken, which the approvers approve with it. */
    expect(lines.find((l) => l.key === 'act.approve-proposal.shown.new-threshold')).toMatchObject({
      values: { threshold: '3' },
      from: 'page'
    });
    expect(
      (await approveProposalAction(reach()).shown(intent('approve-proposal', APPROVE))).map((l) => l.key)
    ).not.toContain('act.approve-proposal.shown.new-threshold');
    const asked: ApprovalAsked[] = [];
    t.approve = async (...a) => {
      asked.push(a);
      return { state: 'waiting-for-the-invitee', round: { id: 'p', approvalCount: 2 } };
    };
    const { ctx } = ctxOf(withThreshold);
    await run(approveProposalAction(reach()), withThreshold, ctx);
    /* RED WHEN: the shared code is not held to the threshold the window showed. The seat is counted by its invitation's own terms, so nothing else is asked. */
    expect(asked[0]![1].shown).toMatchObject({ threshold: '3' });
    expect(asked[0]).toHaveLength(3);
    /* RED WHEN: a threshold that is not a whole number of at least one is shown and asked. */
    for (const bad of ['-1', '1.5', 'x', '01']) {
      expect(
        (await approveProposalAction(reach()).check(intent('approve-proposal', { ...APPROVE, threshold: bad }), HELD))
          ?.key,
        bad
      ).toBe('act.approve-proposal.why.not-a-threshold');
    }
  });

  it('the window shows every vault for a seat with the rights of every vault, and the rights themselves otherwise', async () => {
    const keys = async (i: ActIntent) => (await approveProposalAction(reach()).shown(i)).map((l) => l.key);
    expect(await keys(intent('approve-proposal', APPROVE))).toContain('act.approve-proposal.shown.every-vault');
    expect(await keys(intent('approve-proposal', { ...APPROVE, scope: '09'.repeat(32) }))).toContain(
      'act.approve-proposal.shown.scope'
    );
  });
});

describe('A SIGNER SEATED BY ADDRESS IS ADMITTED IN THE WALLET, WITH NOTHING READ OUT', () => {
  it("the admission is asked with nothing read out, the name the window showed and the account's commitments", async () => {
    const asked: AdmissionAsked[] = [];
    t.admit = async (...a) => {
      asked.push(a);
    };
    const { ctx, told } = ctxOf(intent('admit-signer', ADMIT));
    await run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx);
    expect(t.calls).toEqual(['upkeep-first', 'roster', 'admit', 'upkeep-last']);
    /* RED WHEN: an admission by address asks for a read-out, or admits someone other than the person the window named. */
    const [doors, admission] = asked[0]!;
    expect(admission).toEqual({ signerId: 'sig_eve', readOut: '', name: 'Eve' });
    /* RED WHEN: the seat's coin key is recorded without the account's commitments to hold it to its address. */
    expect(doors.commitments).toBe(MidnightCommitments);
    expect(Object.values(doors)).toContain(KEYS);
    expect(told).toContainEqual({ state: ADMIT_STATE.admitted });
  });

  it("Finish adding runs while the seat it admits is one the roster names no signer for, and who approves each vault is still counted from the chain's seats", async () => {
    const waiting = 'ee'.repeat(32);
    t.admit = async () => undefined;
    const { ctx, told } = ctxOf(intent('admit-signer', ADMIT));
    await run(admitSignerAction(reach([], [waiting])), intent('admit-signer', ADMIT), ctx);
    expect(t.calls).toEqual(['upkeep-first', 'roster', 'admit', 'upkeep-last']);
    expect(told).toContainEqual({ state: ADMIT_STATE.admitted });
    /* RED WHEN: who approves each vault stops because the roster names no signer for a seat, or takes its seats from the roster. */
    const counted = await governanceDoorsFor(reachOf([], [waiting]), async () => undefined).approvers();
    expect([...counted.seats.keys()]).toEqual(['aa'.repeat(32)]);
    const whole = await governanceDoorsFor(
      reachOf([signerOf('s1', 'aa'.repeat(32))]),
      async () => undefined
    ).approvers();
    expect([...whole.seats.keys()]).toEqual(['aa'.repeat(32)]);
  });

  it("a signer the roster already holds, read through the roster that enters this seat's own lost filing again, is not admitted a second time", async () => {
    t.rosterSigners = [{ id: 'sig_eve', status: 'active' }];
    const { ctx, told } = ctxOf(intent('admit-signer', ADMIT));
    await run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx);
    /* RED WHEN: taken up again after the admission was filed, the roster is filed again, or read where a lost entry is not entered again. */
    expect(t.calls).toEqual(['upkeep-first', 'roster', 'upkeep-last']);
    expect(told).toContainEqual({ state: ADMIT_STATE.alreadyAdmitted });
  });

  it('a seated entry under the id the service gave the person waiting is admitted already only when it holds their own seat', async () => {
    t.rosterSigners = [{ id: 'sig_eve', status: 'active', leafCommitment: 'aa'.repeat(32) }];
    t.waitingSigners = [{ id: 'sig_eve', status: 'pending', leafCommitment: 'AA'.repeat(32) }];
    const same = ctxOf(intent('admit-signer', ADMIT));
    await run(admitSignerAction(reach()), intent('admit-signer', ADMIT), same.ctx);
    /* RED WHEN: an admission taken up again, with the request still waiting beside the entry it filed, is filed again. */
    expect(t.calls).toEqual(['upkeep-first', 'roster', 'upkeep-last']);
    expect(same.told).toContainEqual({ state: ADMIT_STATE.alreadyAdmitted });
    t.calls.length = 0;
    t.waitingSigners = [{ id: 'sig_eve', status: 'pending', leafCommitment: 'bb'.repeat(32) }];
    t.admit = async () => {
      throw new WaitingIdTaken();
    };
    const other = ctxOf(intent('admit-signer', ADMIT));
    /* RED WHEN: a seated signer's entry under the id the service gave the person waiting is told as their admission, and the person is told they were added. */
    expect(await refusedWith(run(admitSignerAction(reach()), intent('admit-signer', ADMIT), other.ctx))).toBe(
      'act.admit-signer.why.id-taken'
    );
    expect(t.calls).toEqual(['upkeep-first', 'roster', 'admit']);
    expect(other.told).not.toContainEqual({ state: ADMIT_STATE.alreadyAdmitted });
  });

  it("RED WHEN: a chain the wallet could not read for the seat taken is told as a seat that is not the invited person's", async () => {
    t.admit = async () => {
      throw new SeatNotReadOnTheChain();
    };
    const { ctx } = ctxOf(intent('admit-signer', ADMIT));
    expect(await refusedWith(run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx))).toBe(
      'act.admit-signer.why.chain-unread'
    );
    /* RED WHEN: the words for a chain not read tell the person to give up on the seat, rather than to press again. */
    expect(WORDS['act.admit-signer.why.chain-unread']).toMatch(/Press Finish adding again/u);
    expect(WORDS['act.admit-signer.why.chain-unread']).not.toMatch(/Do not give this person access|invite them again/u);
  });

  it('RED WHEN: an admission filed and not named in the records is told as one where nobody was admitted', async () => {
    t.admit = async () => {
      throw new FiledNotEntered('the connection dropped');
    };
    const { ctx } = ctxOf(intent('admit-signer', ADMIT));
    expect(await refusedWith(run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx))).toBe(
      'act.admit-signer.why.filed-not-entered'
    );
  });

  it("RED WHEN: a request that is not the invited person's is admitted, and the person is told it was", async () => {
    t.admit = async () => {
      throw new SeatKeyNotFromTheInvitee('This seat request is not for the person invited.');
    };
    const { ctx } = ctxOf(intent('admit-signer', ADMIT));
    const refused = await refusedAs(run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctx));
    expect(refused.words.key).toBe('act.admit-signer.why.not-the-invited');
    /* RED WHEN: the refusal does not say why the request is not the invited person's. */
    expect(refused.words.values?.['says']).toBe('This seat request is not for the person invited.');
  });
});

describe('EACH ACTION CALLS ONLY THE ROUTES ITS INTENT LISTS, AND HAS ITS WORDS', () => {
  it('every route the approve and admit actions called themselves is one their intent lists', async () => {
    const asked: ApprovalAsked[] = [];
    t.approve = async (...a) => {
      asked.push(a);
      return { state: 'waiting-for-the-invitee', round: { id: 'p', approvalCount: 2 } };
    };
    await run(
      approveProposalAction(reach()),
      intent('approve-proposal', APPROVE),
      ctxOf(intent('approve-proposal', APPROVE)).ctx
    );
    /* RED WHEN: an approval of a kind other than a removal files, raises or sends a proposal. */
    expect(
      t.called.filter((c) =>
        /^POST \/api\/accounts\/[^/]+\/proposals$|^POST \/api\/accounts\/[^/]+\/proposals\/[^/]+\/send$/u.test(c)
      )
    ).toEqual([]);
    /* The doors the approval is handed are the action's own: the routes they reach are read by calling the ones an approval goes through. */
    const [doors] = asked[0]!;
    await doors.service.approve(APPROVE.proposal, { tx: '00', filer: 'aa'.repeat(32) });
    await doors.service.standing(APPROVE.proposal);
    await doors.service.sealedProposals!('acc_1');
    const approved = t.called.slice();
    t.called.length = 0;
    await run(admitSignerAction(reach()), intent('admit-signer', ADMIT), ctxOf(intent('admit-signer', ADMIT)).ctx);
    const admitted = t.called.slice();
    /* RED WHEN: the approving wallet reaches the service by a route its intent does not list, which the wallet refuses only when it runs. */
    expect(approved).toContain(`POST /api/accounts/acc_1/proposals/${APPROVE.proposal}/approve`);
    for (const [shape, called] of [
      [intentShapeOf('approve-proposal')!, approved],
      [intentShapeOf('admit-signer')!, admitted]
    ] as const) {
      for (const c of called) expect(routeOf(shape, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
    }
  });

  it('the routes each intent lists are the ones the shared code uses, an approval lists the raise only for the vault secrets after a removal, and every stop and line has its words', async () => {
    const approve = intentShapeOf('approve-proposal')!;
    for (const [m, p] of [
      ['POST', '/api/accounts/acc_1/proposals/prp_abcdefghijkl/approve'],
      ['POST', '/api/accounts/acc_1/proposals/prp_abcdefghijkl/standing'],
      ['GET', '/api/accounts/acc_1/proposals'],
      ['POST', '/api/accounts/acc_1/manifest/entries']
    ] as const) {
      expect(routeOf(approve, m, p), `${m} ${p}`).not.toBeNull();
    }
    /* The raise routes are listed only for a removal's hook, which raises each vault's secret run once this press carried the removal out. */
    expect(routeOf(approve, 'POST', '/api/accounts/acc_1/proposals')).not.toBeNull();
    expect(routeOf(approve, 'POST', '/api/accounts/acc_1/proposals/prp_abcdefghijkl/send')).not.toBeNull();
    expect(routeOf(intentShapeOf('admit-signer')!, 'POST', '/api/accounts/acc_1/signers/sig_eve/admit')).not.toBeNull();
    const keys = new Set<string>();
    for (const [name, a, i] of [
      [
        'approve-proposal',
        approveProposalAction(reach()),
        [
          intent('approve-proposal', APPROVE),
          intent('approve-proposal', { ...APPROVE, scope: '09'.repeat(32) }),
          ...(['admin', 'initiator', 'limited'] as const).map((role) =>
            intent('approve-proposal', { ...APPROVE, role })
          )
        ]
      ],
      ['admit-signer', admitSignerAction(reach()), [intent('admit-signer', ADMIT)]]
    ] as const) {
      keys.add(`act.${name}.headline`);
      for (const c of a.checks) if (c.key.startsWith(`act.${name}`)) keys.add(c.key);
      for (const x of i)
        for (const line of await a.shown(x)) if (line.key.startsWith(`act.${name}`)) keys.add(line.key);
      for (const m of SOURCES[name].matchAll(/why\('([a-z-]+)'/gu)) keys.add(`act.${name}.why.${m[1]}`);
      for (const m of SOURCES[name].matchAll(/key: 'act\.[a-z-]+\.([a-z.-]+)'/gu)) keys.add(`act.${name}.${m[1]}`);
      for (const k of [
        'not-a-company',
        'no-saved-keys',
        'no-seat',
        'seat-not-held',
        'not-on-chain',
        'roster-not-opened'
      ])
        keys.add(`act.${name}.why.${k}`);
      if (name === 'approve-proposal') {
        const kind = addSignerKind(reach());
        for (const stop of [
          'not-approved',
          'may-be-sent',
          'withdrawn',
          'closed',
          'counted',
          'not-raised',
          'outrun'
        ] as const)
          keys.add(kind.why(stop).key);
      }
    }
    /* RED WHEN: a stop or a line of either window has no words, and the person is shown a key. */
    expect([...keys].filter((k) => WORDS[k] === undefined)).toEqual([]);
  });
});
