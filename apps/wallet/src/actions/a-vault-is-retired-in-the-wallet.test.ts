import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import type { HandOver } from 'vaults-web-shared/hand-over.js';
import { depositsInFlight } from 'vaults-web-shared/private-deposit-in-flight.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { paymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import type * as VaultRetireRoundModule from 'vaults-web-shared/vault-retire-round.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aCompanyOfThreeSeats } from './a-company-of-three-seats.test-support.js';
import {
  ACCOUNT,
  aChainServing,
  anApprovalReach,
  aStepContext,
  intent as asked,
  refusedAs,
  WORDS
} from './a-company-reach.test-support.js';
import type { ApproveProposalReach } from './approve-proposal.js';
import type { StepContext, Words } from './definition.js';
import type { MovingSend } from './step-views.js';
import type * as UpkeepModule from './upkeep.js';
import type * as VaultDoorsHereModule from './vault-doors-here.js';

/**
 * A vault's retire is raised from the wallet's own act, and approved and carried out through the one approval; the
 * shared retire round is stood in here, so what the wallet hands it and makes of its answers is read exactly.
 */

type Round = typeof VaultRetireRoundModule;
type RetireDoors = Parameters<Round['retireRaisedHere']>[0];
type RetireNamed = Parameters<Round['carryRetireHere']>[1];
type RetireFound = Awaited<ReturnType<Round['retireFoundHere']>>;
type GivesUp = Awaited<ReturnType<Round['retireGivesUpHere']>>;
type Carried = Awaited<ReturnType<Round['carryRetireHere']>>;
/* The approvals the company asks: each round the stood-in raise leaves is read against them. */
let company: { approvals: number; vaultThresholds: { vault: string; threshold: number }[] };
const t = vi.hoisted(() => ({
  /* The key this seat's wallet seals what it keeps on its way under. */
  wrapping: '1a'.repeat(32),
  shared: [] as { act: string; named: RetireNamed | string }[],
  chain: {} as Record<string, RoundOnChain>,
  raised: null as null | Error,
  carried: { state: 'carried-out', said: null } as Carried,
  givesUp: { money: { notes: 'holds', public: 'unread' }, openRuns: 2 } as GivesUp,
  confirmed: [] as (readonly Words[])[],
  called: [] as string[],
  handOver: { path: 'chain' } as HandOver,
  raisedHanded: false
}));
const CHAIN_ID = 'dd'.repeat(32);
vi.mock('vaults-web-shared/vault-retire-round.js', async (real) => {
  const actual = await real<Round>();
  const found = (named: { proposal: string }): RetireFound =>
    standIn<RetireFound>({ rec: { id: named.proposal }, round: { chainId: CHAIN_ID }, onChain: t.chain[CHAIN_ID]! });
  return {
    ...actual,
    retireFoundHere: async (...[, named]: Parameters<Round['retireFoundHere']>) => {
      t.shared.push({ act: 'opened', named });
      return found(named);
    },
    retireRaisedHere: async (doors: RetireDoors, vault: string) => {
      t.shared.push({ act: 'raise', named: vault });
      if (t.raisedHanded)
        await doors.handOver?.toChain?.('RETIRE', { kind: 'vault-retire', contract: vault, circuit: 'retire' });
      if (t.raised !== null) throw t.raised;
      t.chain[CHAIN_ID] = { held: 'open', approvals: 1, needed: company.approvals, raisedAt: 1 };
      return { found: found({ proposal: 'prp_9' }), said: null };
    },
    approveRetireHere: async (...[, named]: Parameters<Round['carryRetireHere']>) => {
      t.shared.push({ act: 'approve', named });
      const standing = t.chain[CHAIN_ID]!;
      t.chain[CHAIN_ID] = { ...standing, approvals: standing.approvals + 1 };
      return 'approved';
    },
    carryRetireHere: async (...[, named]: Parameters<Round['carryRetireHere']>) => {
      t.shared.push({ act: 'carry', named });
      return t.carried;
    },
    retireGivesUpHere: async (_doors: unknown, vault: string) => {
      t.confirmed.push([{ key: `read ${vault}` }]);
      return t.givesUp;
    }
  };
});
vi.mock('./vault-doors-here.js', async (real) => ({
  ...(await real<typeof VaultDoorsHereModule>()),
  vaultDoorsFor: () => ({
    me: { wrappingSecret: t.wrapping },
    service: {},
    approvers: async () => ({}),
    handOver: t.handOver
  })
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof UpkeepModule>();
  return {
    ...actual,
    upkeepSteps: (reached: { reach: (c: unknown) => Promise<unknown>; renew: () => void }) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: StepContext) => {
          await reached.reach(c);
          /* RED WHEN: the person is asked after the upkeep wrote anything, which the runner refuses with no words. */
          const { callOf } = await import('./step-views.test-support.js');
          await callOf(c)('POST', '/api/accounts/acc_1/manifest/entries', '{}');
          reached.renew();
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: unknown) => {
          await reached.reach(c);
        }
      }
    })
  };
});

