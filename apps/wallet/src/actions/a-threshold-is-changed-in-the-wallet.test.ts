import { readFileSync } from 'node:fs';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { EVERY_RIGHT, type SeatRights } from 'vaults-core/core/vault-approvers.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import type * as CompanyChangeOnDeviceModule from 'vaults-web-shared/company-change-on-device.js';
import type * as RoundOpenedHereModule from 'vaults-web-shared/round-opened-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { aServedProposal } from 'vaults-web-shared/testing/sealed-records.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectorySeat,
  aDirectoryWith,
  anApprovalReach,
  aSignerAt,
  aStepContext,
  intent,
  judgesServing,
  refusedAs,
  rosterReadsServing,
  WORDS
} from './a-company-reach.test-support.js';
import { type StepContext } from './definition.js';
import type { MovingSend } from './step-views.js';
import { throughTheGate, viewOverItsApi } from './step-views.test-support.js';
import type * as UpkeepModule from './upkeep.js';

/**
 * The approvals needed are changed from the wallet, one window each, through shared code that is stood in here: every
 * check is made from the chain and the records before it, and the carrying out is a step of its own.
 */

type ThresholdAsked = Parameters<typeof CompanyChangeOnDeviceModule.changeThresholdOnDevice>;
type VaultThresholdAsked = Parameters<typeof CompanyChangeOnDeviceModule.changeVaultThresholdOnDevice>;
const t = vi.hoisted(() => ({
  onDevice: [] as { kind: string; input: ThresholdAsked[1] | VaultThresholdAsked[1]; doors: ThresholdAsked[0] }[],
  outcome: null as null | ((kind: string, input: ThresholdAsked[1] | VaultThresholdAsked[1]) => unknown),
  opened: null as unknown,
  chain: {} as Record<string, RoundOnChain>,
  called: [] as string[],
  outrun: {} as Record<string, number>,
  anchored: [] as string[]
}));
vi.mock('vaults-web-shared/company-change-on-device.js', async (real) => ({
  ...(await real<typeof CompanyChangeOnDeviceModule>()),
  changeThresholdOnDevice: async (...[doors, input]: ThresholdAsked) => {
    t.onDevice.push({ kind: 'threshold', input, doors });
    if (input.carryOnly)
      await doors.handOver.toChain?.('CARRY', { kind: 'account-call', contract: ACCOUNT, circuit: 'setThreshold' });
    return t.outcome!('threshold', input);
  },
  changeVaultThresholdOnDevice: async (...[doors, input]: VaultThresholdAsked) => {
    t.onDevice.push({ kind: 'vault-threshold', input, doors });
    if (input.carryOnly)
      await doors.handOver.toChain?.('CARRY', {
        kind: 'account-call',
        contract: ACCOUNT,
        circuit: 'setVaultThreshold'
      });
    return t.outcome!('vault-threshold', input);
  }
}));
vi.mock('vaults-web-shared/round-opened-here.js', async (real) => ({
  ...(await real<typeof RoundOpenedHereModule>()),
  openTheRoundHere: async () => {
    if (t.opened instanceof Error) throw t.opened;
    return t.opened;
  }
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof UpkeepModule>();
  return {
    ...actual,
    upkeepSteps: (company: { reach: (c: unknown) => Promise<unknown>; renew: () => void }) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: unknown) => {
          await company.reach(c);
          company.renew();
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: unknown) => {
          await company.reach(c);
        }
      }
    })
  };
});
vi.mock('./upkeep-anchor-doors.js', async (real) => ({
  ...(await real<object>()),
  anchorDirectoryDoorIn: (r: { accountId: string }, handed: { over: boolean }) => async () => {
    handed.over = true;
    t.anchored.push(r.accountId);
  }
}));

const { changeThresholdAction, ThresholdRefused } = await import('./change-threshold.js');
const { approveProposalAction } = await import('./approve-proposal.js');

