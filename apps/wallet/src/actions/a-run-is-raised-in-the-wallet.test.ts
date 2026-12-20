/* A payroll run is raised in the wallet, in one window, from its own reads, and approved through the one approval: the
 * shared raise and approval are stood in for, and what is pinned is what the wallet hands them and what the draw files. */
import { type ActingChannel, readOutcome } from 'midnight-identity/profile/channel';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, type ActRequest, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTranslator } from '../../../../packages/ui/src/i18n/provider.js';
import type { RoundOnChain } from '../../../../packages/web-shared/src/account-calls-read.js';
import type { RoundOnThePage } from '../../../../packages/web-shared/src/governed-call-on-device.js';
import type * as Rounds from '../../../../packages/web-shared/src/payroll-rounds-here.js';
import type * as RunOnDevice from '../../../../packages/web-shared/src/payroll-run-on-device.js';
import type * as PeopleRead from '../../../../packages/web-shared/src/people-read-here.js';
import type * as Approved from '../../../../packages/web-shared/src/proposal-approved-on-device.js';
import type * as RecordEntered from '../../../../packages/web-shared/src/record-entered-here.js';
import type * as RoundOpened from '../../../../packages/web-shared/src/round-opened-here.js';
import type { ChargeInFlight } from '../../../../packages/web-shared/src/run-charged-here.js';
import type * as RunDrawn from '../../../../packages/web-shared/src/run-drawn-here.js';
import type * as RunRebuilt from '../../../../packages/web-shared/src/run-rebuilt-here.js';
import { inFlightInMemory } from '../../../../packages/web-shared/src/vault-operation.test-support.js';
import type { PaymentInFlight } from '../../../../packages/web-shared/src/vault-payment-in-flight.js';
import type { PayrollRound } from '../../../../src/core/account.js';
import { formatAmount } from '../../../../src/core/assets.js';
import { HEX64, newWrappingKeypair, signingPublicKeyOf } from '../../../../src/core/crypto.js';
import { PUBLIC_PAYMENT_SAYS } from '../../../../src/core/movement.js';
import type { Employee, PayrollRun, RosterEmployee, RunLeg } from '../../../../src/core/types.js';
import { refuseWhatTheVaultCannotPay, type VaultHoldings } from '../../../../src/core/vault-holdings.js';
import { MidnightCommitments } from '../../../../src/midnight/commitments.js';
import { emptyRegister } from '../../../../src/midnight/run-skips.js';
import { aOneSeatDirectory } from '../../../../src/testing/a-companys-records-read-here.js';
import { aPerson } from '../../../../src/testing/a-person.js';
import { aWorkerAnswering } from '../../../../src/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { holdersAdopting } from '../../../../src/testing/account-holders-adopting.js';
import { acmeAccountOf } from '../../../../src/testing/acme-account-of-signers.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from '../../../../src/testing/assets.js';
import { payeeFor } from '../../../../src/testing/payees.js';
import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  ASKER,
  aStepContext,
  HELD,
  intent as anIntent,
  judgesServing,
  nothingElse,
  refusedAs,
  setFirst,
  WORDS
} from './a-company-reach.test-support.js';
import type { ApproveProposalReach } from './approve-proposal.js';
import { type StepContext, StepRefused, type Words } from './definition.js';
import type { RaiseRunReach } from './raise-run.js';
import { handedInFor, marksInMemory, pinnedIn } from './seats-the-words-make.test-support.js';
import { viewOverItsApi } from './step-views.test-support.js';
import type * as Upkeep from './upkeep.js';

