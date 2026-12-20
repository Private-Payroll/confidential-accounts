/* An approved payroll run is paid in the wallet, in one window, from its own reads, through the one payment path: the path
 * and what it reads are stood in for, and what is pinned is what the wallet decides before anything is sent. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RoundOnChain } from '../../../../packages/web-shared/src/account-calls-read.js';
import type * as LegPaid from '../../../../packages/web-shared/src/leg-paid-here.js';
import type * as PaymentsMade from '../../../../packages/web-shared/src/payments-made-here.js';
import type * as Rounds from '../../../../packages/web-shared/src/payroll-rounds-here.js';
import type * as RoundOpened from '../../../../packages/web-shared/src/round-opened-here.js';
import type { ChargeInFlight } from '../../../../packages/web-shared/src/run-charged-here.js';
import type * as RunRebuilt from '../../../../packages/web-shared/src/run-rebuilt-here.js';
import { inFlightInMemory } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { PaymentInFlight } from '../../../../packages/web-shared/src/vault-payment-in-flight.js';
import type { PayrollRound } from '../../../../src/core/account.js';
import type { LedgerForm } from '../../../../src/core/assets.js';
import { PUBLIC_PAYMENT_SAYS } from '../../../../src/core/movement.js';
import type { Employee, PayrollRun, RunLeg } from '../../../../src/core/types.js';
import type { PrivatePaymentOrderOnTheWire } from '../../../../src/midnight/private-payment-wire.js';
import { aOneSeatDirectory } from '../../../../src/testing/a-companys-records-read-here.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from '../../../../src/testing/assets.js';
import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aStepContext,
  HELD,
  intent as anIntent,
  judgesServing,
  nothingElse,
  refusedAs,
  setFirst,
  WORDS
} from './a-company-reach.test-support.js';
import type { StepContext } from './definition.js';
import type { PayRunReach } from './pay-run.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { viewOverItsApi } from './step-views.test-support.js';
import type * as Upkeep from './upkeep.js';

type PaidWith = Parameters<typeof LegPaid.payAnApprovedLeg>;
const t = vi.hoisted(() => ({
  calls: [] as string[],
  paid: [] as { doors: PaidWith[0]; leg: PaidWith[1] }[],
  payAnswer: null as null | (() => Promise<LegPaid.LegPaid>),
  order: null as PrivatePaymentOrderOnTheWire | null,
  run: null as PayrollRun | null,
  rounds: [] as PayrollRound[],
  opened: null as Awaited<ReturnType<typeof RoundOpened.openTheRoundHere>> | null,
  standing: { held: 'open', approvals: 2, needed: 2, raisedAt: 1, approvedHere: true } as RoundOnChain,
  held: [] as string[]
}));
vi.mock('../../../../packages/web-shared/src/leg-paid-here.js', async (real) => ({
  ...(await real<typeof LegPaid>()),
  payAnApprovedLeg: async (...[doors, leg]: PaidWith): Promise<LegPaid.LegPaid> => {
    t.calls.push('pay');
    t.paid.push({ doors, leg });
    if (t.payAnswer !== null) return t.payAnswer();
    return {
      paid: [0, 1],
      sentNotNamed: [],
      alreadyPaid: [],
      steps: [
        { kind: 'charge', spentBefore: 0n },
        { kind: 'payment', index: 0, transactionHash: 'a1', seenAs: 'its-own-transaction' },
        { kind: 'payment', index: 1, transactionHash: 'a2', seenAs: 'its-own-transaction' }
      ]
    };
  }
}));
vi.mock('../../../../packages/web-shared/src/payments-made-here.js', async (real) => ({
  ...(await real<typeof PaymentsMade>()),
  legToPayHere: async (...a: Parameters<typeof PaymentsMade.legToPayHere>) => {
    const [, , runId, , , which, retry] = a;
    t.calls.push(`made ${runId} ${JSON.stringify(which)} ${retry ?? 'leg'}`);
    return { order: setFirst(t.order, 'the order'), proposalId: retry ?? 'prp_leg' };
  }
}));
vi.mock('../../../../packages/web-shared/src/run-rebuilt-here.js', async (real) => ({
  ...(await real<typeof RunRebuilt>()),
  keptRunHere: async (...a: Parameters<typeof RunRebuilt.keptRunHere>) => {
    const [, accountId, runId] = a;
    t.calls.push(`open ${runId}`);
    if (t.run === null) throw new Error("This company's records hold no payroll run by that name");
    const { id, period, status, payslips } = t.run;
    return {
      sealed: { id, accountId, period, status, payslips, keyEpoch: 0, sealed: { iv: '00', tag: '00', body: '00' } },
      run: t.run
    };
  }
}));
vi.mock('../../../../packages/web-shared/src/payroll-rounds-here.js', async (real) => ({
  ...(await real<typeof Rounds>()),
  payrollRoundsHere: () => t.rounds
}));
vi.mock('../../../../packages/web-shared/src/round-opened-here.js', async (real) => ({
  ...(await real<typeof RoundOpened>()),
  openTheRoundHere: async () => {
    t.calls.push('opened');
    return setFirst(t.opened, 'the opened round');
  }
}));
vi.mock('./upkeep.js', async (real) => {
  const actual = await real<typeof Upkeep>();
  return {
    ...actual,
    upkeepSteps: (...[company]: Parameters<typeof Upkeep.upkeepSteps>) => ({
      first: {
        title: { key: 'act.upkeep.step.first' },
        run: async (c: StepContext) => {
          t.calls.push('upkeep-first');
          await company.reach(c);
        }
      },
      last: {
        title: { key: 'act.upkeep.step.last' },
        run: async (c: StepContext) => {
          t.calls.push('upkeep-last');
          await company.reach(c);
        }
      }
    })
  };
});

const { payRunAction } = await import('./pay-run.js');
const { walletHoldsTheMergeKey } = await import('../chain/key-material.js');
const { LegStopped } = await import('../../../../packages/web-shared/src/leg-paid-here.js');
const { PaymentLandedUnrecorded, PaymentNotYetSeen, PaymentStillInFlight } =
  await import('../../../../packages/web-shared/src/vault-payment-in-flight.js');
const { PublicPaymentNotYetSeen } = await import('../../../../packages/web-shared/src/vault-public-payout.js');
const { pureCircuits: P } = await import('../../../../contracts/managed/contract/index.js');

const LABEL = drawCompanyLabel();
const VAULT = 'de'.repeat(32);
const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
const LEG: RunLeg = `${TEST_TOKEN}:shielded`;
const PUBLIC_LEG: RunLeg = `${TEST_TOKEN}:unshielded`;
const hexOf = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const DIGEST = '5d'.repeat(32);
const SALT = '5a'.repeat(32);
const OPENED = (vault: string): Awaited<ReturnType<typeof RoundOpened.openTheRoundHere>> => ({
  summary: 'Payroll 2027-01, 2 recipients',
  digest: DIGEST,
  vault,
  salt: SALT,
  chainId: hexOf(P.proposalIdOf(Buffer.from(DIGEST, 'hex'), Buffer.from(vault, 'hex'), Buffer.from(SALT, 'hex')))
});

const intent = (fields: Readonly<Record<string, string | undefined>> = {}): ActIntent =>
  anIntent('pay-run', {
    record: 'acc_1',
    company: LABEL,
    account: ACCOUNT,
    proposal: 'prp_leg',
    run: 'run_1',
    period: '2027-01',
    vault: VAULT,
    token: TEST_TOKEN,
    form: 'private',
    payees: '2',
    total: '300',
    ...fields
  });

const employee = (id: string, amount: bigint, form?: LedgerForm): Employee => ({
  id,
  name: `Person ${id}`,
  wrappingPublicKey: null,
  asset: TEST_TOKEN,
  amount,
  ...(form === undefined ? {} : { form })
});
const RAISED = (leg = LEG, form?: LedgerForm): PayrollRun => ({
  id: 'run_1',
  accountId: 'acc_1',
  period: '2027-01',
  status: 'proposed',
  totals: {},
  payslips: [],
  employees: [employee('e1', 100n, form), employee('e2', 200n, form)],
  proposalIds: { [leg]: 'prp_leg' },
  payout: {
    [leg]: {
      root: '9a'.repeat(32),
      payees: 2n,
      leaves: [],
      facts: [],
      runId: `run_1:${leg}`,
      payKeyEpoch: 0,
      vault: VAULT,
      opensAt: BigInt(NOW - 60),
      closesAt: BigInt(NOW + 86_400),
      retries: [
        {
          originalIndices: [1],
          root: '9b'.repeat(32),
          payees: 1n,
          vault: VAULT,
          opensAt: BigInt(NOW - 60),
          closesAt: BigInt(NOW + 86_400),
          payKeyEpoch: 0,
          leaves: [],
          proposalId: 'prp_retry',
          proposedBy: 's1',
          at: 'now'
        }
      ]
    }
  }
});
const ORDER = (
  over: Partial<PrivatePaymentOrderOnTheWire> = {},
  paid: boolean[] = [false, false]
): PrivatePaymentOrderOnTheWire => ({
  asset: TEST_TOKEN,
  form: 'shielded',
  symbol: 'T',
  vault: VAULT,
  proposal: OPENED(VAULT).chainId,
  salt: SALT,
  root: '9a'.repeat(32),
  payees: String(paid.length),
  opensAt: String(NOW - 60),
  closesAt: String(NOW + 86_400),
  payments: paid.map((p, i) => ({
    index: i,
    kind: 'shielded',
    payee: 'ab'.repeat(32),
    token: TEST_TOKEN,
    leaf: `${i}d`.padEnd(64, '0'),
    amount: '100',
    blinding: '00'.repeat(32),
    nonce: '00'.repeat(32),
    path: [],
    paid: p
  })),
  ...over
});
const roundOf = (id = 'prp_leg', form: LedgerForm = 'shielded'): PayrollRound => ({
  id,
  runId: 'run_1',
  asset: TEST_TOKEN,
  form,
  status: 'open',
  chainId: OPENED(VAULT).chainId
});

const ctxWith = (i: ActIntent) => {
  const told: Record<string, string | number> = {};
  const ctx = aStepContext({
    intent: i,
    steps: 5,
    keys: pinnedIn({ accounts: {} }, LABEL, ACCOUNT),
    tell: (o) => {
      Object.assign(told, o);
    }
  });
  return { ctx, told };
};
const reachOf = () =>
  viewOverItsApi(
    aCompanyReachServing({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: SEAT,
      leaf: 'aa'.repeat(32),
      companyKey: '11'.repeat(32),
      api: async (path: string) =>
        path.endsWith('/standing') ? { id: 'prp_leg', chainId: OPENED(VAULT).chainId, status: 'open' } : [],
      send: async () => ({ status: 200, body: {} }),
      holders: async () => ({
        ...holdersAdopting([VAULT]),
        seats: ['aa'.repeat(32)],
        vaultThresholds: [{ vault: VAULT, threshold: 2 }],
        account: ACCOUNT
      }),
      judges: judgesServing({
        directoryHereFor: () => async () => {
          const one = await aOneSeatDirectory('acc_1', 's1', '00'.repeat(32));
          return { ...one, dir: { ...one.dir, seats: [] } };
        },
        /* Every filing believed, and no seat's leaf read: what the wallet decides here does not rest on them. */
        filingJudgeFor: () => async () => () => null,
        leavesFor: () => async () => []
      }),
      companyKeys: aCompanyKeyHere(),
      roster: async () => ({ ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL), notBelieved: [], refused: [] }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) => Object.fromEntries(chainIds.map((id) => [id, t.standing]))
      }),
      chain: aChainServing({
        indexer: { indexerUri: 'https://indexer.wallet.example', indexerWsUri: 'wss://indexer.wallet.example' },
        callState: async () => ({ blockHash: 'b'.repeat(64), accountState: 'AS', parameters: 'PP' }),
        /* The account's record of payments, as the wallet's own indexer reads it: the entries it holds. */
        payments: async () => (entries: readonly string[]) => ({
          payKeyCommitments: [],
          payKeyLinks: [],
          payKeyWraps: [],
          held: entries.filter((e) => t.held.includes(e)),
          heldBefore: [],
          openRounds: [],
          entries: entries.length
        }),
        roles: async () => []
      })
    })
  );
