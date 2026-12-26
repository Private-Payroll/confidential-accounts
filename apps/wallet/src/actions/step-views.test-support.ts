/*
 * A step's views and its gate for a step context a test makes by hand, over the step's own calls, as the runner
 * gives them to every step it runs.
 */
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import { bodyField } from 'vaults-core/testing/answer-body.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { type CompanyView, companyViewFor, type ViewHeld, viewHeldOver } from 'vaults-web-shared/company-view.js';
import type { OwnChainReads } from 'vaults-web-shared/company-view-doors.js';
import { type ServiceCall, serviceSource } from 'vaults-web-shared/records-source.js';
import { type AnsweredCall, feeSource, invitationSource } from 'vaults-web-shared/service-asks.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { treeKeptInMemory } from 'vaults-web-shared/tree-kept-here.js';

import { ownChainReadsOf } from '../chain/view-doors.js';
import type { CompanyChain } from './company-reach.js';
import type { StepContext } from './definition.js';
import { serviceCallOver, StepViews } from './step-views.js';

/* The call each hand-made step was built over, for the test that made it: never on the step itself. */
const callsOfSteps = new WeakMap<object, AnsweredCall>();

/** The call a hand-made step (`stepOverItsCall`) was built over: what a test stands in for a door with, as the runner would. */
export const callOf = (step: object): AnsweredCall => {
  const call = callsOfSteps.get(step);
  if (call === undefined) throw new Error('this step was not made by stepOverItsCall, so no call stands under it');
  return call;
};

/** The views, the gate and the asks of one hand-made step, over the runner's calls for it (`call`). */
export const viewsOfTheStep = (
  call: AnsweredCall
): Pick<StepContext, 'viewFor' | 'sendStraight' | 'movesWhoHolds' | 'invitations' | 'fees'> => {
  const views = new StepViews({ inTurn: serviceCallOver(call), direct: serviceCallOver(call) });
  return {
    viewFor: views.viewFor,
    movesWhoHolds: views.movesWhoHolds,
    invitations: invitationSource(call),
    fees: feeSource(call),
    sendStraight: async (send, into, calls = [], readAgain = 'as-it-starts') => {
      let handed = false;
      let passed = false;
      const ready = async (): Promise<void> => {
        await views.check(into, calls);
        passed = true;
      };
      if (readAgain === 'as-it-starts') await ready();
      try {
        return await send({
          ready,
          handedOver: () => {
            if (!passed) throw new Error('this wallet sends nothing before it has read the company again');
            handed = true;
          }
        });
      } finally {
        if (handed) views.sent(calls);
        else views.notSent(calls);
      }
    }
  };
};

/**
 * **A STEP CONTEXT A TEST MAKES BY HAND, AS THE RUNNER WOULD GIVE IT:** the step is given the views, the gate and the asks
 * built over `ctx.call` (`viewsOfTheStep`), never the call itself; what else `ctx` stands in for is kept.
 */
export const stepOverItsCall = <T extends { readonly call: AnsweredCall }>(
  ctx: T
): Omit<T, 'call'> & ReturnType<typeof viewsOfTheStep> => {
  const { call, ...rest } = ctx;
  const step = { ...viewsOfTheStep(call), ...rest };
  callsOfSteps.set(step, call);
  return step;
};

/* The records a request body names, none when it names none. */
const recordsAsked = (body: string): unknown[] => {
  const asked: unknown = bodyField(JSON.parse(body), 'records');
  return Array.isArray(asked) ? asked : [];
};

const nothingRead = (): never => {
  throw new Error('this test reads nothing of the company through a view');
};

/** A view's reads of the company on the chain, for a test that makes none: each throws. */
export const NO_OWN_CHAIN_READS: OwnChainReads = Object.freeze({
  callState: async () => nothingRead(),
  authority: async () => nothingRead(),
  committeeChange: async () => nothingRead()
});
/* A reach's chain that answers the account's call state, as the wallet's own chain does. */
const readsCallState = (chain: unknown): chain is Pick<CompanyChain, 'callState'> =>
  typeof chain === 'object' && chain !== null && 'callState' in chain && typeof chain.callState === 'function';

type Api = (path: string, init?: RequestInit) => Promise<unknown>;

/* What a test's stand-in holders leave out, filled in so the view's check can compare them. */
const NOTHING_HELD: Omit<AccountHoldersRead, 'account'> = {
  seats: [],
  approvals: 1,
  adoptedVaults: [],
  threshold: 1,
  committee: [],
  vaultThresholds: [],
  policyBar: null,
  seatBar: 1,
  founding: '',
  foundingCommittee: []
};

/*
 * A test's own service, with the reads the view's check makes answered here: no filings, and every record at version 0,
 * unless the test answers the newest versions itself (`newest`).
 */
const checkedReadsOver =
  (api: Api, newest: boolean): ServiceCall =>
  async (path, init) => {
    if (/^\/api\/accounts\/[^/]+\/directory$/u.test(path) && (init?.method ?? 'GET') === 'GET') return { filings: [] };
    if (newest || !/^\/api\/accounts\/[^/]+\/manifest\/newest$/u.test(path)) return api(path, init);
    return { versions: recordsAsked(String(init?.body ?? '{}')).map(() => 0) };
  };

