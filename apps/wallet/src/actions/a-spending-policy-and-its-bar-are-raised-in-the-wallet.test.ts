import { readFileSync } from 'node:fs';

import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { signingPublicKeyOf } from 'vaults-core/core/crypto.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import type { SealedCompanyRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import type * as MayFileHereModule from 'vaults-web-shared/may-file-here.js';
import type * as SeatsLeavingHereModule from 'vaults-web-shared/seats-leaving-here.js';
import type * as SpendingPolicyHereModule from 'vaults-web-shared/spending-policy-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import type * as VaultInfoHereModule from 'vaults-web-shared/vault-info-here.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aCompanyOfThreeSeats } from './a-company-of-three-seats.test-support.js';
import {
  ACCOUNT,
  aChainServing,
  aStepContext,
  HELD,
  intent as asked,
  refusedAs,
  WORDS
} from './a-company-reach.test-support.js';
import { type StepContext, StepRefused, type Words } from './definition.js';
import { throughTheGate } from './step-views.test-support.js';
import type * as UpkeepModule from './upkeep.js';

/**
 * A spending policy, and the approvals any policy change needs, are raised from the wallet and carried out by a step
 * of their own; the shared code and the check of who may file are stood in here, and what each is handed is pinned.
 */

type PolicyRaised = Parameters<typeof SpendingPolicyHereModule.setSpendingPolicyOnDevice>;
type PolicyAsked = Parameters<typeof SpendingPolicyHereModule.approveSpendingPolicyOnDevice>;
type BarAsked = Parameters<typeof SpendingPolicyHereModule.setPolicyBarOnDevice>;
type ReadAsked = Parameters<typeof SpendingPolicyHereModule.policyReadHere>;
type PolicyRead = Awaited<ReturnType<typeof SpendingPolicyHereModule.policyReadHere>>;
type Input = Partial<PolicyRaised[1] & PolicyAsked[1] & BarAsked[1] & ReadAsked[1]>;
const t = vi.hoisted(() => ({
  onDevice: [] as { kind: string; doors: PolicyRaised[0]; input: Input }[],
  chain: {} as Record<string, RoundOnChain>,
  read: null as null | PolicyRead,
  called: [] as string[],
  events: [] as string[],
  mayFile: [] as { key: string; kind: string }[],
  refusal: null as null | { why: string; says: string },
  raised: 'waiting-for-approvals',
  named: { state: 'named', name: 'Payroll' } as unknown
}));
vi.mock('vaults-web-shared/vault-info-here.js', async (real) => ({
  ...(await real<typeof VaultInfoHereModule>()),
  vaultInfoHere: async () => t.named
}));
const CHAIN_ID = 'dd'.repeat(32);
vi.mock('vaults-web-shared/seats-leaving-here.js', async (real) => ({
  ...(await real<typeof SeatsLeavingHereModule>()),
  seatsUnderARaisedRemovalHere: async () => new Set<string>()
}));
vi.mock('vaults-web-shared/may-file-here.js', async (real) => ({
  ...(await real<typeof MayFileHereModule>()),
  mayFileHere: async (read: () => Promise<unknown>, key: string, kind: string) => {
    await read();
    t.mayFile.push({ key, kind });
    t.events.push('may-file');
    return t.refusal;
  }
}));
vi.mock('vaults-web-shared/spending-policy-here.js', async (real) => {
  const actual = await real<typeof SpendingPolicyHereModule>();
  /* The shared code: a raise files the proposal with the raiser's approval; a carrying out closes it. */
  const governed = (kind: string, doors: PolicyRaised[0], input: Input) => {
    t.onDevice.push({ kind, doors, input });
    t.events.push(kind);
    const round = { id: 'prp_1', chainId: CHAIN_ID, status: 'open' };
    if (input.carryOnly) return { state: 'done', round };
    t.chain[CHAIN_ID] = { held: 'open', approvals: 1, needed: 2, raisedAt: 1, ...t.chain[CHAIN_ID] };
    return { state: t.raised, round };
  };
  return {
    ...actual,
    policyReadHere: async (...[doors, input]: ReadAsked) => {
      t.onDevice.push({ kind: 'read', doors, input });
      t.events.push('read');
      return t.read;
    },
    setSpendingPolicyOnDevice: async (...[doors, input]: PolicyRaised) => governed('set-spending-policy', doors, input),
    approveSpendingPolicyOnDevice: async (...[doors, input]: PolicyAsked) => governed('spending-policy', doors, input),
    setPolicyBarOnDevice: async (...[doors, input]: BarAsked) => governed('policy-bar', doors, input)
  };
});
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof UpkeepModule>();
  return {
    ...actual,
    upkeepSteps: (company: { reach: (c: unknown) => Promise<unknown>; renew: () => void }) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: unknown) => {
          t.events.push('upkeep');
          await company.reach(c);
          company.renew();
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: unknown) => {
          t.events.push('anchor');
          await company.reach(c);
        }
      }
    })
  };
});