const reach: PayRunReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => NOW_MS,
  pause: async () => undefined,
  secrets: () => ({
    keep: nothingElse('keeping a vault secret'),
    held: nothingElse('reading a vault secret'),
    drop: nothingElse('dropping a vault secret')
  }),
  reachFor: async () => reachOf(),
  assets: registryWithTestPrivateForms(),
  network: 'undeployed',
  waitMs: 3,
  everyMs: 1,
  kept: () => ({ payments: inFlightInMemory<PaymentInFlight>(), charges: inFlightInMemory<ChargeInFlight>() }),
  mergesProvedHere: async () => true
};
const action = (r: PayRunReach = reach) => payRunAction(r);
const run = async (i: ActIntent, r: PayRunReach = reach) => {
  const { ctx, told } = ctxWith(i);
  for (const s of action(r).steps(i)) {
    if (s.notNeeded?.(told)) continue;
    await s.run(ctx);
  }
  return told;
};
const stopped = async (
  i: ActIntent
): Promise<{
  key: string;
  values: Readonly<Record<string, string | number>> | undefined;
  told: Record<string, string | number>;
}> => {
  const { ctx, told } = ctxWith(i);
  const refused = await refusedAs(
    (async () => {
      for (const s of action().steps(i)) await s.run(ctx);
    })()
  );
  return { key: refused.words.key, values: refused.words.values, told };
};
const firstPaid = () => setFirst(t.paid[0] ?? null, 'a leg paid');