const LABEL = drawCompanyLabel();
const WIDE = 'cc'.repeat(32);
const PAYROLL = 'ab'.repeat(32);
const CHAIN_ID = 'dd'.repeat(32);
const RUN = 'de'.repeat(32);
const SEATS = ['a1', 'a2', 'a3'].map((x) => x.repeat(32));
const BASE = { record: 'acc_1', company: LABEL, account: ACCOUNT };
const raiserOnly: SeatRights = { every: false, mayApprove: false, everyVault: true, onVaults: [] };

/* The company as this wallet reads it: three seats on the chain, the rights its directory holds for each, and the bars. */
let company: {
  approvals: number;
  policyBar: number | null;
  seatBar: number;
  vaultThresholds: { vault: string; threshold: number }[];
  rights: (SeatRights | undefined)[];
  proposals: unknown[];
};
const reachOf = (ctx: StepContext) =>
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
        scope: WIDE
      },
      leaf: SEATS[0]!,
      companyKey: '11'.repeat(32),
      companyKeys: aCompanyKeyHere(),
      holders: async () => ({
        ...holdersAdopting([PAYROLL]),
        seats: SEATS,
        approvals: company.approvals,
        seatBar: company.seatBar,
        policyBar: company.policyBar,
        vaultThresholds: company.vaultThresholds,
        account: ACCOUNT
      }),
      judges: judgesServing({
        /* Each seat believed with the rights the company gave it: every right unless a case gives it fewer. */
        directoryHereFor: () => async () =>
          aDirectoryWith(
            'acc_1',
            SEATS.map((seat, i) => aDirectorySeat(seat, { rights: company.rights[i] ?? EVERY_RIGHT }))
          ),
        leavesFor: () => async () => [],
        rosterReadsFor: () => rosterReadsServing({})
      }),
      roster: async () => ({
        ...acmeAccountOf(
          'acc_1',
          SEATS.map((leaf, i) => aSignerAt(`s${i + 1}`, leaf)),
          ACCOUNT,
          LABEL
        ),
        notBelieved: [],
        refused: []
      }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) =>
          Object.fromEntries(chainIds.map((id) => [id, t.chain[id] ?? { held: 'never', approvals: 0 }])),
        companyWide: async () => WIDE,
        runsOutrun: async () => t.outrun
      }),
      chain: aChainServing({ callState: async () => null }),
      handOver: throughTheGate(ctx)
    }),
    api: async (path: string, init?: RequestInit) => {
      t.called.push(`${init?.method ?? 'GET'} ${path}`);
      return path === '/api/accounts/acc_1/proposals' ? company.proposals : [];
    }
  });
/* The holders a step's send leaves, from the three seats it starts with. */
const HOLDERS = { ...holdersAdopting([]), seats: ['aa', 'bb', 'cc'], approvals: 1, policyBar: 2 as number | null };
const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const moves: { sends: readonly MovingSend[]; left: typeof HOLDERS }[] = [];
  const ctx = aStepContext({
    intent: i,
    steps: 5,
    keys: { accounts: {} },
    movesWhoHolds: (sends, move) => {
      moves.push({
        sends,
        left: move({ ...HOLDERS })
      });
    },
    call: async (method: string, path: string) => {
      t.called.push(`${method} ${path}`);
      return { status: 404, body: {} };
    },
    tell: (x) => {
      told.push(x);
    }
  });
  return { ctx, told, moves };
};
const reach = () =>
  anApprovalReach({
    pause: async () => undefined,
    commitments: async () => MidnightCommitments,
    reachFor: async (ctx) => reachOf(ctx)
  });