const { setPolicyAction } = await import('./set-policy.js');

const LABEL = drawCompanyLabel();
const PAYROLL = 'ab'.repeat(32);
const SIGNING = '01'.repeat(32);
const BASE = { record: 'acc_1', company: LABEL, account: ACCOUNT };
const POLICY = {
  vault: PAYROLL,
  called: 'Payroll',
  token: TEST_TOKEN,
  bands: '100:1,500:2,900:2,1000:3',
  periodLimit: '1000',
  periodStart: '0',
  periodLength: '2592000'
};
const TERMS = {
  bands: [
    { ceiling: '100', approvals: '1' },
    { ceiling: '500', approvals: '2' },
    { ceiling: '900', approvals: '2' },
    { ceiling: '1000', approvals: '3' }
  ],
  periodLimit: '1000',
  periodStart: '0',
  periodLength: '2592000'
};
const intent = (name: 'set-spending-policy' | 'set-policy-bar', fields: Readonly<Record<string, string>>): ActIntent =>
  asked(name, { ...BASE, ...fields });

let company: { approvals: number; policyBar: number | null; seatBar: number };
const reachOf = (ctx: StepContext) =>
  aCompanyOfThreeSeats({
    label: LABEL,
    vault: PAYROLL,
    called: t.called,
    bars: () => company,
    rounds: () => t.chain,
    handOver: throughTheGate(ctx)
  });
const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  const ctx = aStepContext({
    intent: i,
    steps: 5,
    keys: { accounts: {} },
    call: async (method, path) => {
      t.called.push(`${method} ${path}`);
      return { status: 404, body: {} };
    },
    tell: (x) => {
      told.push(x);
    },
    confirm: async () => {
      throw new Error('raising a policy asks for no second Confirm');
    },
    /* Carrying the change out is its approval's, whose word on what it moves is pinned beside that approval. */
    movesWhoHolds: () => undefined
  });
  return { ctx, told };
};
const reach = () => ({
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  pause: async () => undefined,
  reachFor: async (ctx: StepContext) => reachOf(ctx),
  assets: registryWithTestPrivateForms()
});
const run = async (act: 'set-spending-policy' | 'set-policy-bar', i: ActIntent, ctx: StepContext): Promise<void> => {
  for (const step of setPolicyAction(reach(), act).steps(i)) await step.run(ctx);
};
const refusalOf = async (p: Promise<unknown>): Promise<string> => (await refusedAs(p)).words.key;
const handed = (kind: string) => t.onDevice.filter((c) => c.kind === kind);

beforeEach(() => {
  t.onDevice.length = 0;
  t.called.length = 0;
  t.events.length = 0;
  t.mayFile.length = 0;
  t.refusal = null;
  t.raised = 'waiting-for-approvals';
  t.chain = {};
  t.read = standIn<PolicyRead>({
    chainId: CHAIN_ID,
    commitment: 'c5'.repeat(32),
    opening: { terms: TERMS, blinding: 'b5'.repeat(32) },
    asset: TEST_TOKEN
  });
  company = { approvals: 2, policyBar: null, seatBar: 2 };
});