beforeEach(() => {
  t.calls = [];
  t.paid = [];
  t.payAnswer = null;
  t.run = RAISED();
  t.rounds = [roundOf()];
  t.opened = OPENED(VAULT);
  t.order = ORDER();
  t.held = [];
  t.standing = { held: 'open', approvals: 2, needed: 2, raisedAt: 1, approvedHere: true };
});

describe('THE WINDOW SHOWS THE RUN AS THE PAGE GAVE IT, AND WHAT ITS FORM MAKES PUBLIC, BEFORE THE PASSKEY', () => {
  it("names the page's words as the page's, says a public run puts every address and amount on the record, and holds every word it uses", async () => {
    const keys = (await action().shown(intent())).map((l): [string, string] => [l.key, l.from]);
    /* RED WHEN: the proposal, month, people, total or vault is shown as something the wallet read itself. */
    for (const k of ['proposal', 'run', 'list-employees', 'period', 'payees', 'total', 'vault'])
      expect(keys, k).toContainEqual([`act.pay-run.shown.${k}`, 'page']);
    for (const k of ['private', 'matched', 'pay', 'merge', 'again', 'nothing-else'])
      expect(keys, k).toContainEqual([`act.pay-run.shown.${k}`, 'action']);
    /* RED WHEN: a wallet that cannot prove a merge promises one before the passkey. */
    const unmerged = (await action({ ...reach, mergesProvedHere: async () => false }).shown(intent())).map(
      (l) => l.key
    );
    expect(unmerged).toContain('act.pay-run.shown.no-merge');
    expect(unmerged).not.toContain('act.pay-run.shown.merge');
    expect(WORDS['act.pay-run.shown.pay']).not.toMatch(/merg/u);
    const publicly = (await action().shown(intent({ form: 'public' }))).map((l) => l.key);
    /* RED WHEN: a run paid publicly is shown without saying the addresses and amounts go on a record anyone can read. */
    expect(publicly).toContain('act.pay-run.shown.public');
    expect(publicly).not.toContain('act.pay-run.shown.private');
    expect(WORDS['act.pay-run.shown.public']).toContain(PUBLIC_PAYMENT_SAYS);
    /* RED WHEN: the private line says the network shows nothing: it shows how many were paid from the vault for the run. */
    expect(WORDS['act.pay-run.shown.private']).toMatch(/count how many payments the vault has made/u);
    expect(WORDS['act.pay-run.shown.private']).not.toMatch(/against this run/u);
    expect(WORDS['act.pay-run.shown.public']).toMatch(/the amount and the currency/u);
    const why = [
      'not-a-company',
      'no-saved-keys',
      'no-seat',
      'seat-not-held',
      'not-on-chain',
      'roster-not-opened',
      'not-a-run',
      'not-as-shown',
      'not-raised',
      'withdrawn',
      'closed',
      'not-open-yet',
      'window-closed',
      'not-payable',
      'charge-not-seen',
      'not-charged',
      'payment-not-seen',
      'payment-not-recorded',
      'payment-on-its-way',
      'payment-not-as-built',
      'not-paid',
      'may-be-sent',
      'stopped',
      'stopped-unseen'
    ];
    for (const k of [
      ...keys.map(([key]) => key),
      'act.pay-run.shown.list-vendors',
      'act.pay-run.shown.total-raw',
      'act.pay-run.shown.no-merge',
      'act.pay-run.headline',
      ...action().checks.map((c) => c.key),
      ...['seat', 'check', 'pay'].map((s) => `act.pay-run.step.${s}`),
      ...why.map((w) => `act.pay-run.why.${w}`)
    ]) {
      if (k.startsWith('act.upkeep.')) continue;
      expect(WORDS[k], k).toBeTruthy();
    }
  });

  it('refuses at the check a request that names no company, no proposal, or no run it can read', async () => {
    expect(await action().check(intent({ record: undefined }), HELD)).toMatchObject({
      key: 'act.pay-run.why.not-a-company'
    });
    expect(await action().check(intent({ proposal: undefined }), HELD)).toMatchObject({
      key: 'act.pay-run.why.not-a-run'
    });
    expect(await action().check(intent({ form: 'neither' }), HELD)).toMatchObject({
      key: 'act.pay-run.why.not-a-run'
    });
    expect(await action().check(intent(), HELD)).toBeNull();
  });
});