type RaisedWith = Parameters<typeof RunOnDevice.raiseRunOnDevice>;
type RetriedWith = Parameters<typeof RunOnDevice.raiseRetryOnDevice>;
type SentWith = Parameters<typeof RunOnDevice.sendRaiseFromDevice>;
type ResentWith = Parameters<typeof RunOnDevice.sendRetryFromDevice>;
type ApprovedWith = Parameters<typeof Approved.approveOnDevice>;
type DrawnWith = Parameters<typeof RunDrawn.runDrawnHere>;
type FiledWith = Parameters<typeof RunDrawn.fileRunDrawnHere>;
type Opened = Awaited<ReturnType<typeof RoundOpened.openTheRoundHere>>;
const t = vi.hoisted(() => ({
  calls: [] as string[],
  /* What each stood-in door was handed, call by call. */
  asked: {
    raise: [] as RaisedWith[],
    raiseRetry: [] as RetriedWith[],
    sendRaise: [] as SentWith[],
    sendRetry: [] as ResentWith[],
    approve: [] as ApprovedWith[]
  },
  run: null as PayrollRun | 'filed' | null,
  rounds: [] as PayrollRound[],
  people: null as PeopleRead.PeopleHere | null,
  draw: null as null | ((...a: DrawnWith) => Promise<PayrollRun>),
  file: null as null | ((...a: FiledWith) => Promise<PayrollRun>),
  confirmed: [] as (readonly Words[])[],
  answer: true,
  standing: { held: 'open', approvals: 1, needed: 2, raisedAt: 1, approvedHere: false } as RoundOnChain,
  opened: null as Opened | null,
  /* The filing key of the seat a run read back names as its filer; this seat's own when null. */
  filer: null as string | null,
  filed: null as PayrollRun | null,
  drawnFrom: null as FiledWith[2] | null,
  dropAfterHanding: false,
  refusal: null as Error | null
}));
const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
/* This seat's filing key, as a run it filed names it. */
const OWN_KEY = signingPublicKeyOf(SEAT.signingSecret);
vi.mock('../../../../packages/web-shared/src/payroll-run-on-device.js', async (real) => {
  /* The raise as the chain answers it: refused when the test says so, or dropped after the proposal was handed over. */
  const handed = async (
    name: string,
    service: SentWith[0]['service'],
    filing: RaisedWith[0]['filing'] | null,
    id: string
  ): Promise<RoundOnThePage> => {
    t.calls.push(name);
    if (t.refusal !== null) throw t.refusal;
    if (t.dropAfterHanding && filing !== null) {
      await service.send(filing.newId(), { tx: 'T', version: 1, filer: 'f' });
      throw new Error('the node dropped the connection');
    }
    return { id, chainId: 'ab'.repeat(32), status: 'open', raisedAt: 'now' };
  };
  return {
    ...(await real<typeof RunOnDevice>()),
    raiseRunOnDevice: async (...a: RaisedWith) => {
      t.asked.raise.push(a);
      return handed('raise', a[0].service, a[0].filing, 'prp_raised');
    },
    raiseRetryOnDevice: async (...a: RetriedWith) => {
      t.asked.raiseRetry.push(a);
      return handed('raise-retry', a[0].service, a[0].filing, 'prp_raised');
    },
    sendRaiseFromDevice: async (...a: SentWith) => {
      t.asked.sendRaise.push(a);
      return handed('send-raise', a[0].service, null, 'prp_raised');
    },
    sendRetryFromDevice: async (...a: ResentWith) => {
      t.asked.sendRetry.push(a);
      return handed('send-retry', a[0].service, null, a[1].proposalId);
    }
  };
});
vi.mock('../../../../packages/web-shared/src/proposal-approved-on-device.js', async (real) => ({
  ...(await real<typeof Approved>()),
  approveOnDevice: async (...a: ApprovedWith) => {
    t.calls.push('approve');
    t.asked.approve.push(a);
    return a[1].round;
  }
}));
vi.mock('../../../../packages/web-shared/src/run-rebuilt-here.js', async (real) => ({
  ...(await real<typeof RunRebuilt>()),
  keptRunHere: async (...a: Parameters<typeof RunRebuilt.keptRunHere>) => {
    const [, accountId, runId] = a;
    t.calls.push(`open ${runId}`);
    /* `'filed'` reads back the run the raise just filed. */
    const run = t.run === 'filed' ? t.filed : t.run;
    if (run === null) throw new Error("This company's records hold no payroll run by that name");
    const { id, period, status, payslips } = run;
    /* As this seat filed it, unless a test names another filer. */
    const filedBy = { publicKey: t.filer ?? OWN_KEY, signature: '5f'.repeat(64) };
    return {
      sealed: {
        id,
        accountId,
        period,
        status,
        payslips,
        keyEpoch: 0,
        sealed: { iv: '00', tag: '00', body: '00' },
        filedBy
      },
      run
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
vi.mock('../../../../packages/web-shared/src/run-drawn-here.js', async (real) => {
  const actual = await real<typeof RunDrawn>();
  return {
    ...actual,
    runDrawnHere: async (...a: DrawnWith) => {
      t.calls.push(`draw ${a[1].period}`);
      return (t.draw ?? actual.runDrawnHere)(...a);
    },
    /* A run stood in for by `t.draw` is filed as it is; a run drawn for real is filed for real. */
    fileRunDrawnHere: async (...a: FiledWith) => {
      const [, run, drawnFrom] = a;
      t.calls.push(`file ${run.id}`);
      t.filed = run;
      t.drawnFrom = drawnFrom;
      if (t.file !== null) return t.file(...a);
      return t.draw === null ? actual.fileRunDrawnHere(...a) : run;
    }
  };
});
vi.mock('../../../../packages/web-shared/src/people-read-here.js', async (real) => ({
  ...(await real<typeof PeopleRead>()),
  readPeopleHere: async () => setFirst(t.people, 'the people read')
}));
vi.mock('../../../../packages/web-shared/src/record-entered-here.js', async (real) => ({
  ...(await real<typeof RecordEntered>()),
  recordsEnteredFor: () => ({
    enter: async () => {
      t.calls.push('entered');
    }
  })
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

const { raiseRunAction } = await import('./raise-run.js');
const { ActionStopped, runAction } = await import('./run.js');
const { viewOfTheStep } = await import('./company-reach.js');
/* A draw as the page asks it: no run named, so no people or total. */
const DRAW_OF_THE_PAGE = { run: undefined, payees: undefined, total: undefined };
const { pureCircuits: P } = await import('../../../../contracts/managed/contract/index.js');
const { approveProposalAction } = await import('./approve-proposal.js');
/* No removal is carried out in these tests: the hooks that change the vault secrets around one are never reached. */
const AFTER_A_REMOVAL = {
  afterCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  },
  beforeCarried: async (): Promise<never> => {
    throw new Error('no removal is carried out here');
  }
};

const LABEL = drawCompanyLabel();
const VAULT = 'de'.repeat(32);
const NET = 'undeployed' as const;
const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const LEG: RunLeg = `${TEST_TOKEN}:shielded`;
/** A vault never read: a proposal counting other people than its payments is refused before any read. */
const NEVER_READ: VaultHoldings = {
  held: () => Promise.reject(new Error('the vault was read for a proposal that should have been refused first')),
  fits: () => Promise.reject(new Error('the vault was asked to fit a proposal that should have been refused first'))
};
const hexOf = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const DIGEST = '5d'.repeat(32);
const SALT = '5a'.repeat(32);
/** The proposal as its own sealed record names it: its vault, payload and salt make its identity on the chain. */
const OPENED = (vault: string): Opened => ({
  summary: 'Payroll 2027-01, 2 recipients',
  digest: DIGEST,
  vault,
  salt: SALT,
  chainId: hexOf(P.proposalIdOf(Buffer.from(DIGEST, 'hex'), Buffer.from(vault, 'hex'), Buffer.from(SALT, 'hex')))
});

const intent = (fields: Readonly<Record<string, string | undefined>> = {}): ActIntent =>
  anIntent('raise-run', {
    record: 'acc_1',
    company: LABEL,
    account: ACCOUNT,
    run: 'run_1',
    period: '2027-01',
    vault: VAULT,
    token: TEST_TOKEN,
    form: 'private',
    payees: '2',
    total: '300',
    opensAt: String(NOW + 3600),
    closesAt: String(NOW + 86_400),
    ...fields
  });

const employee = (id: string, amount: bigint): Employee => ({
  id,
  name: `Person ${id}`,
  wrappingPublicKey: null,
  asset: TEST_TOKEN,
  amount
});
const RUN = (over: Partial<PayrollRun> = {}): PayrollRun => ({
  id: 'run_1',
  accountId: 'acc_1',
  period: '2027-01',
  status: 'draft',
  totals: {},
  proposalIds: {},
  employees: [employee('e1', 100n), employee('e2', 200n)],
  payslips: [],
  ...over
});
/** The run raised, its leg opening at `opensAt`, with one retry of its second person written down. */
const raisedOpeningAt = (opensAt: bigint): PayrollRun =>
  RUN({
    status: 'proposed',
    proposalIds: { [LEG]: 'prp_leg' },
    payout: {
      [LEG]: {
        root: '9a'.repeat(32),
        payees: 2n,
        leaves: [],
        facts: [],
        runId: `run_1:${LEG}`,
        payKeyEpoch: 0,
        vault: VAULT,
        opensAt,
        closesAt: BigInt(NOW + 86_400),
        retries: [
          {
            originalIndices: [1],
            root: '9b'.repeat(32),
            payees: 1n,
            vault: VAULT,
            opensAt: BigInt(NOW + 3600),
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
const RAISED = raisedOpeningAt(BigInt(NOW + 3600));
/** A person on the roster, admitted and payable, whose payslips open with `wrappingPublicKey`. */
const payablePerson = (n: string, name: string, baseAmount: bigint, wrappingPublicKey: string): RosterEmployee =>
  aPerson({
    id: `emp_000000000000000000${n}`,
    accountId: 'acc_1',
    name,
    title: 'Engineer',
    baseAmount,
    startDate: '2026-10-03',
    wrappingPublicKey,
    admittedBy: 'ada',
    admittedAt: '2026-10-20T09:00:00Z',
    address: payeeFor(n.repeat(32), NET)
  });
const peopleOf = (person: RosterEmployee): PeopleRead.PeopleHere => ({
  people: [{ person, version: 1, handedOver: false }],
  notBelieved: [],
  notPayable: []
});

const ctxWith = (i: ActIntent) => {
  const told: Record<string, string | number> = {};
  const ctx = aStepContext({
    intent: i,
    steps: 4,
    keys: pinnedIn({ accounts: {} }, LABEL, ACCOUNT),
    tell: (o) => {
      Object.assign(told, o);
    },
    /* As the runner answers: Confirm goes on, Stop ends the action with nothing after it run. */
    confirm: async (lines: readonly Words[]) => {
      t.calls.push('confirm');
      t.confirmed.push([...lines]);
      if (!t.answer) throw new ActionStopped('stopped');
    }
  });
  return { ctx, told };
};
const sent: { path: string; body: string }[] = [];
/** How many records a request for the newest versions names. @throws when it names no list of records. */
const recordsAsked = (body: string | undefined): number => {
  const asked: unknown = JSON.parse(body ?? 'null');
  if (typeof asked !== 'object' || asked === null || !('records' in asked) || !Array.isArray(asked.records))
    throw new Error('the newest versions were asked of no list of records');
  return asked.records.length;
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
      api: async (path: string, init?: RequestInit) => {
        if (path.endsWith('/standing'))
          return { id: 'prp_leg', chainId: t.opened?.chainId ?? 'ab'.repeat(32), status: 'open' };
        if (init?.method === 'POST') sent.push({ path, body: String(init.body) });
        return [];
      },
      send: async () => ({ status: 200, body: {} }),
      holders: async () => ({
        ...holdersAdopting([VAULT]),
        seats: ['aa'.repeat(32)],
        vaultThresholds: [{ vault: VAULT, threshold: 2 }],
        account: ACCOUNT
      }),
      judges: judgesServing({
        /* A directory that names no seat or record: the company has no runs or proposals yet. */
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
        payments: async () => (entries: readonly string[]) => ({
          payKeyCommitments: [],
          payKeyLinks: [],
          payKeyWraps: [],
          held: [],
          heldBefore: [],
          openRounds: [],
          entries: entries.length
        }),
        roles: async () => []
      })
    })
  );
/* The company as the last step reached it, whose view a draw stood in for reads through. */
let reached: ReturnType<typeof reachOf> | null = null;
const reach: RaiseRunReach = {
  chain: () => aChainServing({}),
  builder: () => aWorkerAnswering({}),
  now: () => NOW_MS,
  pause: async () => undefined,
  secrets: () => ({
    keep: nothingElse('keeping a vault secret'),
    held: nothingElse('reading a vault secret'),
    drop: nothingElse('dropping a vault secret')
  }),
  reachFor: async () => {
    reached = reachOf();
    return reached;
  },
  assets: registryWithTestPrivateForms(),
  network: NET,
  waitMs: 3,
  everyMs: 1,
  kept: () => ({ payments: inFlightInMemory<PaymentInFlight>(), charges: inFlightInMemory<ChargeInFlight>() })
};
const action = () => raiseRunAction(reach);
const run = async (i: ActIntent) => {
  const steps = action().steps(i);
  const { ctx, told } = ctxWith(i);
  for (const s of steps) await s.run(ctx);
  return told;
};
const refusedWith = async (i: ActIntent): Promise<string> => (await refusedAs(run(i))).words.key;
const raised = () => t.calls.filter((c) => /^(raise|send)/u.test(c));

beforeEach(() => {
  t.calls = [];
  t.asked = { raise: [], raiseRetry: [], sendRaise: [], sendRetry: [], approve: [] };
  t.run = RUN();
  t.opened = null;
  t.dropAfterHanding = false;
  t.refusal = null;
  t.rounds = [];
  t.draw = null;
  t.file = null;
  t.people = null;
  sent.length = 0;
  t.filer = null;
  reached = null;
  t.filed = null;
  t.confirmed = [];
  t.answer = true;
  t.standing = { held: 'open', approvals: 1, needed: 2, raisedAt: 1, approvedHere: false };
});

describe('THE WINDOW SHOWS THE RUN AS THE PAGE GAVE IT, AND WHAT ITS FORM MAKES PUBLIC, BEFORE THE PASSKEY', () => {
  it("names the page's words as the page's, and says what the wallet does after the passkey", async () => {
    const keys = (await action().shown(intent())).map((l) => [l.key, l.from]);
    /* RED WHEN: the month, people, total, vault or window is shown as something the wallet read itself. */
    for (const k of ['run', 'list-employees', 'period', 'payees', 'total', 'vault', 'window'])
      expect(keys, k).toContainEqual([`act.raise-run.shown.${k}`, 'page']);
    /* RED WHEN: a vendors' run is shown as paying the employees, or a raise sent again hides its window. */
    expect((await action().shown(intent({ list: 'vendors' }))).map((l) => l.key)).toContain(
      'act.raise-run.shown.list-vendors'
    );
    expect((await action().shown(intent({ proposal: 'prp_leg' }))).map((l) => l.key)).toContain(
      'act.raise-run.shown.window'
    );
    /* RED WHEN: the window does not say the run is opened after the passkey and must be what it shows. */
    for (const k of ['private', 'matched', 'raise', 'nothing-else'])
      expect(keys, k).toContainEqual([`act.raise-run.shown.${k}`, 'action']);
    /* RED WHEN: a public run is shown without the sentence the product says wherever a person is paid publicly. */
    expect((await action().shown(intent({ form: 'public' }))).map((l) => l.key)).toContain(
      'act.raise-run.shown.public'
    );
    expect(WORDS['act.raise-run.shown.public']).toContain(PUBLIC_PAYMENT_SAYS);
    /* RED WHEN: the private line promises the network shows nothing of the run's payments: they are countable against the run, change can link a payee, and a policy's band shows. */
    expect(WORDS['act.raise-run.shown.private']).toMatch(
      /count how many payments the vault has made[\s\S]*change[\s\S]*band/u
    );
    expect(WORDS['act.raise-run.shown.private']).not.toMatch(/against this run/u);
    expect(WORDS['act.raise-run.shown.public']).toMatch(/the amount and the currency/u);
    expect(WORDS['act.raise-run.shown.public-again']).toMatch(/the amount and the currency/u);
    /* RED WHEN: the window says only the raiser can withdraw a run, though any signer can until its time to be paid begins. */
    expect(WORDS['act.raise-run.shown.window']).toMatch(/a signer can withdraw it/u);
    /* RED WHEN: a retry of public payments does not say it puts them on the public record again. */
    expect((await action().shown(intent({ form: 'public', indices: '1', payees: '1' }))).map((l) => l.key)).toContain(
      'act.raise-run.shown.public-again'
    );
    /* RED WHEN: a run drawn in this window is not said to be drawn and filed sealed. */
    expect(
      (await action().shown(intent({ run: undefined, payees: undefined, total: undefined }))).map((l) => l.key)
    ).toContain('act.raise-run.shown.draw');
    for (const [k] of [
      ...keys,
      ['act.raise-run.shown.public'],
      ['act.raise-run.shown.public-again'],
      ['act.raise-run.shown.draw']
    ])
      expect(WORDS[k!], k).toBeTruthy();
    /* RED WHEN: a retry is said to put addresses and amounts on the record again: it pays only people whose payment never landed. */
    expect(WORDS['act.raise-run.shown.public-again']).not.toMatch(/second time|again/u);
    expect(WORDS['act.raise-run.shown.public-again']).toMatch(
      /address, the amount and the currency on a record anyone can read/u
    );
    expect(
      action()
        .steps(intent())
        .map((s) => s.title.key)
    ).toEqual(['act.raise-run.step.seat', 'act.upkeep.step.first', 'act.raise-run.step.raise', 'act.upkeep.step.last']);
  });
});

describe('A RUN WITH NO WINDOW, OR ONE OPENING AT OR BEFORE NOW, IS REFUSED BEFORE ANYTHING IS BUILT', () => {
  it('refuses at the check and again at the step, and builds, draws and sends nothing', async () => {
    /* RED WHEN: a run is raised with no window, or with a window the wallet invents. */
    expect((await action().check(intent({ opensAt: undefined }), HELD))?.key).toBe('act.raise-run.why.no-window');
    expect((await action().check(intent({ closesAt: String(NOW) }), HELD))?.key).toBe('act.raise-run.why.no-window');
    /* RED WHEN: a window that opens now or earlier is raised, so the run can never be withdrawn. */
    expect((await action().check(intent({ opensAt: String(NOW) }), HELD))?.key).toBe('act.raise-run.why.window-open');
    expect(await refusedWith(intent({ opensAt: String(NOW - 1) }))).toBe('act.raise-run.why.window-open');
    expect(
      await refusedWith(intent({ run: undefined, payees: undefined, total: undefined, opensAt: String(NOW) }))
    ).toBe('act.raise-run.why.window-open');
    expect(t.calls.filter((c) => !c.startsWith('upkeep'))).toEqual([]);
    /* RED WHEN: a raise written down whose window has since opened is sent again. */
    t.run = raisedOpeningAt(BigInt(NOW - 10));
    expect(await refusedWith(intent({ proposal: 'prp_leg', opensAt: String(NOW - 10) }))).toBe(
      'act.raise-run.why.window-open'
    );
    /* RED WHEN: a raise written down is sent again with no window shown, so what it pays from and until is never seen. */
    expect(
      (await action().check(intent({ proposal: 'prp_leg', opensAt: undefined, closesAt: undefined }), HELD))?.key
    ).toBe('act.raise-run.why.no-window');
    expect(raised()).toEqual([]);
  });
});

describe("THE RUN IS RAISED THROUGH THE ONE RECORDS DOOR, WITH THE ACCOUNT'S CIRCUITS AND A FRESH SALT", () => {
  it('raises the leg the page shows, and tells where it stands on the chain', async () => {
    const told = await run(intent());
    /* RED WHEN: the run is raised without being opened, or through another raise. */
    expect(t.calls.filter((c) => !c.startsWith('upkeep'))).toEqual(['open run_1', 'raise']);
    const [doors, input] = setFirst(t.asked.raise[0] ?? null, 'a raise');
    expect(input).toMatchObject({
      runId: 'run_1',
      asset: TEST_TOKEN,
      form: 'shielded',
      vault: VAULT,
      opensAt: String(NOW + 3600),
      closesAt: String(NOW + 86_400)
    });
    /* RED WHEN: the raise cannot build the payout tree, because no product caller supplies the account's circuits. */
    for (const k of [
      'buildRun',
      'buildRetryRun',
      'rootOfPayments',
      'runPayload',
      'proposalIdOf',
      'retrySaltOf',
      'noVault',
      'detailsOf'
    ] as const)
      expect(typeof doors.runs[k], k).not.toBe('undefined');
    /* RED WHEN: the vault's spending policy, the payments the account records or the heads this wallet checked are not read here. */
    expect(typeof doors.records.spendingPolicies?.onChain).toBe('function');
    expect((await doors.records.payments.read(['e1'])).entries).toBe(1);
    expect(typeof doors.records.checked).toBe('function');
    expect(typeof doors.holdings.held).toBe('function');
    /* RED WHEN: two raises share a salt, so a run raised again under the same identity cannot be approved again by those who approved it. */
    const salts = new Set([doors.filing.salt(), doors.filing.salt()]);
    expect(salts.size).toBe(2);
    for (const s of salts) expect(s).toMatch(HEX64);
    /* RED WHEN: the outcome is not where the chain holds it: the vault's bar, not the service's count. */
    expect(told).toMatchObject({ state: 'raised', approvals: 1, needed: 2 });
  });

  it('refuses a run that is not the one shown, and raises nothing', async () => {
    for (const [field, value, says] of [
      ['total', '301', 'another total'],
      ['payees', '3', 'it pays 2 people, not 3'],
      ['period', '2027-02', 'it pays for 2027-01']
    ] as const) {
      t.calls = [];
      const e = await refusedAs(run(intent({ [field]: value })));
      /* RED WHEN: the wallet raises a run other than the one its window showed. */
      expect(e.words.key, field).toBe('act.raise-run.why.not-as-shown');
      expect(String(e.words.values?.['says']), field).toContain(says);
      expect(raised(), field).toEqual([]);
    }
    /* RED WHEN: a run that pays the vendors is raised from a window that showed the employees. */
    t.run = RUN({ list: 'vendors' });
    t.calls = [];
    const e = await refusedAs(run(intent()));
    expect(e.words.key).toBe('act.raise-run.why.not-as-shown');
    expect(String(e.words.values?.['says'])).toContain('vendors');
    expect(raised()).toEqual([]);
  });

  it('tells the page the run and the proposal by name, also when the raise may have been sent', async () => {
    t.draw = async () => RUN({ id: 'run_drawn' });
    t.run = RUN({ id: 'run_drawn' });
    const told = await run(intent({ run: undefined, payees: undefined, total: undefined }));
    /* RED WHEN: the page is not told the run drawn here and the proposal raised, so it must ask the service's list to send again. */
    expect(told).toMatchObject({ run: 'run_drawn', proposal: 'prp_raised' });
    expect(readOutcome({ ...told }, 'raise-run')).toMatchObject({ run: 'run_drawn', proposal: 'prp_raised' });
    t.dropAfterHanding = true;
    const steps = action().steps(intent({ run: undefined, payees: undefined, total: undefined }));
    const { ctx, told: after } = ctxWith(intent({ run: undefined, payees: undefined, total: undefined }));
    const stopped = await refusedAs(
      (async () => {
        for (const st of steps) await st.run(ctx);
      })()
    );
    expect(stopped.words.key).toBe('act.raise-run.why.raise-may-be-sent');
    /* RED WHEN: after a raise that may have been sent, the page is not told which proposal to send again. */
    expect(after['run']).toBe('run_drawn');
    expect(String(after['proposal'])).toMatch(/^prp_/u);
    expect(readOutcome({ ...after }, 'raise-run')).not.toBeNull();
    t.dropAfterHanding = false;
  });

  it('raises a retry of the people named, and sends again a raise or a retry written down', async () => {
    t.run = RAISED;
    await run(intent({ indices: '1', payees: '1', total: '200' }));
    /* RED WHEN: a retry is raised as a leg, or for other people. */
    expect(raised()).toEqual(['raise-retry']);
    expect(t.asked.raiseRetry[0]?.[1]).toMatchObject({ indices: [1], vault: VAULT });
    t.calls = [];
    await run(intent({ proposal: 'prp_leg' }));
    await run(intent({ proposal: 'prp_retry', payees: '1', total: '200' }));
    /* RED WHEN: a raise written down is sent as a retry, or a retry as the leg. */
    expect(raised()).toEqual(['send-raise', 'send-retry']);
    expect(t.asked.sendRetry[0]?.[1]).toMatchObject({ proposalId: 'prp_retry' });
    /* RED WHEN: a raise written down is sent again over another window than the one it was written down with. */
    t.calls = [];
    const e = await refusedAs(run(intent({ proposal: 'prp_leg', closesAt: String(NOW + 90_000) })));
    expect(e.words.key).toBe('act.raise-run.why.not-as-shown');
    expect(String(e.words.values?.['says'])).toContain('another payment window');
    expect(raised()).toEqual([]);
    /* RED WHEN: a proposal the run does not hold is sent. */
    t.calls = [];
    expect(await refusedWith(intent({ proposal: 'prp_other' }))).toBe('act.raise-run.why.not-as-shown');
    expect(raised()).toEqual([]);
  });

  it('says in plain words that a retry counting other people than the signers approved was stopped with no fee spent', async () => {
    t.run = RAISED;
    const registry = registryWithTestPrivateForms();
    const counted = await refuseWhatTheVaultCannotPay(NEVER_READ, {
      vault: VAULT,
      asset: registry.require(TEST_TOKEN),
      total: 200n,
      payees: 2n,
      payments: [{ payee: { kind: 'shielded' }, token: TEST_TOKEN, amount: 200n }],
      sentAgain: true
    }).catch((x: unknown) => x);
    if (!(counted instanceof Error)) throw new Error('the vault check let a retry through that counts other people');
    t.refusal = counted;
    const e = await run(intent({ proposal: 'prp_retry', payees: '1', total: '200' })).catch((x: unknown) => x);
    if (!(e instanceof StepRefused)) throw new Error('the retry was not refused');
    const page = createTranslator([{ tag: 'en', messages: WORDS }], 'en');
    /* RED WHEN: the page's words for this refusal do not say what happened, that nothing was spent and what to do. */
    expect(page.t(e.words.key, { ...(e.words.values ?? {}) })).toBe(
      'The run was not raised: This proposal pays a different number of people than the signers approved, so it was ' +
        'stopped. Raise the run again from the approved list. Nothing was raised and no fee was spent. Nothing was sent ' +
        'to the network.'
    );
  });

  it('draws the run when none is named, then raises the run it drew', async () => {
    t.draw = async () => {
      t.calls.push('drawn');
      return RUN({ id: 'run_drawn' });
    };
    t.run = RUN({ id: 'run_drawn' });
    await run(intent({ run: undefined, payees: undefined, total: undefined }));
    /* RED WHEN: a run with no name is raised without being drawn, or another run than the one drawn is raised. */
    expect(t.calls.filter((c) => !c.startsWith('upkeep'))).toEqual([
      'draw 2027-01',
      'drawn',
      'confirm',
      'file run_drawn',
      'open run_drawn',
      'raise'
    ]);
  });
});

describe('A RUN THE PAGE DOES NOT NAME IS DRAWN, SHOWN WITH ITS NUMBERS, AND FILED AND RAISED ONLY ON CONFIRM', () => {
  const DRAW = { run: undefined, payees: undefined, total: undefined };
  const OTHER_TOKEN = 'f1'.repeat(32);
  const drawnRun = () =>
    RUN({
      id: 'run_drawn',
      employees: [employee('e1', 100n), employee('e2', 200n), { ...employee('e3', 7n), asset: OTHER_TOKEN }],
      skips: {
        people: [{ employeeId: 'e4', name: 'Person e4', waiting: 'outside their dates' }],
        decisions: emptyRegister('ab'.repeat(32), 3)
      }
    });

  it('shows the month, list, vault, currency and form, the people and the total the draw gave, once, then files and raises that run', async () => {
    /* The draw reads one person through the seat step's view, at the newest version that view serves. */
    t.draw = async () => {
      await setFirst(reached, 'the company reached')
        .stepView.current()
        .newest([{ store: 'company', kind: 'person', id: 'e1' }]);
      return drawnRun();
    };
    t.run = drawnRun();
    const told = await run(intent(DRAW));
    /* RED WHEN: the drawn run is filed or raised before the person confirmed it, or confirmed after anything was sent. */
    expect(t.calls).toEqual([
      'draw 2027-01',
      'confirm',
      'upkeep-first',
      'file run_drawn',
      'open run_drawn',
      'raise',
      'upkeep-last'
    ]);
    /* RED WHEN: the step that files the run does not carry the people's records the draw read, at the versions it read them. */
    expect(t.drawnFrom).toEqual([{ name: { store: 'company', kind: 'person', id: 'e1' }, version: 0 }]);
    /* RED WHEN: Confirm is asked more than once in the window. */
    expect(t.confirmed).toHaveLength(1);
    const lines = t.confirmed[0]!;
    const asset = registryWithTestPrivateForms().find(TEST_TOKEN)!;
    /* RED WHEN: the person confirms a drawn run without its people and total, the leg's own, or without the month, list, vault, currency or form. */
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.payees', values: { payees: 2 } });
    expect(lines).toContainEqual({
      key: 'act.raise-run.confirm.total',
      values: { shown: formatAmount(300n, asset), symbol: asset.symbol }
    });
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.period', values: { period: '2027-01' } });
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.vault', values: { vault: VAULT } });
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.list-employees' });
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.token-private', values: { symbol: asset.symbol } });
    /* RED WHEN: a run that also pays people in another leg is confirmed as if this leg were all of it. */
    expect(lines).toContainEqual({ key: 'act.raise-run.confirm.others', values: { others: 1 } });
    /* RED WHEN: a person the draw leaves unpaid for the month, or the window the run may be paid in, is not shown at Confirm. */
    expect(lines).toContainEqual({
      key: 'act.raise-run.confirm.set-aside',
      values: { name: 'Person e4', why: 'outside their dates' }
    });
    expect(lines).toContainEqual({
      key: 'act.raise-run.confirm.window',
      values: {
        opensAt: new Date((NOW + 3600) * 1000).toISOString(),
        closesAt: new Date((NOW + 86_400) * 1000).toISOString()
      }
    });
    expect(lines.at(-1)).toEqual({ key: 'act.raise-run.confirm.ask' });
    for (const l of lines) expect(WORDS[l.key], l.key).toBeTruthy();
    /* RED WHEN: the raise is not of the leg confirmed, or the page is not told the run and the proposal to name for later legs. */
    expect(t.asked.raise[0]?.[1]).toMatchObject({
      runId: 'run_drawn',
      asset: TEST_TOKEN,
      form: 'shielded',
      vault: VAULT
    });
    expect(told).toMatchObject({ run: 'run_drawn', proposal: 'prp_raised', state: 'raised' });
    expect(action().steps(intent(DRAW))[0]!.title.key).toBe('act.raise-run.step.seat-and-confirm');
  });

  it("raises the run filed only when it is this seat's own filing of the people confirmed, each at the same pay", async () => {
    t.draw = async () => drawnRun();
    /* Same count and total, one person swapped for another at the same pay. */
    t.run = RUN({
      ...drawnRun(),
      employees: [employee('e1', 100n), employee('e9', 200n), { ...employee('e3', 7n), asset: OTHER_TOKEN }]
    });
    const swapped = await refusedAs(run(intent(DRAW)));
    /* RED WHEN: a run read back under the confirmed run's name that pays other people is raised. */
    expect(swapped.words.key).toBe('act.raise-run.why.not-as-shown');
    expect(String(swapped.words.values?.['says'])).toContain('other people than the run you confirmed');
    t.run = drawnRun();
    t.filer = signingPublicKeyOf('09'.repeat(32));
    const theirs = await refusedAs(run(intent(DRAW)));
    /* RED WHEN: a run another seat filed under the confirmed run's name is raised. */
    expect(theirs.words.key).toBe('act.raise-run.why.not-as-shown');
    expect(String(theirs.words.values?.['says'])).toContain('filed by another seat');
    expect(raised()).toEqual([]);
  });

  it('on Stop raises nothing, files nothing and sends nothing', async () => {
    const person = payablePerson('32', 'Payee 32', 400000n, newWrappingKeypair().publicKey);
    t.people = peopleOf(person);
    t.answer = false;
    const { ctx, told } = ctxWith(intent(DRAW));
    const e = await (async () => {
      for (const st of action().steps(intent(DRAW))) await st.run(ctx);
    })().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ActionStopped);
    /* RED WHEN: a run the person stopped is filed, entered, raised or sent anywhere, or the upkeep runs after Stop. */
    expect(t.calls).toEqual(['draw 2027-01', 'confirm']);
    expect(sent).toEqual([]);
    expect(told['run']).toBeUndefined();
    /* The draw was real: what was shown is that one person and their pay. */
    expect(t.confirmed[0]).toContainEqual({ key: 'act.raise-run.confirm.payees', values: { payees: 1 } });
  });

  it('refuses a draw the page gives people or a total for, or whose run pays nobody in the leg asked, with nothing shown or filed', async () => {
    /* RED WHEN: a page's own count or total is taken for a run only the wallet draws. */
    expect((await action().check(intent({ run: undefined, total: undefined }), HELD))?.key).toBe(
      'act.raise-run.why.not-a-run'
    );
    expect((await action().check(intent({ run: undefined, payees: undefined }), HELD))?.key).toBe(
      'act.raise-run.why.not-a-run'
    );
    expect(await refusedWith(intent({ run: undefined }))).toBe('act.raise-run.why.not-a-run');
    expect(t.calls).toEqual([]);
    /* RED WHEN: a refusal says only what the page sent, not what to send instead and what resolves it, or a retry or resend with no run loses its own words. */
    const says = async (fields: Record<string, string | undefined>) =>
      String((await action().check(intent(fields), HELD))?.values?.['says']);
    expect(await says({ run: undefined })).toMatch(/leave them out, or name the run they belong to$/u);
    expect(await says({ run: undefined, indices: '1', payees: '1' })).toBe(
      'a retry pays people of a run already raised. Name that run'
    );
    expect(await says({ run: undefined, proposal: 'prp_leg' })).toBe(
      'a proposal is sent again only beside the run it raises. Name that run'
    );
    /* RED WHEN: a drawn run with nobody in the currency and form asked is offered to confirm. */
    t.draw = async () => RUN({ id: 'run_drawn', employees: [{ ...employee('e3', 7n), asset: OTHER_TOKEN }] });
    expect(await refusedWith(intent(DRAW))).toBe('act.raise-run.why.not-raised');
    expect(t.confirmed).toEqual([]);
    expect(t.calls).toEqual(['draw 2027-01']);
  });

  it('asks no Confirm for a run, a retry or a resend the page names, which are raised as before', async () => {
    t.run = RAISED;
    await run(intent({ indices: '1', payees: '1', total: '200' }));
    await run(intent({ proposal: 'prp_leg' }));
    t.run = RUN();
    await run(intent());
    /* RED WHEN: a named run is drawn or filed again, or asks a Confirm the page's numbers already carried before the passkey. */
    expect(t.confirmed).toEqual([]);
    expect(t.calls.filter((c) => /^(draw|file|confirm)/u.test(c))).toEqual([]);
    expect(raised()).toEqual(['raise-retry', 'send-raise', 'raise']);
    expect(action().steps(intent())[0]!.title.key).toBe('act.raise-run.step.seat');
  });
});

describe('OVER THE REAL RUNNER, A DRAW ASKS ITS CONFIRM BEFORE ANYTHING IS HANDED OVER', () => {
  it('reads only, asks Confirm once, then files and raises; on Stop nothing is handed over at all', async () => {
    const person = payablePerson('33', 'Payee 33', 300000n, newWrappingKeypair().publicKey);
    const request: ActRequest = {
      schema: 'midnight-identity/disclosure-request/v1',
      kind: 'act',
      requester: ASKER,
      purpose: 'A test.',
      nonce: 'n1',
      expiresAt: NOW_MS + 20 * 60_000,
      hearsProgress: true,
      person: 'usr_a',
      intent: intent(DRAW_OF_THE_PAGE),
      /* The person's saved keys, sealed as the service holds them, holding the company's pin. */
      keyring: handedInFor(HELD.identity, ASKER, 'usr_a', pinnedIn({ accounts: {} }, LABEL, ACCOUNT))
    };
    /* A request that only reads: a GET, or a POST to the newest versions or the records read, as a view reads before it writes. */
    const READ_ONLY = /^(GET |POST \/api\/accounts\/acc_1\/(manifest\/newest|records\/read)$)/u;
    const drive = async (answer: boolean) => {
      t.people = peopleOf(person);
      t.run = 'filed';
      const posted: string[] = [];
      const atConfirm: string[][] = [];
      const ended: unknown[] = [];
      const channel: ActingChannel = {
        step: () => true,
        relay: async () => {
          posted.push('relay');
          return 'relayed';
        },
        call: async (_at, method, path, body) => {
          posted.push(`${method} ${path}`);
          /* The service as a view reads it first: no directory filed yet, and no record entered. */
          if (path.endsWith('/directory')) return { of: 'answered', status: 200, body: { filings: [] } };
          if (path.endsWith('/manifest/newest'))
            return {
              of: 'answered',
              status: 200,
              body: { versions: Array.from({ length: recordsAsked(body) }, () => 0) }
            };
          return { of: 'answered', status: 200, body: method === 'GET' ? [] : {} };
        },
        answer: (a) => {
          ended.push(a);
          return true;
        },
        keep: nothingElse('keeping the saved keys through the page'),
        refuse: nothingElse('refusing the page'),
        progress: nothingElse("telling the page what it's doing"),
        over: nothingElse('asking whether the page is gone'),
        stop: nothingElse('stopping the page')
      };
      /* The company is reached through the step's own view over the runner's calls, as the product reaches it. */
      const overTheRunner: RaiseRunReach = {
        ...reach,
        reachFor: async (c: StepContext) => {
          const r = reachOf();
          const chain = { ...r.chain, holders: async () => r.holders() };
          return Object.assign(r, { stepView: viewOfTheStep(c, { ...r, chain }, { judges: r.judges }) });
        }
      };
      await runAction({
        definition: raiseRunAction(overTheRunner),
        request,
        channel,
        held: HELD,
        stop: new AbortController().signal,
        now: () => NOW_MS,
        confirm: async () => {
          atConfirm.push([...posted]);
          return answer;
        },
        marks: marksInMemory()
      });
      return { posted, atConfirm, ended };
    };
    const confirmed = await drive(true);
    /* RED WHEN: the draw hands anything over before its Confirm, so the runner refuses the Confirm and every draw stops there. */
    expect(confirmed.atConfirm).toHaveLength(1);
    expect(confirmed.atConfirm[0]!.length).toBeGreaterThan(0);
    for (const c of confirmed.atConfirm[0]!) expect(c, c).toMatch(READ_ONLY);
    expect(confirmed.posted).toContain('POST /api/accounts/acc_1/runs');
    expect(confirmed.ended[0]).toMatchObject({ ended: 'done' });
    expect(raised()).toEqual(['raise']);
    t.calls = [];
    const stopped = await drive(false);
    /* RED WHEN: a Stop at the Confirm still files, raises or hands anything over. */
    expect(stopped.posted.filter((c) => !READ_ONLY.test(c))).toEqual([]);
    expect(stopped.ended[0]).toMatchObject({ ended: 'stopped' });
    expect(raised()).toEqual([]);
  });
});

describe('WHAT THE DRAW SENDS THE SERVICE IS SEALED: NO PERSON, AMOUNT, PAYEE OR NAME IN THE CLEAR', () => {
  it('files the run drawn here under the company key, and the filing names nobody', async () => {
    const slip = newWrappingKeypair();
    const address = payeeFor('31'.repeat(32), NET);
    const person = payablePerson('31', 'Wilhelmina Quarterhouse', 500051n, slip.publicKey);
    t.people = peopleOf(person);
    t.run = null;
    const e = await run(intent({ run: undefined, payees: undefined, total: undefined })).catch((x: unknown) => x);
    /* The draw ran and filed; opening it again is stood in for, so the raise stops there. */
    expect(e).toBeInstanceOf(StepRefused);
    const filed = sent.filter((s) => s.path === '/api/accounts/acc_1/runs');
    expect(filed).toHaveLength(1);
    const body = filed[0]!.body;
    /* RED WHEN: what the service keeps of a run drawn in the wallet names a person, their pay, their address or their payslip key in the clear. */
    for (const clear of [person.id, person.name, '500051', address.bech32, slip.publicKey, 'Engineer', LABEL])
      expect(body, clear).not.toContain(clear);
    expect(JSON.parse(body).run).toBeTruthy();
    expect(raised()).toEqual([]);
  });
});

describe('A PAYROLL RUN IS APPROVED THROUGH THE ONE APPROVAL, AND ONLY WHEN IT IS THE RUN SHOWN', () => {
  const approve = (fields: Readonly<Record<string, string | undefined>> = {}): ActIntent =>
    anIntent('approve-proposal', {
      record: 'acc_1',
      company: LABEL,
      account: ACCOUNT,
      proposal: 'prp_leg',
      kind: 'payroll',
      run: 'run_1',
      period: '2027-01',
      vault: VAULT,
      token: TEST_TOKEN,
      form: 'private',
      payees: '2',
      total: '300',
      ...fields
    });
  const approving: ApproveProposalReach = {
    ...reach,
    ...AFTER_A_REMOVAL,
    commitments: async () => MidnightCommitments
  };
  const approver = () => approveProposalAction(approving);
  const steps = async (i: ActIntent) => {
    const all = approver().steps(i);
    const { ctx, told } = ctxWith(i);
    for (const s of all) await s.run(ctx);
    return told;
  };

  it('opens the proposal and its run, approves it, and tells where it stands', async () => {
    t.run = RAISED;
    t.opened = OPENED(VAULT);
    t.rounds = [
      {
        id: 'prp_leg',
        runId: 'run_1',
        asset: TEST_TOKEN,
        form: 'shielded',
        status: 'open',
        chainId: OPENED(VAULT).chainId
      }
    ];
    const shown = (await approver().shown(approve())).map((l) => [l.key, l.from]);
    for (const k of ['period', 'payees', 'total', 'vault'])
      expect(shown, k).toContainEqual([`act.raise-run.shown.${k}`, 'page']);
    expect(shown).toContainEqual(['act.approve-proposal.shown.run-matched', 'action']);
    expect(await approver().check(approve(), HELD)).toBeNull();
    const told = await steps(approve());
    /* RED WHEN: a payroll proposal cannot be approved in the wallet. */
    expect(t.calls.filter((c) => c === 'approve')).toEqual(['approve']);
    /* RED WHEN: the approval reads the run through anything but the one records door. */
    expect(typeof setFirst(t.asked.approve[0] ?? null, 'an approval')[0].records?.payments?.read).toBe('function');
    expect(told).toMatchObject({ approvals: 1, needed: 2 });
  });

  it('refuses a proposal whose run is not the one shown, or that is no payroll proposal, and approves nothing', async () => {
    t.run = RAISED;
    t.opened = OPENED(VAULT);
    t.rounds = [
      {
        id: 'prp_leg',
        runId: 'run_1',
        asset: TEST_TOKEN,
        form: 'shielded',
        status: 'open',
        chainId: OPENED(VAULT).chainId
      }
    ];
    /* RED WHEN: a run other than the one shown is approved. */
    expect(await steps(approve({ total: '299' })).catch((e: StepRefused) => e.words.key)).toBe(
      'act.approve-proposal.why.not-as-shown'
    );
    expect(await steps(approve({ form: 'public' })).catch((e: StepRefused) => e.words.key)).toBe(
      'act.approve-proposal.why.not-as-shown'
    );
    /* RED WHEN: a proposal sealed to pay from another vault than its run names is approved, its bar read for the page's vault. */
    const OTHER = 'ef'.repeat(32);
    t.opened = OPENED(OTHER);
    t.rounds = [
      {
        id: 'prp_leg',
        runId: 'run_1',
        asset: TEST_TOKEN,
        form: 'shielded',
        status: 'open',
        chainId: OPENED(OTHER).chainId
      }
    ];
    t.calls = [];
    expect(await steps(approve()).catch((e: StepRefused) => e.words.key)).toBe('act.approve-proposal.why.not-as-shown');
    expect(t.calls).toContain('opened');
    /* RED WHEN: a proposal whose identity on the chain is not the one its vault, payload and salt make is approved. */
    t.opened = { ...OPENED(VAULT), salt: '00'.repeat(32) };
    t.rounds = [
      {
        id: 'prp_leg',
        runId: 'run_1',
        asset: TEST_TOKEN,
        form: 'shielded',
        status: 'open',
        chainId: OPENED(VAULT).chainId
      }
    ];
    expect(await steps(approve()).catch((e: StepRefused) => e.words.key)).toBe('act.approve-proposal.why.not-as-shown');
    t.rounds = [];
    expect(await steps(approve()).catch((e: StepRefused) => e.words.key)).toBe('act.approve-proposal.why.not-a-run');
    expect(t.calls.filter((c) => c === 'approve')).toEqual([]);
    for (const k of ['not-as-shown', 'not-a-run', 'run-closed', 'run-not-raised', 'run-already-counted'])
      expect(WORDS[`act.approve-proposal.why.${k}`], k).toBeTruthy();
  });
});

describe('EVERY CALL THE RAISE MAKES IS ONE ITS ENTRY LISTS', () => {
  it('lists the run filing, the proposal filing and the send again, and marks as sending only what reaches the chain', () => {
    const shape = intentShapeOf('raise-run')!;
    for (const [m, p] of [
      ['POST', '/api/accounts/acc_1/runs'],
      ['GET', '/api/accounts/acc_1/people'],
      ['POST', '/api/accounts/acc_1/proposals'],
      ['POST', '/api/accounts/acc_1/proposals/prp_1/send'],
      ['GET', '/api/accounts/acc_1/vendors/ven_1/handover'],
      ['GET', `/api/accounts/acc_1/vaults/${VAULT}/records/pool`]
    ] as const) {
      expect(routeOf(shape, m, p), `${m} ${p}`).not.toBeNull();
    }
    /* RED WHEN: filing a draft run is counted as a send, or the proposal's filing with its transaction is not. */
    expect(routeOf(shape, 'POST', '/api/accounts/acc_1/runs')!.sends).toBeUndefined();
    expect(routeOf(shape, 'POST', '/api/accounts/acc_1/proposals')!.sends).toBe(true);
  });
});