describe('A SPENDING POLICY IS RAISED FROM THE WALLET', () => {
  it("a raise filed from an admin's seat stops before the carrying out, and its own step carries it out once the chain counts two", async () => {
    t.chain = { [CHAIN_ID]: { held: 'open', approvals: 2, needed: 2, raisedAt: 1 } };
    t.raised = 'ready-to-carry';
    const i = intent('set-spending-policy', POLICY);
    const { ctx, told } = ctxOf(i);
    await run('set-spending-policy', i, ctx);
    /* RED WHEN: the page's policy is raised with other terms, another vault or currency, or carried out in the same call that raises it. */
    expect(handed('set-spending-policy').map((c) => c.input)).toEqual([
      expect.objectContaining({
        vault: PAYROLL,
        asset: TEST_TOKEN,
        terms: TERMS,
        stopBeforeCarry: true,
        before: expect.any(Function)
      })
    ]);
    /* RED WHEN: the raise is checked for who may set a policy with another seat's key or against another kind of record, or after it is filed. */
    expect(t.mayFile[0]).toEqual({ key: signingPublicKeyOf(SIGNING), kind: 'spending-policy' });
    expect(t.events.slice(0, 3)).toEqual(['upkeep', 'may-file', 'set-spending-policy']);
    /* RED WHEN: the raise is handed a door that files no policy, so the policy's record is never written and the raise cannot open. */
    await expect(
      handed('set-spending-policy')[0]!.doors.records!.spendingPolicies!.file(standIn<SealedCompanyRecord>({}))
    ).rejects.not.toThrow(/files no spending policy/u);
    /* RED WHEN: the policy is carried out with terms the wallet did not read back from the company's records, or before the chain counts its bar. */
    expect(handed('read').map((c) => c.input)).toEqual([
      expect.objectContaining({ proposal: 'prp_1', vault: PAYROLL, among: [TEST_TOKEN] })
    ]);
    expect(
      handed('spending-policy').map((c) => [c.input.proposal, c.input.approveOnly, c.input.carryOnly, c.input.terms])
    ).toEqual([['prp_1', CHAIN_ID, true, TERMS]]);
    /* RED WHEN: the page is told the policy was carried out without the approvals the chain showed, or never told the proposal's name. */
    expect(told[0]).toEqual({ state: 'ready-to-carry', proposal: 'prp_1', approvals: 2, needed: 2 });
    expect(told).toContainEqual({ state: 'carried-out', approvals: 2, needed: 2 });
    expect(t.events.at(-1)).toBe('anchor');
  });

  it('one approval of two waits: nothing is carried out and the page is told where it stands', async () => {
    const i = intent('set-spending-policy', POLICY);
    const { ctx, told } = ctxOf(i);
    await run('set-spending-policy', i, ctx);
    /* RED WHEN: a policy is carried out with fewer approvals than the seat bar the chain asks for. */
    expect(handed('spending-policy')).toEqual([]);
    expect(told).toContainEqual({ state: 'waiting-for-approvals', approvals: 1, needed: 2 });
  });

  it("an approver's seat is refused before anything is filed or raised, in words that say the wallet will not", async () => {
    t.refusal = { why: 'role', says: 'whatever the shared check says' };
    const i = intent('set-spending-policy', POLICY);
    /* RED WHEN: a seat whose role does not set spending policies files or raises one. */
    expect(await refusalOf(run('set-spending-policy', i, ctxOf(i).ctx))).toBe(
      'act.set-spending-policy.why.may-not-set'
    );
    expect(handed('set-spending-policy')).toEqual([]);
    /* RED WHEN: the refusal says only some role may set policies, rather than what this wallet will not do. */
    expect(WORDS['act.set-spending-policy.why.may-not-set']).toMatch(/^Your wallet will not set a spending policy/u);
    expect(WORDS['act.set-spending-policy.why.may-not-set']).not.toMatch(/admin/iu);
  });

  it('who may set a policy is asked again before each send, so a seat whose role changed meanwhile sends nothing', async () => {
    const i = intent('set-spending-policy', POLICY);
    await run('set-spending-policy', i, ctxOf(i).ctx);
    const before = handed('set-spending-policy')[0]!.input.before!;
    t.refusal = { why: 'not-believed', says: 'not believed' };
    /* RED WHEN: who may set a policy is read once at the start, so a change made meanwhile is sent. */
    await expect(before()).rejects.toThrow(StepRefused);
  });

  it("a vault the company's account has not adopted is refused before anything is filed, with words naming what adopts it", async () => {
    const OTHER = 'ef'.repeat(32);
    const i = intent('set-spending-policy', { ...POLICY, vault: OTHER });
    /* RED WHEN: a policy is filed and raised for a vault the chain would never carry it out on. */
    expect(await refusalOf(run('set-spending-policy', i, ctxOf(i).ctx))).toBe(
      'act.set-spending-policy.why.not-adopted'
    );
    expect(handed('set-spending-policy')).toEqual([]);
    expect(WORDS['act.set-spending-policy.why.not-adopted']).toMatch(/adoption proposal .* approved and carried out/u);
  });

  it('a refusal of the seat made again after the policy is filed, or after the proposal is handed over, says what stands', async () => {
    const i = intent('set-spending-policy', POLICY);
    await run('set-spending-policy', i, ctxOf(i).ctx);
    const raised = handed('set-spending-policy')[0]!;
    const before = raised.input.before!;
    t.refusal = { why: 'role', says: 'no longer' };
    const keyOf = async (): Promise<string> => refusalOf(before());
    /* RED WHEN: a refusal made after the policy's record may be filed says nothing was filed. */
    expect(await keyOf()).toBe('act.set-spending-policy.why.may-not-set-after-filing');
    await Promise.allSettled([
      raised.doors.handOver.toChain?.('RAISE', { kind: 'account-call', contract: ACCOUNT, circuit: 'propose' })
    ]);
    /* RED WHEN: a refusal made after the proposal was handed over to be sent says nothing was sent. */
    expect(await keyOf()).toBe('act.set-spending-policy.why.may-not-set-after-sending');
    expect(WORDS['act.set-spending-policy.why.may-not-set-after-sending']).toMatch(
      /may already stand on the network with your approval/u
    );
    expect(WORDS['act.set-spending-policy.why.may-not-set-after-filing']).not.toMatch(/Nothing was filed/u);
  });

  it("a policy the page names wrongly is refused before the passkey, with the act's own words", async () => {
    const check = (fields: Record<string, string>) =>
      setPolicyAction(reach(), 'set-spending-policy').check(intent('set-spending-policy', fields), HELD);
    expect(await check(POLICY)).toBeNull();
    /* RED WHEN: a policy of three bands, of no period, for no vault, or in a currency this wallet does not know is passed on to be raised. */
    for (const [fields, key] of [
      [{ ...POLICY, bands: '100:1,500:2,900:2' }, 'not-a-policy'],
      [{ ...POLICY, periodLength: '0' }, 'not-a-policy'],
      [{ ...POLICY, vault: 'zz' }, 'not-a-policy'],
      [{ ...POLICY, bands: '100:1,500:0,900:2,1000:3' }, 'not-a-policy'],
      [{ ...POLICY, token: '0f'.repeat(32) }, 'not-a-known-currency']
    ] as const)
      expect((await check(fields))?.key, JSON.stringify(fields)).toBe(`act.set-spending-policy.why.${key}`);
  });

  it("a vault the company's records call otherwise than the page is confirmed by its own name before anything is sent", async () => {
    t.named = { state: 'named', name: 'Savings' };
    const i = intent('set-spending-policy', POLICY);
    const confirmed: unknown[] = [];
    const ctx = {
      ...ctxOf(i).ctx,
      confirm: async (lines: readonly Words[]) => {
        confirmed.push(lines, t.events.includes('upkeep'));
      }
    };
    await run('set-spending-policy', i, ctx).finally(() => {
      t.named = { state: 'named', name: 'Payroll' };
    });
    /* RED WHEN: a page that calls one vault by another's name has a policy set on it unasked, or asks once the upkeep began. */
    expect(confirmed).toEqual([[{ key: 'act.vault.confirm.named', values: { name: 'Savings' } }], false]);
  });

  it("before the passkey the window shows the policy in the currency's own units and that the period starts again", async () => {
    const shown = await setPolicyAction(reach(), 'set-spending-policy').shown(intent('set-spending-policy', POLICY));
    /* RED WHEN: the person is asked to raise a policy whose ceilings are shown in the currency's smallest unit, or with no word that its period's total starts again. */
    expect(shown).toContainEqual({
      key: 'act.approve-policy.shown.band',
      values: { n: 4, ceiling: '10.00', symbol: 'tPAY', approvals: '3' },
      from: 'page'
    });
    expect(shown.map((l) => l.key)).toContain('act.approve-policy.shown.period-starts-again');
    expect(shown).toContainEqual({
      key: 'act.set-spending-policy.shown.policy',
      values: { token: 'tPAY' },
      from: 'page'
    });
    /* RED WHEN: the vault is named by its address, or not at all. */
    expect(shown).toContainEqual({
      key: 'act.vault.shown.called-checked',
      values: { name: 'Payroll' },
      from: 'page'
    });
    expect(JSON.stringify(shown)).not.toContain(PAYROLL);
  });
});