describe('AN APPROVED RUN IS PAID THROUGH THE ONE PAYMENT PATH', () => {
  it("pays the private leg the page shows, from the one records door and this wallet's own payment doors, and tells what it paid", async () => {
    const told = await run(intent());
    /* RED WHEN: an approved run cannot be paid in the wallet, or is paid without its proposal opened and checked first. */
    expect(t.calls.filter((c) => c !== 'upkeep-first' && c !== 'upkeep-last')).toEqual([
      'open run_1',
      'opened',
      'open run_1',
      `made run_1 {"asset":"${TEST_TOKEN}","form":"shielded"} leg`,
      'pay'
    ]);
    const { doors, leg } = firstPaid();
    expect(leg).toMatchObject({ runId: 'run_1', accountId: 'acc_1', which: { asset: TEST_TOKEN, form: 'shielded' } });
    expect(leg.retry).toBeUndefined();
    /* RED WHEN: the leg is paid from records read anywhere but the one door, or without the merge check and the paid read. */
    expect(typeof leg.records.payments.read).toBe('function');
    expect(typeof doors.paidYet).toBe('function');
    expect(await doors.mergesProvedHere?.()).toBe(true);
    expect(typeof doors.service.merge).toBe('function');
    expect(told).toMatchObject({ state: 'paid', paid: 2, owed: 0, charge: 'charged', approvals: 2, needed: 2 });
  });

  it('pays a public leg, asking the chain the wallet reads whether each payment is recorded', async () => {
    t.run = RAISED(PUBLIC_LEG, 'unshielded');
    t.rounds = [roundOf('prp_leg', 'unshielded')];
    t.order = ORDER({ form: 'unshielded' });
    const told = await run(intent({ form: 'public' }));
    const { doors, leg } = firstPaid();
    expect(leg.which).toEqual({ asset: TEST_TOKEN, form: 'unshielded' });
    /* RED WHEN: a public payment is asked about by anything but the account's own record of payments, read here. */
    const payment = setFirst(t.order, 'the order').payments[0]!;
    expect(await doors.paidYet(payment)).toBe(false);
    t.held = [hexOf(P.paidMovementOf(Buffer.from(payment.leaf, 'hex')))];
    expect(await doors.paidYet(payment)).toBe(true);
    expect(told).toMatchObject({ state: 'paid' });
  });

  it('pays a retry raised on the leg as the retry, not the leg', async () => {
    t.rounds = [roundOf('prp_retry')];
    t.order = ORDER({}, [false]);
    await run(intent({ proposal: 'prp_retry', payees: '1', total: '200' }));
    /* RED WHEN: a retry is paid as its leg, so the people already paid on the leg are planned again. */
    expect(firstPaid().leg.retry).toBe('prp_retry');
  });
});

