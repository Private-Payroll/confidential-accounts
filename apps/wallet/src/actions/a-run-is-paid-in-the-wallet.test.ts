/* An approved payroll run is paid in the wallet, in one window, from its own reads, through the one payment path: the path
 * and what it reads are stood in for, and what is pinned is what the wallet decides before anything is sent. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import type { PayrollRound } from 'vaults-core/core/account.js';
import type { LedgerForm } from 'vaults-core/core/assets.js';
import type { Hex } from 'vaults-core/core/crypto.js';
import { PUBLIC_PAYMENT_SAYS } from 'vaults-core/core/movement.js';
import type { Employee, PayrollRun, RunLeg } from 'vaults-core/core/types.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import type { PrivatePaymentOrderOnTheWire } from 'vaults-core/midnight/private-payment-wire.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { refusedBeforeSending, refusedForItsProof, ServiceNotReached } from 'vaults-web-shared/hand-over.js';
import { openerFrom } from 'vaults-web-shared/in-flight-on-this-device.js';
import type * as LegPaid from 'vaults-web-shared/leg-paid-here.js';
import type * as PaymentsMade from 'vaults-web-shared/payments-made-here.js';
import type * as Rounds from 'vaults-web-shared/payroll-rounds-here.js';
import { NOT_ENOUGH_APPROVALS } from 'vaults-web-shared/proposal-approved-on-device.js';
import type * as RoundOpened from 'vaults-web-shared/round-opened-here.js';
import type * as RunRebuilt from 'vaults-web-shared/run-rebuilt-here.js';
import { aOneSeatDirectory } from 'vaults-web-shared/testing/a-companys-records-read-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { paymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import type * as VaultPaymentSettledModule from 'vaults-web-shared/vault-payment-settled.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aStepContext,
  HELD,
  intent as anIntent,
  judgesServing,
  refusedAs,
  setFirst,
  WORDS
} from './a-company-reach.test-support.js';
import type { StepContext } from './definition.js';
import type { RaiseRunReach } from './raise-run.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { viewOverItsApi } from './step-views.test-support.js';
import type * as Upkeep from './upkeep.js';

type PaidWith = Parameters<typeof LegPaid.payAnApprovedLeg>;
const t = vi.hoisted(() => ({
  calls: [] as string[],
  settles: null as Error | null,
  paid: [] as { doors: PaidWith[0]; leg: PaidWith[1] }[],
  payAnswer: null as null | ((doors: PaidWith[0]) => Promise<LegPaid.LegPaid>),
  order: null as PrivatePaymentOrderOnTheWire | null,
  run: null as PayrollRun | null,
  unreached: false,
  rounds: [] as PayrollRound[],
  opened: null as Awaited<ReturnType<typeof RoundOpened.openTheRoundHere>> | null,
  standing: { held: 'open', approvals: 2, needed: 2, raisedAt: 1, approvedHere: true } as RoundOnChain,
  held: [] as string[]
}));
vi.mock('vaults-web-shared/leg-paid-here.js', async (real) => ({
  ...(await real<typeof LegPaid>()),
  payAnApprovedLeg: async (...[doors, leg]: PaidWith): Promise<LegPaid.LegPaid> => {
    t.calls.push('pay');
    t.paid.push({ doors, leg });
    if (t.payAnswer !== null) return t.payAnswer(doors);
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
vi.mock('vaults-web-shared/vault-payment-settled.js', async (real) => ({
  ...(await real<typeof VaultPaymentSettledModule>()),
  settlePaymentInFlight: async (_doors: unknown, vault: string) => {
    t.calls.push(`settle ${vault}`);
    if (t.settles !== null) throw t.settles;
    return { state: 'none' as const };
  }
}));
vi.mock('vaults-web-shared/payments-made-here.js', async (real) => ({
  ...(await real<typeof PaymentsMade>()),
  legToPayHere: async (...a: Parameters<typeof PaymentsMade.legToPayHere>) => {
    const [, , runId, , , which, retry] = a;
    t.calls.push(`made ${runId} ${JSON.stringify(which)} ${retry ?? 'leg'}`);
    return { order: setFirst(t.order, 'the order'), proposalId: retry ?? 'prp_leg' };
  }
}));
vi.mock('vaults-web-shared/run-rebuilt-here.js', async (real) => ({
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
vi.mock('vaults-web-shared/payroll-rounds-here.js', async (real) => ({
  ...(await real<typeof Rounds>()),
  payrollRoundsHere: () => {
    if (t.unreached) throw new ServiceNotReached("the company's service could not be reached", true);
    return t.rounds;
  }
}));
vi.mock('vaults-web-shared/round-opened-here.js', async (real) => ({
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
const { KEYS_NOT_FETCHED, KEYS_NOT_HELD, KEYS_NOT_THIS_BUILDS } = await import('../lib/failure-text.js');
const { LegNotPayable, LegStopped } = await import('vaults-web-shared/leg-paid-here.js');
const { ActionStopped } = await import('./action-run-shapes.js');
const { PaymentLandedUnrecorded, PaymentNotYetSeen, PaymentRefusedOnChain, PaymentStillInFlight } =
  await import('vaults-web-shared/vault-payment-in-flight.js');
const { RunNotChargedHere } = await import('vaults-web-shared/run-charged-here.js');
const { NotProvedHere } = await import('vaults-web-shared/payment-proved-where-chosen.js');
const { StepOvertaken } = await import('vaults-web-shared/vault-step-out-refused.js');
const { PublicPaymentNotYetSeen } = await import('vaults-web-shared/vault-public-payout.js');
const { pureCircuits: P } = await import('vaults-contracts/account');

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
const reach: RaiseRunReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => NOW_MS,
  pause: async () => undefined,
  reachFor: async () => reachOf(),
  assets: registryWithTestPrivateForms(),
  network: 'undeployed',
  waitMs: 3,
  everyMs: 1
};
const action = (r: RaiseRunReach = reach) => payRunAction(r);
/* How each step of the last run said it ended. */
const ended: string[] = [];
const run = async (i: ActIntent, r: RaiseRunReach = reach) => {
  const { ctx, told } = ctxWith(i);
  ended.length = 0;
  for (const s of action(r).steps(i)) ended.push((await s.run(ctx)) ?? 'done');
  return told;
};
const stopped = async (
  i: ActIntent,
  r: RaiseRunReach = reach
): Promise<{
  key: string;
  values: Readonly<Record<string, string | number>> | undefined;
  told: Record<string, string | number>;
}> => {
  const { ctx, told } = ctxWith(i);
  const refused = await refusedAs(
    (async () => {
      for (const s of action(r).steps(i)) await s.run(ctx);
    })()
  );
  return { key: refused.words.key, values: refused.words.values, told };
};
const firstPaid = () => setFirst(t.paid[0] ?? null, 'a leg paid');