const run = async (
  def: { steps(i: ActIntent): readonly { run(c: StepContext): Promise<unknown> }[] },
  i: ActIntent,
  ctx: StepContext
): Promise<unknown[]> => {
  const ends: unknown[] = [];
  for (const step of def.steps(i)) ends.push((await step.run(ctx)) ?? 'done');
  return ends;
};
const refusalOf = async (p: Promise<unknown>): Promise<{ key: string; says: string }> => {
  const e = await refusedAs(p);
  return { key: e.words.key, says: String(e.words.values?.['says'] ?? '') };
};
/* The shared code: a raise lands with this seat's approval; an approval adds one; a carrying out closes the proposal. */
const sharedCode = (_kind: string, input: ThresholdAsked[1] | VaultThresholdAsked[1]) => {
  const round = { id: 'prp_1', chainId: CHAIN_ID, status: 'open' };
  if (input.carryOnly) return { state: 'done', round };
  const standing = t.chain[CHAIN_ID] ?? { held: 'never' as const, approvals: 0 };
  const now: RoundOnChain =
    input.approveOnly === undefined
      ? { held: 'open', approvals: 1, needed: company.approvals, raisedAt: 1 }
      : { ...standing, approvals: standing.approvals + 1 };
  t.chain[CHAIN_ID] = now;
  return { state: now.approvals >= company.approvals ? 'ready-to-carry' : 'waiting-for-approvals', round };
};

beforeEach(() => {
  t.onDevice.length = 0;
  t.called.length = 0;
  t.outcome = sharedCode;
  t.opened = null;
  t.chain = {};
  t.outrun = {};
  t.anchored.length = 0;
  company = {
    approvals: 1,
    policyBar: null,
    seatBar: 1,
    vaultThresholds: [],
    rights: [undefined, undefined, undefined],
    proposals: []
  };
});