describe('NOTHING IS SENT UNTIL THE RUN IS THE ONE SHOWN, AT ITS BAR AND INSIDE ITS WINDOW', () => {
  it('a run short of its approvals is told as waiting for them, and nothing is made or paid', async () => {
    t.standing = { ...t.standing, approvals: 1 };
    const told = await run(intent());
    /* RED WHEN: a run under its bar is charged or paid - the payout build meets "not enough approvals yet" after a journal line. */
    expect(t.calls.filter((c) => c === 'pay' || c.startsWith('made'))).toEqual([]);
    expect(told).toMatchObject({ state: 'awaiting-approvals', approvals: 1, needed: 2 });
  });

  it('a run that is not the one shown, or whose proposal pays from another vault, is refused, and nothing is paid', async () => {
    expect((await stopped(intent({ total: '299' }))).key).toBe('act.pay-run.why.not-as-shown');
    t.opened = OPENED('ef'.repeat(32));
    t.rounds = [{ ...roundOf(), chainId: OPENED('ef'.repeat(32)).chainId }];
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-as-shown');
    t.rounds = [];
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-a-run');
    expect(t.calls).not.toContain('pay');
  });

  it('a proposal never raised, withdrawn or closed is refused by name, and nothing is paid', async () => {
    t.standing = { held: 'never', approvals: 0 };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-raised');
    t.standing = { held: 'closed', approvals: 0, closedBy: ['cancel'] };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.withdrawn');
    t.standing = { held: 'closed', approvals: 0, closedBy: ['closeDeadProposal'] };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.closed');
    expect(t.calls).not.toContain('pay');
  });

  it('a window not yet open, or closed, is refused before anything is charged or paid', async () => {
    t.order = ORDER({ opensAt: String(NOW + 60) });
    /* RED WHEN: a run is charged before its window opens - the charge refused on the chain after a fee. */
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-open-yet');
    t.order = ORDER({ closesAt: String(NOW) });
    /* RED WHEN: a run whose window closed is charged to its period, which then counts money that can never be paid. */
    expect((await stopped(intent())).key).toBe('act.pay-run.why.window-closed');
    expect(t.calls).not.toContain('pay');
  });

  it('a run the chain records as paid to everyone is told as already paid, and nothing is sent', async () => {
    t.order = ORDER({}, [true, true]);
    const told = await run(intent());
    expect(t.calls).not.toContain('pay');
    expect(told).toMatchObject({ state: 'already-paid', paid: 0, owed: 0 });
  });
});