const { approveProposalAction } = await import('./approve-proposal.js');
const { retireDoorsFor, retireVaultAction, retireVaultKind } = await import('./retire-vault.js');
const { carriedCall } = await import('./holders-moved-here.js');
const { RetireRefused } = await import('vaults-web-shared/vault-retire-round.js');
const LABEL = drawCompanyLabel();
const PAYROLL = 'ab'.repeat(32);
const BASE = { record: 'acc_1', company: LABEL, account: ACCOUNT, proposal: 'prp_1', vault: PAYROLL };
const intent = (fields: Readonly<Record<string, string>>): ActIntent =>
  asked('approve-proposal', { ...BASE, ...fields });
const reachOf = () =>
  aCompanyOfThreeSeats({
    label: LABEL,
    vault: PAYROLL,
    called: t.called,
    bars: () => ({ ...company, seatBar: company.approvals }),
    rounds: () => t.chain,
    handOver: { path: 'chain' }
  });
const ctxOf = (i: ActIntent) => {
  const told: Record<string, unknown>[] = [];
  /* What the step said its send moves: the chain calls named, and the vaults left adopted from this one. */
  const moves: { chain: readonly string[]; vaults: readonly string[] }[] = [];
  const vaultsLeft = [PAYROLL, 'cd'.repeat(32)];
  const ctx = aStepContext({
    intent: i,
    steps: 5,
    keys: { accounts: {} },
    movesWhoHolds: (sends: readonly MovingSend[], move) => {
      moves.push({
        chain: sends.map((s) => `${s.circuit} ${s.contract}`),
        vaults: move(holdersAdopting(vaultsLeft)).adoptedVaults
      });
    },
    call: async (method, path) => {
      t.called.push(`${method} ${path}`);
      return { status: 200, body: {} };
    },
    tell: (x) => {
      told.push(x);
    },
    confirm: async (lines) => {
      t.confirmed.push(lines);
    }
  });
  return { ctx, told, moves };
};
const reach = (over: Partial<ApproveProposalReach> = {}): ApproveProposalReach =>
  anApprovalReach({
    chain: () => aChainServing({}),
    pause: async () => undefined,
    commitments: async () => MidnightCommitments,
    reachFor: async () => reachOf(),
    indexerHttp: 'https://indexer.example/api/v3/graphql',
    ...over
  });
const run = async (i: ActIntent, ctx: StepContext, r = reach()): Promise<void> => {
  for (const step of approveProposalAction(r).steps(i)) await step.run(ctx);
};
const acts = () => t.shared.map((c) => c.act);
/* Runs the act's own steps, and gives how each said it ended. */
const runAct = async (i: ActIntent, ctx: StepContext, r = reach()): Promise<Record<string, unknown>> => {
  const ends: Record<string, unknown> = {};
  for (const step of retireVaultAction(r).steps(i)) ends[step.title.key] = (await step.run(ctx)) ?? 'done';
  return ends;
};

beforeEach(() => {
  t.shared.length = 0;
  t.called.length = 0;
  t.raised = null;
  t.carried = { state: 'carried-out', said: null };
  t.confirmed.length = 0;
  t.chain = { [CHAIN_ID]: { held: 'open', approvals: 1, needed: 2, raisedAt: 1 } };
  company = { approvals: 2, vaultThresholds: [] };
  t.handOver = { path: 'chain' };
  t.raisedHanded = false;
});