describe("THE COMPANY'S THRESHOLD IS RAISED IN THE WALLET, AND CARRIED OUT AT ITS BAR", () => {
  it('at a bar of one the raise is carried out in the same window, by the one carry step, after the chain is read again', async () => {
    company.seatBar = 2;
    const i = intent('change-threshold', { ...BASE, threshold: '2' });
    const { ctx, told } = ctxOf(i);
    await run(changeThresholdAction(reach()), i, ctx);
    /* RED WHEN: the raise carries the change out itself, or the carrying out is not asked for at all, at a bar of one. */
    expect(
      t.onDevice.map((c) => [
        c.kind,
        c.input.newThreshold,
        c.input.stopBeforeCarry,
        c.input.carryOnly,
        c.input.approveOnly
      ])
    ).toEqual([
      ['threshold', 2, true, undefined, undefined],
      ['threshold', 2, undefined, true, CHAIN_ID]
    ]);
    /* RED WHEN: the seats the change is bounded by are the page's, not the three the chain holds. */
    expect(t.onDevice[0]!.input.seated).toBe(3);
    /* RED WHEN: the bar the page is told is the seat bar the company would need for a vault, not the approvals in force for the company's own threshold. */
    expect(told).toContainEqual({ state: 'carried-out', approvals: 1, needed: 1 });
  });

  it('at a bar of two the raise waits, and a second signer approves it and carries it out through the one approval', async () => {
    company.approvals = 2;
    company.seatBar = 3;
    const raise = intent('change-threshold', { ...BASE, threshold: '3' });
    const first = ctxOf(raise);
    const ends = await run(changeThresholdAction(reach()), raise, first.ctx);
    /* RED WHEN: a change that waits for other signers is listed as done or not needed. */
    expect(ends).toContain('needs-approvals');
    expect(ends).not.toContain('not-needed');
    /* RED WHEN: a change short of its bar is carried out, or the page is not told it waits for the others. */
    expect(t.onDevice.map((c) => c.input.carryOnly)).toEqual([undefined]);
    expect(first.told).toContainEqual({ state: 'waiting-for-approvals', approvals: 1, needed: 2 });
    t.onDevice.length = 0;
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'threshold', threshold: '3' } };
    const approve = intent('approve-proposal', { ...BASE, proposal: 'prp_1', kind: 'threshold', threshold: '3' });
    const second = ctxOf(approve);
    await run(approveProposalAction(reach()), approve, second.ctx);
    /* RED WHEN: the approval carries the change out in the same call, or no step carries it out once the chain counts two. */
    expect(t.onDevice.map((c) => [c.input.approveOnly, c.input.stopBeforeCarry, c.input.carryOnly])).toEqual([
      [CHAIN_ID, true, undefined],
      [CHAIN_ID, undefined, true]
    ]);
    expect(second.told).toContainEqual({ state: 'carried-out', approvals: 2, needed: 2 });
    /* RED WHEN: carrying the change out does not say it sets the account's threshold to the number asked, and only that, or says it of another send. */
    expect([...first.moves, ...second.moves]).toEqual([
      { sends: [{ circuit: 'setThreshold', contract: ACCOUNT }], left: { ...HOLDERS, approvals: 3 } }
    ]);
  });

  it("carrying a vault's threshold out says it sets that vault's row and raises the approvals a policy change needs to it", async () => {
    Object.assign(company, { approvals: 2, seatBar: 2 });
    t.chain[CHAIN_ID] = { held: 'open', approvals: 2, needed: 2, raisedAt: 1 };
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'vault-threshold', vault: PAYROLL, threshold: '3' } };
    const approve = intent('approve-proposal', {
      ...BASE,
      proposal: 'prp_1',
      kind: 'vault-threshold',
      vault: PAYROLL,
      threshold: '3'
    });
    const { ctx, moves } = ctxOf(approve);
    await run(approveProposalAction(reach()), approve, ctx);
    /* RED WHEN: a vault's threshold carried out is taken for another signer's change, its row or the policy bar it raises left as they were. */
    expect(moves).toEqual([
      {
        sends: [{ circuit: 'setVaultThreshold', contract: ACCOUNT }],
        left: { ...HOLDERS, vaultThresholds: [{ vault: PAYROLL.toLowerCase(), threshold: 3 }], policyBar: 3 }
      }
    ]);
  });

  it('a change past its deadline is neither approved nor carried out, and nothing is handed on', async () => {
    company.approvals = 2;
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'threshold', threshold: '3' } };
    const approve = intent('approve-proposal', { ...BASE, proposal: 'prp_1', kind: 'threshold', threshold: '3' });
    for (const approvals of [1, 2]) {
      t.chain[CHAIN_ID] = { held: 'open', approvals, needed: 2, raisedAt: 1, expired: true };
      /* RED WHEN: a change the account will never carry out is approved, or carried out at its bar, for a fee. */
      expect((await refusalOf(run(approveProposalAction(reach()), approve, ctxOf(approve).ctx))).key).toBe(
        'act.change-threshold.why.expired'
      );
    }
    expect(t.onDevice).toEqual([]);
  });

  it('a proposal under the name the page gave that changes anything else is not approved', async () => {
    t.chain[CHAIN_ID] = { held: 'open', approvals: 1, needed: 2, raisedAt: 1 };
    company.approvals = 2;
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'threshold', threshold: '1' } };
    const approve = intent('approve-proposal', { ...BASE, proposal: 'prp_1', kind: 'threshold', threshold: '3' });
    /* RED WHEN: a proposal is approved on the page's word of what it changes, not on the record this wallet opened. */
    expect((await refusalOf(run(approveProposalAction(reach()), approve, ctxOf(approve).ctx))).key).toBe(
      'act.change-threshold.why.not-as-shown'
    );
    expect(t.onDevice).toEqual([]);
  });
});