describe('THE APPROVALS ANY POLICY CHANGE NEEDS ARE RAISED FROM THE WALLET', () => {
  it('any seat raises a new bar, stopped before the carrying out, with no check of its role', async () => {
    t.chain = { [CHAIN_ID]: { held: 'open', approvals: 2, needed: 2, raisedAt: 1 } };
    t.raised = 'ready-to-carry';
    const i = intent('set-policy-bar', { bar: '2' });
    const { ctx, told } = ctxOf(i);
    await run('set-policy-bar', i, ctx);
    /* RED WHEN: a bar is raised for another number, or carried out in the same call that raises it. */
    expect(
      handed('policy-bar').map((c) => [c.input.newBar, c.input.seated, c.input.stopBeforeCarry, c.input.carryOnly])
    ).toEqual([
      [2, 3, true, undefined],
      [2, 3, undefined, true]
    ]);
    /* RED WHEN: a bar is refused by the seat's role, though any seat may file a proposal. */
    expect(t.mayFile).toEqual([]);
    expect(told).toContainEqual({ state: 'carried-out', approvals: 2, needed: 2 });
  });

  it('a bar above the seats the chain holds is refused before anything is sent', async () => {
    const i = intent('set-policy-bar', { bar: '4' });
    /* RED WHEN: a bar no number of signers could ever reach is raised. */
    expect(await refusalOf(run('set-policy-bar', i, ctxOf(i).ctx))).toBe('act.set-policy-bar.why.too-many');
    expect(handed('policy-bar')).toEqual([]);
    expect(
      (await setPolicyAction(reach(), 'set-policy-bar').check(intent('set-policy-bar', { bar: '0' }), HELD))?.key
    ).toBe('act.set-policy-bar.why.not-a-bar');
  });
});