describe('A RUN THAT STOPS PART WAY SAYS WHO WAS PAID, AND PAYING AGAIN PAYS ONLY WHO IS STILL OWED', () => {
  it('tells the page how many were paid and how many are owed, and refuses in words that say to pay again', async () => {
    t.payAnswer = async () => {
      throw new LegStopped(
        {
          paid: [0],
          sentNotNamed: [],
          alreadyPaid: [],
          steps: [{ kind: 'payment', index: 0, transactionHash: 'a1', seenAs: 'its-own-transaction' }],
          payees: 2
        },
        new Error('the vault holds too little for the next person. Nothing was sent.')
      );
    };
    const s = await stopped(intent());
    /* RED WHEN: a stop part way is told as nothing paid, or as everything paid, so the page offers the wrong next press. */
    expect(s.key).toBe('act.pay-run.why.stopped');
    expect(s.values).toMatchObject({ paid: 1, payees: 2 });
    expect(String(s.values!['says'])).toMatch(/holds too little/u);
    expect(s.told).toMatchObject({ state: 'partly-paid', paid: 1, unseen: 0, owed: 1, charge: 'none' });
    expect(WORDS['act.pay-run.why.stopped']).toMatch(/only the people still owed/u);
  });

  it('a stop while a payment may still be landing says to wait and look again before paying, and counts that payment as not yet seen, not owed', async () => {
    const causes = [
      () => new PaymentNotYetSeen(VAULT, 'o', 'the wallet stopped waiting'),
      () => new PublicPaymentNotYetSeen(VAULT, 'u1'),
      () => new PaymentStillInFlight(VAULT, 'o', NOW_MS + 60_000),
      () => new PaymentLandedUnrecorded(VAULT, 'cc'.repeat(32), 'the record was not filed')
    ];
    for (const cause of causes) {
      t.payAnswer = async () => {
        throw new LegStopped(
          {
            paid: [],
            sentNotNamed: [],
            alreadyPaid: [],
            steps: [{ kind: 'charge', spentBefore: 0n }],
            payees: 2
          },
          cause()
        );
      };
      const s = await stopped(intent());
      /* RED WHEN: a payment that may still land is told "pay the run again" and counted owed, so the page offers to pay it now. */
      expect(s.key, cause().name).toBe('act.pay-run.why.stopped-unseen');
      expect(s.told, cause().name).toMatchObject({
        state: 'partly-paid',
        paid: 0,
        unseen: 1,
        owed: 1,
        charge: 'charged'
      });
    }
    expect(WORDS['act.pay-run.why.stopped-unseen']).toMatch(/Do not pay the run again yet/u);
  });

  it("a stop before anything was sent is told in its step's own words", async () => {
    t.payAnswer = async () => {
      throw new PaymentNotYetSeen(VAULT, 'o', 'gone');
    };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.payment-not-seen');
    t.payAnswer = async () => {
      throw new Error('the vault holds too little. Nothing was sent.');
    };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-paid');
  });
});