beforeEach(() => {
  t.calls = [];
  t.paid = [];
  t.payAnswer = null;
  t.settles = null;
  t.run = RAISED();
  t.unreached = false;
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
    for (const k of ['proposal', 'run', 'list-employees', 'period', 'payees', 'total'])
      expect(keys, k).toContainEqual([`act.pay-run.shown.${k}`, 'page']);
    expect(keys).toContainEqual(['act.vault.shown.not-called', 'page']);
    for (const k of ['private', 'matched', 'pay', 'merge', 'again', 'nothing-else'])
      expect(keys, k).toContainEqual([`act.pay-run.shown.${k}`, 'action']);
    expect(WORDS['act.pay-run.shown.pay']).not.toMatch(/merg/u);
    /* RED WHEN: a press with the box ticked says nothing of it before the passkey, or one without it says it was. */
    expect(keys).not.toContainEqual(['act.prove-here.shown', 'page']);
    expect((await action().shown(intent({ provedOn: 'device' }))).map((l) => l.key)).toContain('act.prove-here.shown');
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
      'stopped-no-key',
      'stopped-unseen'
    ];
    for (const k of [
      ...keys.map(([key]) => key),
      'act.pay-run.shown.list-vendors',
      'act.pay-run.shown.total-raw',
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
    const { leg } = firstPaid();
    expect(leg).toMatchObject({ runId: 'run_1', accountId: 'acc_1', which: { asset: TEST_TOKEN, form: 'shielded' } });
    expect(leg.retry).toBeUndefined();
    /* RED WHEN: the leg is paid from records read anywhere but the one door. */
    expect(typeof leg.records.payments.read).toBe('function');
    expect(told).toMatchObject({ state: 'paid', paid: 2, owed: 0, charge: 'charged', approvals: 2, needed: 2 });
  });

  it('pays a public leg by the same path', async () => {
    t.run = RAISED(PUBLIC_LEG, 'unshielded');
    t.rounds = [roundOf('prp_leg', 'unshielded')];
    t.order = ORDER({ form: 'unshielded' });
    const told = await run(intent({ form: 'public' }));
    const { leg } = firstPaid();
    /* RED WHEN: a public leg is paid as a private one. */
    expect(leg.which).toEqual({ asset: TEST_TOKEN, form: 'unshielded' });
    expect(told).toMatchObject({ state: 'paid' });
    /* RED WHEN: a run paid whole is listed as anything but done. */
    expect(new Set(ended)).toEqual(new Set(['done']));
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
    /* RED WHEN: a payment that waits for other signers is listed as done, or as not needed. */
    expect(ended).toContain('needs-approvals');
    expect(ended).not.toContain('not-needed');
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
    expect((await stopped(intent())).key).toBe('act.pay-run.why.window-closed');
    expect(t.calls).not.toContain('pay');
  });

  it('our service giving no answer is said so, never as a run this wallet cannot pay', async () => {
    t.unreached = true;
    /* RED WHEN: a service that is down has the person told that the run itself is wrong. */
    expect((await stopped(intent())).key).toBe('act.reach.why.service-unreached');
    expect(t.calls).not.toContain('pay');
  });

  it('a run the chain closed by paying it is told as paid, never as one to raise again', async () => {
    for (const closedBy of [['recordPaymentFromVault'], ['recordBatchFromVault', 'recordPaymentFromVault']]) {
      t.standing = { held: 'closed', approvals: 2, closedBy };
      /* RED WHEN: a fully paid run pressed again is told that nothing was paid, which invites paying everyone twice. */
      expect(await run(intent())).toMatchObject({ state: 'already-paid', owed: 0 });
      /* RED WHEN: the last payment kept of a run whose window closed as it landed is left kept, so its vault is never retired. */
      expect(t.calls).toContain(`settle ${VAULT}`);
      t.calls.length = 0;
    }
    expect(t.calls).not.toContain('pay');
  });

  it('a run another window paid while this one was getting ready is told as paid, or as on its way while this browser still holds the payment', async () => {
    const nothingToCharge = async (): Promise<LegPaid.LegPaid> => {
      throw new RunNotChargedHere('the chain holds no open proposal for this run, so there is nothing to charge');
    };
    t.payAnswer = async () => {
      t.standing = { held: 'closed', approvals: 2, closedBy: ['recordPaymentFromVault'] };
      return nothingToCharge();
    };
    /* RED WHEN: a run the account shows paid is told as one that was not charged and so not paid. */
    expect(await run(intent())).toMatchObject({ state: 'already-paid', owed: 0 });
    expect(t.calls).toContain(`settle ${VAULT}`);
    t.standing = { held: 'open', approvals: 2, needed: 2, raisedAt: 1, approvedHere: true };
    t.payAnswer = nothingToCharge;
    const chainId = OPENED(VAULT).chainId;
    const holding = async (proposal: string): Promise<RaiseRunReach> => {
      const r = reachOf();
      await paymentsInFlight(r.onDevice, openerFrom(r.companyKey)).claim(VAULT, {
        spent: { nonce: '01'.repeat(32) as Hex, token: '02'.repeat(32) as Hex, value: '1' },
        amount: '1',
        change: null,
        recordedAt: NOW_MS,
        pays: { proposal, leaf: '03'.repeat(32) as Hex }
      });
      return { ...reach, reachFor: async () => r };
    };
    t.settles = new PaymentStillInFlight(VAULT as Hex, NOW_MS + 60_000);
    /* RED WHEN: a payment of this run this browser still holds on its way is not what the person is told of. */
    expect((await stopped(intent(), await holding(chainId))).key).toBe('act.pay-run.why.payment-on-its-way');
    /* RED WHEN: another run's payment is told as this one's. */
    expect((await stopped(intent(), await holding('ee'.repeat(32)))).key).toBe('act.pay-run.why.not-charged');
    t.settles = null;
  });

  it('a run closed in a way that does not say whether it was paid is told so, and never as unpaid', async () => {
    for (const closedBy of [[], ['cancel', 'recordPaymentFromVault'], ['notOneThisWalletKnows']]) {
      t.standing = { held: 'closed', approvals: 2, closedBy };
      /* RED WHEN: a close nobody can read is told as a withdrawal, an ended window or a payment. */
      expect((await stopped(intent())).key, closedBy.join()).toBe('act.pay-run.why.closed');
    }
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
    expect(t.calls).toContain(`settle ${VAULT}`);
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

  describe('at a press that sent nothing, on a run that paid two of its five people earlier', () => {
    const stopsFor = (cause: unknown): void => {
      t.payAnswer = async () => {
        throw new LegStopped({ paid: [], sentNotNamed: [], alreadyPaid: [0, 1], steps: [], payees: 5 }, cause);
      };
    };

    it.each([
      ['a vault now short of money', new LegNotPayable('This vault holds 10 and 90 is owed.'), 'stopped'],
      ['a key that is not there', new Error(`${KEYS_NOT_HELD}. (the detail)`), 'stopped-no-key'],
      ['a payment not seen yet', new PaymentNotYetSeen(VAULT, 'the wallet stopped waiting'), 'stopped-unseen']
    ])('says how many the run paid, for %s', async (_what, cause, key) => {
      stopsFor(cause);
      const s = await stopped(intent());
      /* RED WHEN: a run that paid two people is told as one that paid nobody, so somebody pays them by hand as well. */
      expect(s.key).toBe(`act.pay-run.why.${key}`);
      expect(s.values).toMatchObject({ paid: 2, payees: 5 });
      const unseen = key === 'stopped-unseen' ? 1 : 0;
      expect(s.told).toMatchObject({ state: 'partly-paid', paid: 2, unseen, owed: 3 - unseen, charge: 'none' });
    });

    it('is told as waiting for approvals, stopped by the person, or paid meanwhile, where it is so', async () => {
      stopsFor(Object.assign(new Error(NOT_ENOUGH_APPROVALS), { isCompactError: true }));
      /* RED WHEN: a run short of an approval is told to pay again at once. */
      expect(await run(intent())).toMatchObject({ state: 'awaiting-approvals' });
      stopsFor(new ActionStopped('stopped'));
      /* RED WHEN: a person who pressed Stop is told that the run failed. */
      await expect(run(intent())).rejects.toBeInstanceOf(ActionStopped);
      stopsFor(new RunNotChargedHere('there is nothing to charge'));
      const { payAnswer } = t;
      t.payAnswer = async (...a) => {
        t.standing = { held: 'closed', approvals: 2, closedBy: ['recordPaymentFromVault'] };
        return payAnswer!(...a);
      };
      expect(await run(intent())).toMatchObject({ state: 'already-paid', owed: 0 });
    });
  });

  it('says of this press alone that it paid nobody, and leaves what was paid before standing', () => {
    for (const why of ['not-payable', 'not-paid'])
      /* RED WHEN: words written for a first press deny what an earlier one paid. */
      expect(WORDS[`act.pay-run.why.${why}`]).toMatch(/now.*Anyone this run paid before stays paid/u);
    for (const act of ['pay-run', 'one-off-payment'])
      expect(WORDS[`act.${act}.why.not-charged`]).toMatch(/^No charge was sent now/u);
  });

  it('a stop for want of a key never says to pay again now, since every press would stop at the same place', async () => {
    for (const words of [KEYS_NOT_FETCHED, KEYS_NOT_HELD, KEYS_NOT_THIS_BUILDS]) {
      t.payAnswer = async () => {
        throw new LegStopped(
          { paid: [0], sentNotNamed: [], alreadyPaid: [], steps: [], payees: 2 },
          new Error(`${words}. (the detail)`)
        );
      };
      const s = await stopped(intent());
      /* RED WHEN: a person is told to press again and again at a host that has no key to prove with. */
      expect(s.key, words).toBe('act.pay-run.why.stopped-no-key');
      expect(s.values).toMatchObject({ paid: 1, payees: 2 });
    }
    expect(WORDS['act.pay-run.why.stopped-no-key']).not.toMatch(/Pay the run again:/u);
  });

  it('a stop while a payment may still be landing says to wait and look again before paying, and counts that payment as not yet seen, not owed', async () => {
    const causes = [
      () => new PaymentNotYetSeen(VAULT, 'the wallet stopped waiting'),
      () => new PublicPaymentNotYetSeen(VAULT),
      () => new PaymentStillInFlight(VAULT, NOW_MS + 60_000),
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
      throw new PaymentNotYetSeen(VAULT, 'gone');
    };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.payment-not-seen');
    t.payAnswer = async () => {
      throw new NotProvedHere({ service: 'https://prover.acme.example', why: 'answered-otherwise' });
    };
    const unproved = await stopped(intent());
    expect(unproved.key).toBe('act.pay-run.why.not-proved');
    expect(unproved.values!['says']).toMatch(/was sent the payment and answered without a proof/u);
    t.payAnswer = async () => {
      throw new Error('the vault holds too little. Nothing was sent.');
    };
    expect((await stopped(intent())).key).toBe('act.pay-run.why.not-paid');
  });

  it('a payment handed over and then refused by the chain, or overtaken by another step, is told as not paid', async () => {
    const sending = { ...reach, reachFor: async () => ({ ...reachOf(), handOver: theWalletSends(() => undefined) }) };
    const badProof = refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid')));
    for (const over of [new PaymentRefusedOnChain(VAULT, 'r1'), new StepOvertaken(VAULT, 'this payment'), badProof]) {
      t.payAnswer = async (doors) => {
        await doors.handOver.toChain!('AAAA', { kind: 'account-call', contract: VAULT, circuit: 'payPrivately' }).catch(
          () => undefined
        );
        throw over;
      };
      const s = await stopped(intent(), sending);
      /* RED WHEN: a payment the chain says is over is told as one that may still be on its way, so nobody pays it again. */
      expect(s.key, over.name).toBe('act.pay-run.why.not-paid');
      expect(over.message, over.name).toContain(String(s.values!['says']));
    }
  });
});

describe('EVERY CALL THE PAYMENT MAKES IS ONE ITS ENTRY LISTS', () => {
  it('lists its reads, and no payment or merge, which this wallet sends itself', () => {
    const shape = intentShapeOf('pay-run')!;
    /* RED WHEN: the page can be asked to send a payment or a merge, or a read is counted as a send. */
    for (const p of [
      `/api/accounts/acc_1/vaults/${VAULT}/payout`,
      `/api/accounts/acc_1/vaults/${VAULT}/merge`,
      `/api/accounts/acc_1/vaults/${VAULT}/public-payout`
    ]) {
      expect(routeOf(shape, 'POST', p), p).toBeNull();
    }
    for (const [m, p] of [
      ['GET', '/api/accounts/acc_1/runs'],
      ['GET', `/api/accounts/acc_1/vaults/${VAULT}/records/pool`],
      ['POST', '/api/accounts/acc_1/proposals/prp_1/standing']
    ] as const) {
      expect(routeOf(shape, m, p), `${m} ${p}`).not.toBeNull();
    }
  });
});