describe("A VAULT'S RETIRE IN THE WALLET", () => {
  it("another signer's retire is approved through the one approval and carried out by a step of its own at the company's threshold", async () => {
    const i = intent({ kind: 'retire-vault' });
    const { ctx, told, moves } = ctxOf(i);
    await run(i, ctx);
    /* RED WHEN: a retire cannot be approved from the wallet, or nothing carries it out once the chain counts the company's threshold. */
    expect(acts()).toEqual(['opened', 'approve', 'carry']);
    /* A retire goes straight to the chain, never written through the view: the carry step declares nothing before it is sent. */
    expect(moves).toEqual([]);
    /* RED WHEN: carrying the retire out is not said to take the vault, and only it, out of the vaults the account adopts, on the retire's own chain call. */
    const carries = retireVaultKind(reach()).carries!(i, { id: 'prp_1', chainId: CHAIN_ID });
    expect(carriedCall(carries, 'c0')).toEqual({ circuit: 'retire', contract: PAYROLL });
    expect(carries.move(holdersAdopting([PAYROLL, 'cd'.repeat(32)])).adoptedVaults).toEqual(['cd'.repeat(32)]);
    /* RED WHEN: the retire approved or carried out is not the one the window showed. */
    for (const c of t.shared) expect(c.named).toEqual({ vault: PAYROLL, proposal: 'prp_1' });
    expect(told).toContainEqual({ state: 'carried-out', approvals: 2, needed: 2 });
    /* RED WHEN: the approver approves without being shown what the retire gives up, read by their own wallet for this vault. */
    expect(t.confirmed).toEqual([
      [{ key: `read ${PAYROLL}` }],
      [
        { key: 'act.retire-vault.confirm.private.holds' },
        { key: 'act.retire-vault.confirm.public.unread' },
        { key: 'act.retire-vault.confirm.runs', values: { runs: 2 } }
      ]
    ]);
    for (const lines of t.confirmed.slice(1)) for (const l of lines) expect(WORDS[l.key], l.key).toBeTypeOf('string');
  });

  it("raised from the wallet, its raiser's approval counted, it waits for the rest and sends nothing more", async () => {
    const i = intent({});
    const { ctx, told } = ctxOf(i);
    await runAct(i, ctx);
    /* RED WHEN: a retire short of the company's threshold is carried, or the raise is not the vault the window showed. */
    expect(acts()).toEqual(['raise']);
    expect(t.shared[0]!.named).toBe(PAYROLL);
    expect(told).toContainEqual({ state: 'waiting-for-approvals', approvals: 1, needed: 2 });
    /* RED WHEN: the raiser's approval is counted without the raiser being shown what the retire gives up; runs not read are said so. */
    t.givesUp = { money: { notes: 'none', public: 'none' }, openRuns: null };
    t.confirmed.length = 0;
    await runAct(i, ctxOf(i).ctx);
    expect(t.confirmed[1]).toEqual([
      { key: 'act.retire-vault.confirm.private.none' },
      { key: 'act.retire-vault.confirm.public.none' },
      { key: 'act.retire-vault.confirm.runs-unread' }
    ]);
  });

  it("raised where the raiser's approval meets the threshold, it is carried out in the same act under the record the raise found", async () => {
    company = { approvals: 1, vaultThresholds: [] };
    const i = intent({});
    const { ctx } = ctxOf(i);
    await runAct(i, ctx);
    /* RED WHEN: a retire already at its bar is left for another press, or carried under the name the page gave instead of the record raised. */
    expect(acts()).toEqual(['raise', 'carry']);
    expect(t.shared[1]!.named).toEqual({ vault: PAYROLL, proposal: 'prp_9' });
  });

  it('one another signer had raised is not said to be proposed, or approved, from here', async () => {
    const i = intent({});
    /* RED WHEN: a retire carried on with nothing sent is listed as this person's proposal, whose note counts it as their approval. */
    expect(await runAct(i, ctxOf(i).ctx)).toMatchObject({
      'act.retire-vault.step.raise': 'not-needed',
      'act.retire-vault.step.carry': 'needs-approvals'
    });
    t.raisedHanded = true;
    t.handOver = { path: 'chain', toChain: async () => undefined };
    expect(await runAct(i, ctxOf(i).ctx)).toMatchObject({ 'act.retire-vault.step.raise': 'done' });
  });

  it('a raise the retire round refuses is told in its own words, and as nothing sent', async () => {
    t.raised = new RetireRefused(
      'your wallet holds a deposit into this vault that it has not yet seen land or fail. Nothing was sent. Press Deposit on this vault again, which settles the one on its way first, then retire it.'
    );
    const i = intent({});
    const { ctx } = ctxOf(i);
    const e = await refusedAs(runAct(i, ctx));
    /* RED WHEN: a refusal before anything was sent is told as one that may have been sent, or loses what clears it. */
    expect(e.words).toMatchObject({
      key: 'act.retire-vault.why.not-raised',
      values: { says: expect.stringMatching(/Press Deposit on this vault again/u) }
    });
  });

  it('a refusal starts its sentence in capitals, and one that stopped after the retire was handed over says Press again once', async () => {
    const i = intent({});
    t.raised = new Error('the network did not answer. Press again in a minute.');
    t.raisedHanded = true;
    t.handOver = { path: 'chain', toChain: async () => undefined };
    const { ctx } = ctxOf(i);
    const e = await refusedAs(runAct(i, ctx));
    const said = e.words;
    /* RED WHEN: the words a person reads start in lower case, or tell them to press again twice. */
    expect(said.key).toBe('act.retire-vault.why.may-be-sent');
    expect(String(said.values?.['says'])).toBe('The network did not answer.');
    const shown = WORDS[said.key]!.replace('{says}', String(said.values?.['says']));
    expect(shown.match(/Press again/gu)).toHaveLength(1);
    expect(shown).toMatch(
      /^The retire stopped after it was handed over to be sent\. The network did not answer\. Press again/u
    );
  });
});