describe('A MERGE IS PROVED HERE ONLY WITH THE KEY THIS WALLET PINS', () => {
  it("answers yes only when the wallet's own manifest pins the merge's prover and circuit", async () => {
    const serving =
      (artefacts: Record<string, unknown>): typeof fetch =>
      async () =>
        new Response(JSON.stringify({ artefacts }));
    const offline: typeof fetch = async () => {
      throw new Error('offline');
    };
    expect(await walletHoldsTheMergeKey(serving({ 'vault/mergeNotes.prover': {}, 'vault/mergeNotes.bzkir': {} }))).toBe(
      true
    );
    /* RED WHEN: a wallet that holds only the merge's verifier is believed able to prove one, so a run is charged and then stops. */
    expect(await walletHoldsTheMergeKey(serving({ 'vault/mergeNotes.verifier': {} }))).toBe(false);
    expect(await walletHoldsTheMergeKey(offline)).toBe(false);
  });

  it('is the default the payment doors are given when the wallet is not told', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (u: string) => {
      fetched.push(u);
      return new Response(JSON.stringify({ artefacts: {} }));
    });
    try {
      const { mergesProvedHere: _toldNothing, ...notTold } = reach;
      await run(intent(), notTold);
      expect(await firstPaid().doors.mergesProvedHere?.()).toBe(false);
      expect(fetched).toEqual(['/keys/manifest.json']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('EVERY CALL THE PAYMENT MAKES IS ONE ITS ENTRY LISTS', () => {
  it('lists the charge, the payments and the merge as sends, and the reads as not', () => {
    const shape = intentShapeOf('pay-run')!;
    /* RED WHEN: a payment, a merge or the charge is not counted as a send, or a read is. */
    for (const p of [
      '/api/accounts/acc_1/proposals/prp_1/charge',
      `/api/accounts/acc_1/vaults/${VAULT}/payout`,
      `/api/accounts/acc_1/vaults/${VAULT}/merge`,
      `/api/accounts/acc_1/vaults/${VAULT}/public-payout`
    ]) {
      expect(routeOf(shape, 'POST', p)?.sends, p).toBe(true);
    }
    for (const [m, p] of [
      ['GET', '/api/accounts/acc_1/runs'],
      ['GET', `/api/accounts/acc_1/vaults/${VAULT}/records/pool`],
      ['POST', '/api/accounts/acc_1/proposals/prp_1/standing']
    ] as const) {
      expect(routeOf(shape, m, p), `${m} ${p}`).not.toBeNull();
      expect(routeOf(shape, m, p)!.sends, `${m} ${p}`).toBeUndefined();
    }
  });
});