describe('THE WINDOW SAYS WHAT THE NETWORK WRITES AND SHOWS, AND ONLY WHAT IT DOES', () => {
  it('each raise says what anyone can see on the network and what stays hidden', async () => {
    for (const [act, fields] of [
      ['set-spending-policy', POLICY],
      ['set-policy-bar', { bar: '2' }]
    ] as const) {
      const shown = await setPolicyAction(reach(), act).shown(intent(act, fields));
      /* RED WHEN: a change of policy is raised with no word of what the network makes public about it. */
      expect(shown, act).toContainEqual({ key: `act.${act}.shown.public`, from: 'action' });
    }
    expect(WORDS['act.set-spending-policy.shown.public']).toMatch(
      /this vault has a spending policy, the commitment to it.*bands, its limit and its period stay hidden/u
    );
    expect(WORDS['act.set-policy-bar.shown.public']).toMatch(
      /number of approvals any change to a spending policy needs/u
    );
  });

  it("the lines about the bar say it rises only when the policy's highest band is above it, and a carried approval writes the change", () => {
    /* RED WHEN: the window says carrying a policy out always raises the approvals, though the network raises them only when its highest band is higher. */
    expect(WORDS['act.approve-policy.shown.raises-the-seat-bar']).toMatch(
      /^If its highest band, \{approvals\}, is above .*otherwise it changes neither/u
    );
    expect(WORDS['act.approve-policy.shown.bar-below-a-band']).toMatch(
      /raises it again only when that policy's highest band is above it/u
    );
    /* RED WHEN: an approval that carries the change out is said to write nothing. */
    expect(WORDS['act.approve-policy.shown.approve']).toMatch(
      /the network writes it: for a spending policy, a sealed fingerprint of it, the mark that the vault has a policy/u
    );
    expect(WORDS['act.approve-policy.shown.approve']).not.toMatch(/raises nothing and writes no record/u);
    /* RED WHEN: the raise is said always to file a new record, though a version with the same terms already filed is used as it is. */
    expect(WORDS['act.set-spending-policy.shown.raise']).toMatch(
      /unless a version with exactly these terms, sealed to the same signers and readers, is already filed/u
    );
  });
});