describe('THE DOORS A RETIRE ACTS THROUGH IN THE WALLET', () => {
  it('a retire handed over marks itself handed over, and only the circuits this wallet proves are said proved', async () => {
    const sentBy: string[] = [];
    t.handOver = {
      path: 'chain',
      toChain: async (_tx: string, call: { kind: string }) => {
        sentBy.push(call.kind);
      }
    };
    const handed: { over: boolean } = { over: false };
    const doors = retireDoorsFor(ctxOf(intent({})).ctx, reachOf(), reach(), handed);
    await doors.handOver!.toChain!('RETIRE', { kind: 'vault-retire', contract: PAYROLL, circuit: 'retire' });
    /* RED WHEN: sending the retire is not marked as handed over, so a later stop is told as nothing sent. */
    expect([sentBy, handed]).toEqual([['vault-retire'], { over: true }]);
    /* RED WHEN: the retire is told this wallet can send a call it holds no proving key for, as splitting a note is, or
     * that it cannot send one it can. */
    expect(['retire', 'deposit', 'splitNote'].map((c) => doors.proves!(c))).toEqual([true, true, false]);
  });

  it("the real retire, given the wallet's own doors, is not refused for want of a key, and sends nothing before it has read the chain", async () => {
    const real = await vi.importActual<Round>('vaults-web-shared/vault-retire-round.js');
    const sentBy: string[] = [];
    t.handOver = {
      path: 'chain',
      toChain: async (_tx: string, call: { kind: string }) => {
        sentBy.push(call.kind);
      }
    };
    const handed = { over: false };
    const doors = retireDoorsFor(ctxOf(intent({})).ctx, reachOf(), reach(), handed);
    /* RED WHEN: the wallet's doors stop saying it proves the retire, so it is refused as needing an update; or anything is
     * raised or sent before the chain is read, which this reach has no network for. */
    const stopped: unknown = await real.retireRaisedHere(doors, PAYROLL).then(
      () => null,
      (e: unknown) => e
    );
    expect(String(stopped)).not.toMatch(/needs an update first/u);
    expect([sentBy, handed.over, t.called]).toEqual([[], false, []]);
  });

  it('a retire reads the deposits and payments on their way from the store of the wallet that acts, whichever this window looks at', async () => {
    const r = reachOf();
    const { inFlight } = retireDoorsFor(ctxOf(intent({})).ctx, r, reach(), { over: false });
    expect([await inFlight!.deposits.get(PAYROLL), await inFlight!.payments.get(PAYROLL)]).toEqual([null, null]);
    const me = { wrappingSecret: t.wrapping };
    const coin = { nonce: '01'.repeat(32), token: '02'.repeat(32), value: '5' };
    const deposit = { coin, recordedAt: 0 };
    const payment = { spent: coin, amount: '5', change: null, recordedAt: 0 };
    await depositsInFlight(r.onDevice, me).claim(PAYROLL, deposit);
    await paymentsInFlight(r.onDevice, me).claim(PAYROLL, payment);
    /* RED WHEN: a retire looks in another store than its act's, finds nothing there, and retires a vault with money still on its way. */
    expect(await inFlight!.deposits.get(PAYROLL)).toMatchObject(deposit);
    expect(await inFlight!.payments.get(PAYROLL)).toMatchObject(payment);
  });
});