const notRead = (what: string) => (): Promise<never> =>
  Promise.reject(new Error(`this test's view of the company reads no ${what}`));

/** The step's view for a company a test stands in by hand, which reads nothing through one. */
export const NO_VIEW_OPENED: ViewHeld<AccountHoldersRead> = viewHeldOver((from) =>
  companyViewFor(
    serviceSource(async () => nothingRead(), 'no-company'),
    {
      holders: async () => nothingRead(),
      onChain: notRead('anchors'),
      builder: { anchorHeads: notRead('heads') },
      chain: NO_OWN_CHAIN_READS
    },
    notRead('held records'),
    from
  )
);

/** The step's view with `over` answering in its place, over a view that reads nothing (`NO_VIEW_OPENED`). */
export const aViewServing = (over: Partial<CompanyView<AccountHoldersRead>>): ViewHeld<AccountHoldersRead> => {
  const opened = (): CompanyView<AccountHoldersRead> =>
    new Proxy(NO_VIEW_OPENED.current(), {
      get: (view, name) => (name in over ? Reflect.get(over, name) : Reflect.get(view, name))
    });
  return { current: opened, again: opened };
};

/**
 * A stand-in reach given the step's view over its own `api`, so what a step reads and writes through it reaches the test's
 * service, checked as a step's would be; with `newest`, that service answers the newest versions the view asks about.
 */
export const viewOverItsApi = <
  R extends { readonly accountId: string; readonly api: Api; readonly holders?: () => Promise<unknown> }
>(
  r: R,
  o: { readonly newest?: true } = {}
) => {
  /* The reach the test is handed: a test that swaps its `api` or `holders` afterwards is read through the swapped one. */
  const reach: R & { stepView?: ViewHeld<AccountHoldersRead> } = { ...r };
  /* The account's call state is read through the stand-in reach's own chain when it has one, as the wallet's view reads it. */
  const own = {
    chain: 'chain' in reach ? reach.chain : undefined,
    account: 'account' in reach ? reach.account : undefined
  };
  const holders = async (): Promise<AccountHoldersRead> => ({
    ...NOTHING_HELD,
    account: accountAddressFrom('00'.repeat(32)),
    ...((await reach.holders?.().catch(() => null)) ?? {})
  });
  const stepView = viewHeldOver((from) =>
    companyViewFor(
      serviceSource(
        checkedReadsOver((path, init) => reach.api(path, init), o.newest === true),
        r.accountId
      ),
      {
        holders,
        onChain: notRead('anchors'),
        builder: { anchorHeads: notRead('heads') },
        kept: () => treeKeptInMemory(),
        chain: {
          ...NO_OWN_CHAIN_READS,
          callState: () =>
            readsCallState(own.chain) && typeof own.account === 'string'
              ? ownChainReadsOf(own.chain, accountAddressFrom(own.account)).callState()
              : nothingRead()
        }
      },
      notRead('held records'),
      from
    )
  );
  return Object.assign(reach, { stepView });
};

/**
 * `call`, with what a view of the company reads before its first answer answered as a company with no directory filed
 * yet and no record entered: for a test whose service stands in only for what the step itself reads.
 */
export const firstReadsAnswered =
  (call: AnsweredCall): AnsweredCall =>
  async (method, path, body) => {
    if (method === 'GET' && /^\/api\/accounts\/[^/]+\/directory$/u.test(path))
      return { status: 200, body: { filings: [] } };
    if (method === 'POST' && /^\/api\/accounts\/[^/]+\/manifest\/newest$/u.test(path)) {
      return {
        status: 200,
        body: { versions: recordsAsked(body ?? '{}').map(() => 0) }
      };
    }
    return call(method, path, body);
  };

/** A step's view of `company` over `holders`, every other read of the chain refusing by name; `pause` is how a check waits for a change. */
export const viewOverHolders = (
  step: Pick<StepContext, 'viewFor'>,
  company: string,
  doors: { readonly holders: () => Promise<AccountHoldersRead>; readonly pause?: () => Promise<void> }
): ViewHeld<AccountHoldersRead> =>
  step.viewFor(
    company,
    {
      holders: doors.holders,
      onChain: notRead('anchors'),
      builder: { anchorHeads: notRead('heads') },
      pause: doors.pause ?? (async () => undefined),
      kept: () => treeKeptInMemory(),
      directory: async () => {
        throw new Error('no directory is read here');
      },
      chain: NO_OWN_CHAIN_READS
    },
    notRead('held records')
  );

/** The person's own wallet for one step: each call leaves through the runner's gate, where the step's declared moves are read. */
export const throughTheGate = (ctx: Pick<StepContext, 'sendStraight'>) =>
  theWalletSends((_tx, call) =>
    ctx.sendStraight(
      async (door) => {
        door.handedOver();
      },
      [],
      [call]
    )
  );