describe('A THRESHOLD CHANGE THAT BREAKS A RULE IS REFUSED BEFORE ANYTHING IS BUILT', () => {
  it('a raise that would leave a vault unable to pay, or ask for more approvals than the seats, is refused and nothing is handed on', async () => {
    company.rights = [undefined, raiserOnly, raiserOnly];
    for (const [threshold, says] of [
      ['2', /unable to pay/u],
      ['4', /more approvals than the 3 signers/u]
    ] as const) {
      const i = intent('change-threshold', { ...BASE, threshold });
      const refused = await refusalOf(run(changeThresholdAction(reach()), i, ctxOf(i).ctx));
      /* RED WHEN: a change the chain would refuse when carried out, or one that leaves a vault unable to pay, is handed on to be built. */
      expect(refused.key).toBe('act.change-threshold.why.refused');
      expect(refused.says).toMatch(says);
    }
    expect(t.onDevice).toEqual([]);
    expect(t.called.filter((c) => c.startsWith('POST'))).toEqual([]);
  });

  it('signers removed since an open run was raised are counted against every vault, read from the chain whatever any list says, and the refusal names the run', async () => {
    const i = intent('change-threshold', { ...BASE, threshold: '3', vault: PAYROLL });
    /* The service lists no proposal at all; the chain holds the run open, one removal after its raise. */
    t.outrun = { [RUN]: 1 };
    const refused = await refusalOf(run(changeThresholdAction(reach()), i, ctxOf(i).ctx));
    /* RED WHEN: a run the service leaves out is not counted, and a raise leaves it unable ever to be paid. */
    expect(refused.says).toMatch(/its runs need 4 approvals and 3 signers/u);
    /* RED WHEN: the refusal does not name the run whose withdrawal or raise again resolves it. */
    expect(refused.says).toContain(`removed since run ${RUN} was raised`);
    company.proposals = [aServedProposal('acc_1', 'prp_run', { chainId: RUN })];
    expect((await refusalOf(run(changeThresholdAction(reach()), i, ctxOf(i).ctx))).says).toContain(
      `run prp_run (${RUN}) was raised`
    );
    expect(t.onDevice).toEqual([]);
    t.outrun = {};
    await run(changeThresholdAction(reach()), i, ctxOf(i).ctx);
    expect(t.onDevice.map((c) => [c.kind, 'vault' in c.input ? c.input.vault : undefined])).toEqual([
      ['vault-threshold', PAYROLL],
      ['vault-threshold', PAYROLL]
    ]);
  });

  it('the window says what carrying the change out does beyond the number, and its checks claim only what is checked', async () => {
    const shownOf = async (fields: Record<string, string>) =>
      (await changeThresholdAction(reach()).shown(intent('change-threshold', { ...BASE, ...fields }))).map(
        (l) => l.key
      );
    /* RED WHEN: a vault raised past the bar for seat changes is shown only as the vault's own number, or every signer is asked with no word of a lost key. */
    expect(await shownOf({ threshold: '3', vault: PAYROLL })).toEqual(
      expect.arrayContaining([
        'act.change-threshold.shown.raises-the-seat-bar',
        'act.change-threshold.shown.every-signer-vault'
      ])
    );
    expect(await shownOf({ threshold: '3' })).toContain('act.change-threshold.shown.every-signer');
    const approving = await approveProposalAction(reach()).shown(
      intent('approve-proposal', {
        ...BASE,
        proposal: 'prp_1',
        kind: 'vault-threshold',
        vault: PAYROLL,
        threshold: '3'
      })
    );
    expect(approving.map((l) => l.key)).toEqual(
      expect.arrayContaining([
        'act.change-threshold.shown.raises-the-seat-bar',
        'act.change-threshold.shown.every-signer-vault'
      ])
    );
    /* RED WHEN: the window says one lost key stops nothing, or claims a vault not added is refused, or that the policy bands are counted. */
    expect(WORDS['act.change-threshold.shown.every-signer-vault']).toMatch(
      /one lost key leaves this vault unable to pay, and no signer can be added or removed/u
    );
    expect(WORDS['act.change-threshold.check.chain']).toMatch(
      /has not added can be given no more approvals than adding or removing a signer needs/u
    );
    expect(WORDS['act.change-threshold.check.vaults']).toMatch(/bands ask for are not counted/u);
  });

  it("every send of a threshold change can anchor the company's directory first, so a rise never waits for another device to anchor it", async () => {
    company.approvals = 2;
    const raise = intent('change-threshold', { ...BASE, threshold: '2' });
    await run(changeThresholdAction(reach()), raise, ctxOf(raise).ctx);
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'threshold', threshold: '2' } };
    const approve = intent('approve-proposal', { ...BASE, proposal: 'prp_1', kind: 'threshold', threshold: '2' });
    await run(approveProposalAction(reach()), approve, ctxOf(approve).ctx);
    expect(t.onDevice.length).toBeGreaterThanOrEqual(2);
    /* RED WHEN: the raise, the approval or the carrying out is handed doors that cannot anchor the directory, so a rise refuses instead. */
    for (const c of t.onDevice) {
      const anchor = c.doors.anchorDirectory;
      expect(typeof anchor, c.kind).toBe('function');
      if (anchor === undefined) throw new Error(`${c.kind} was handed no door to anchor the directory`);
      t.anchored.length = 0;
      await anchor();
      expect(t.anchored).toEqual(['acc_1']);
    }
  });

  it('the same check is handed to the shared code, which runs it before every send', async () => {
    const i = intent('change-threshold', { ...BASE, threshold: '2' });
    await run(changeThresholdAction(reach()), i, ctxOf(i).ctx);
    company.rights = [undefined, raiserOnly, raiserOnly];
    /* RED WHEN: the check before a send is not the one the raise made, and a company changed since passes it. */
    for (const c of t.onDevice) await expect(c.input.before?.()).rejects.toBeInstanceOf(ThresholdRefused);
  });
});