describe('THE TWO ACTS ARE REGISTERED, ASK ONLY FOR THEIR CALLS, AND SAY ONLY WORDS THE WALLET HOLDS', () => {
  it('both are acts of the wallet, every call is one their shape lists, and every word is written', async () => {
    vi.stubGlobal('window', { location: { hostname: 'localhost', origin: 'http://localhost' } });
    const { ACTIONS } = await import('./registry.js').finally(() => vi.unstubAllGlobals());
    /* RED WHEN: a page asks for a raise the wallet has no act for. */
    expect(typeof ACTIONS['set-spending-policy'].steps).toBe('function');
    expect(typeof ACTIONS['set-policy-bar'].steps).toBe('function');
    const i = intent('set-spending-policy', POLICY);
    await run('set-spending-policy', i, ctxOf(i).ctx);
    /* RED WHEN: the act asks the page for a call its shape does not list. */
    for (const c of t.called)
      expect(routeOf(intentShapeOf('set-spending-policy')!, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
    expect(
      routeOf(intentShapeOf('set-spending-policy')!, 'PUT', '/api/accounts/acc_1/records/spending-policy/ab/2')
    ).not.toBeNull();
    const source = readFileSync(new URL('./set-policy.ts', import.meta.url), 'utf8');
    const whys = [...source.matchAll(/why\('([a-z-]+)'/gu)].map((m) => m[1]!);
    const seat = [
      'no-saved-keys',
      'no-seat',
      'seat-not-held',
      'not-on-chain',
      'roster-not-opened',
      'not-a-company',
      'refused',
      'not-raised',
      'may-be-sent'
    ];
    for (const act of ['set-spending-policy', 'set-policy-bar'] as const) {
      const def = setPolicyAction(reach(), act);
      const fields = act === 'set-policy-bar' ? { bar: '2' } : POLICY;
      const keys: string[] = [
        def.headline,
        ...def.checks.map((c: Words) => c.key),
        ...def.steps(intent(act, fields)).map((s) => s.title.key),
        ...(await def.shown(intent(act, fields))).map((l) => l.key),
        ...seat.map((w) => `act.${act}.why.${w}`)
      ];
      /* RED WHEN: the wallet says a word its language file does not hold. */
      for (const k of keys.filter((key) => !key.startsWith('act.upkeep.'))) expect(WORDS[k], k).toBeTypeOf('string');
    }
    for (const w of whys)
      expect(WORDS[`act.set-spending-policy.why.${w}`] ?? WORDS[`act.set-policy-bar.why.${w}`], w).toBeTypeOf('string');
  }, 60_000);
});