describe("A VAULT'S THRESHOLD IS JUDGED AT THE BAR THE CHAIN CARRIES IT OUT AT", () => {
  it('a vault lowered needs the seat bar: two approvals wait while the account stores a policy bar of three', async () => {
    Object.assign(company, {
      approvals: 2,
      policyBar: 3,
      seatBar: 3,
      vaultThresholds: [{ vault: PAYROLL, threshold: 2 }]
    });
    t.chain[CHAIN_ID] = { held: 'open', approvals: 1, needed: 2, raisedAt: 1 };
    t.opened = { chainId: CHAIN_ID, governance: { kind: 'vault-threshold', vault: PAYROLL, threshold: '1' } };
    const approve = intent('approve-proposal', {
      ...BASE,
      proposal: 'prp_1',
      kind: 'vault-threshold',
      vault: PAYROLL,
      threshold: '1'
    });
    const { ctx, told } = ctxOf(approve);
    await run(approveProposalAction(reach()), approve, ctx);
    /* RED WHEN: a vault lowered is carried out at the account's threshold, below the seat bar the chain asks for. */
    expect(t.onDevice.map((c) => c.input.carryOnly)).toEqual([undefined]);
    expect(told).toContainEqual({ state: 'waiting-for-approvals', approvals: 2, needed: 3 });
  });
});

describe('THE WALLET ASKS THE PAGE ONLY FOR THE CALLS EACH ACT LISTS, IN WORDS IT HOLDS', () => {
  it('every call a raise, an approval and a carrying out make is one its act lists, and every word it says is written', async () => {
    const i = intent('change-threshold', { ...BASE, threshold: '2' });
    await run(changeThresholdAction(reach()), i, ctxOf(i).ctx);
    const carry = '/api/accounts/acc_1/proposals/:proposal/closed';
    for (const name of ['change-threshold', 'approve-proposal']) {
      /* RED WHEN: the act cannot say a change it carried out is done because its route is not one the page lets it call. */
      expect(routeOf(intentShapeOf(name)!, 'POST', carry.replace(':proposal', 'prp_1')), name).not.toBeNull();
    }
    for (const c of t.called)
      expect(routeOf(intentShapeOf('change-threshold')!, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
    const source = readFileSync(new URL('./change-threshold.ts', import.meta.url), 'utf8');
    const keys = [...source.matchAll(/'(act\.change-threshold\.[a-z.-]+)'/gu)].map((m) => m[1]!);
    const whys = [...source.matchAll(/[wW]hy\('([a-z-]+)'/gu)].map((m) => m[1]!);
    expect(whys).toContain('not-as-shown');
    const stops = [
      'not-approved',
      'may-be-sent',
      'withdrawn',
      'carried-out',
      'already-counted',
      'not-raised',
      'outrun',
      'not-carried',
      'refused'
    ];
    /* RED WHEN: the wallet says a word its language file does not hold. */
    for (const k of [...keys, ...[...whys, ...stops].map((w) => `act.change-threshold.why.${w}`)])
      expect(WORDS[k], k).toBeTypeOf('string');
  });
});
