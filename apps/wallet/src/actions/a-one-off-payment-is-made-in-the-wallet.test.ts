import { readFileSync } from 'node:fs';

import { CompactError } from '@midnight-ntwrk/compact-runtime';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { type ActIntent, intentShapeOf, routeOf } from 'midnight-identity/profile/request';
import { type Hex } from 'vaults-core/core/crypto.js';
import { PUBLIC_PAYMENT_SAYS } from 'vaults-core/core/movement.js';
import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import type { CompanyProver } from 'vaults-core/midnight/company-prover-record.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { holdersAdopting } from 'vaults-core/testing/account-holders-adopting.js';
import { acmeAccountOf } from 'vaults-core/testing/acme-account-of-signers.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from 'vaults-core/testing/assets.js';
import { payeeFor, unshieldedPayeeFor } from 'vaults-core/testing/payees.js';
import type * as CompanyProverHereModule from 'vaults-web-shared/company-prover-here.js';
import { type HandOver, refusedBeforeSending, refusedForItsProof } from 'vaults-web-shared/hand-over.js';
import type * as OneOffHereModule from 'vaults-web-shared/one-off-here.js';
import type * as OneOffRaisedHereModule from 'vaults-web-shared/one-off-raised-here.js';
import type * as ProposalApprovedOnDeviceModule from 'vaults-web-shared/proposal-approved-on-device.js';
import { NOT_ENOUGH_APPROVALS } from 'vaults-web-shared/proposal-approved-on-device.js';
import type * as RunChargedHereModule from 'vaults-web-shared/run-charged-here.js';
import type * as SpendingPolicyReadHereModule from 'vaults-web-shared/spending-policy-read-here.js';
import { aWorkerAnswering } from 'vaults-web-shared/testing/a-worker-that-answers-only-what-a-test-hands-it.js';
import { theWalletSends } from 'vaults-web-shared/testing/the-persons-wallet-sends.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import type * as VaultPayPrivatelyAndMergeModule from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import type * as VaultPaymentSettledModule from 'vaults-web-shared/vault-payment-settled.js';
import type * as VaultPublicPayoutModule from 'vaults-web-shared/vault-public-payout.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ACCOUNT,
  aChainServing,
  aCompanyKeyHere,
  aCompanyReachServing,
  aDirectoryWith,
  anApprovalReach,
  aOneOffPaymentReach,
  aStepContext,
  HELD,
  intent as intentNamed,
  judgesServing,
  refusedAs,
  WORDS
} from './a-company-reach.test-support.js';
import type { CompanyReach } from './company-reach.js';
import { type ActionDefinition, StepRefused, type StepStage, type Words } from './definition.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { viewOverItsApi } from './step-views.test-support.js';
import type * as UpkeepModule from './upkeep.js';
import { vaultSecretsKeptFor } from './vault-secret-kept.js';

/**
 * A one-off payment is made in one window from the wallet's own reads, with the shared code stood in: its steps, the
 * chain read that decides whether it goes on, the charge only under a policy, the payment form and the words of every stop.
 */

type RaiseAsked = Parameters<typeof OneOffRaisedHereModule.raiseOneOffHere>;
type ToPayAsked = Parameters<typeof OneOffRaisedHereModule.oneOffToPayHere>;
type ChargeAsked = Parameters<typeof RunChargedHereModule.chargeTheRunHere>;
type PayPrivatelyAsked = Parameters<typeof VaultPayPrivatelyAndMergeModule.payPrivatelyFromCompanyVault>;
type PayPubliclyAsked = Parameters<typeof VaultPublicPayoutModule.payPubliclyFromCompanyVault>;
type ApproveAsked = Parameters<typeof ProposalApprovedOnDeviceModule.approveOnDevice>;
type FoundAsked = Parameters<typeof OneOffHereModule.oneOffRaisedByHere>;
type VendorCheckedAsked = Parameters<typeof OneOffHereModule.refuseAOneOffToAnotherVendorHere>;
type PolicyAsked = Parameters<typeof SpendingPolicyReadHereModule.spendingPolicyHere>;
const t = vi.hoisted(() => ({
  /* The company's choice of where payments are proved, as this wallet reads it. */
  chosen: null as CompanyProver | null,
  standing: null as unknown,
  calls: [] as string[],
  settles: null as Error | null,
  raise: null as null | ((...a: RaiseAsked) => Promise<unknown>),
  toPay: null as null | ((...a: ToPayAsked) => Promise<unknown>),
  charge: null as null | ((...a: ChargeAsked) => Promise<unknown>),
  payPrivately: null as null | ((...a: PayPrivatelyAsked) => Promise<unknown>),
  payPublicly: null as null | ((...a: PayPubliclyAsked) => Promise<unknown>),
  approve: null as null | ((...a: ApproveAsked) => Promise<unknown>),
  found: null as null | ((...a: FoundAsked) => Promise<unknown>),
  vendorChecked: null as null | ((...a: VendorCheckedAsked) => Promise<void>),
  policy: null as null | ((...a: PolicyAsked) => Promise<unknown>)
}));
vi.mock('vaults-web-shared/one-off-raised-here.js', async (real) => ({
  ...(await real<typeof OneOffRaisedHereModule>()),
  raiseOneOffHere: (...a: RaiseAsked) => {
    t.calls.push('raise');
    return t.raise!(...a);
  },
  oneOffToPayHere: (...a: ToPayAsked) => {
    t.calls.push('to-pay');
    return t.toPay!(...a);
  }
}));
vi.mock('vaults-web-shared/company-prover-here.js', async (real) => ({
  ...(await real<typeof CompanyProverHereModule>()),
  companyProverHere: async () => ({ inForce: t.chosen === null ? null : { choice: t.chosen, seat: 'ab' } })
}));
vi.mock('vaults-web-shared/run-charged-here.js', async (real) => ({
  ...(await real<typeof RunChargedHereModule>()),
  chargeTheRunHere: (...a: ChargeAsked) => {
    t.calls.push('charge');
    return t.charge!(...a);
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
vi.mock('vaults-web-shared/vault-pay-privately-and-merge.js', async (real) => ({
  ...(await real<typeof VaultPayPrivatelyAndMergeModule>()),
  payPrivatelyFromCompanyVault: (...a: PayPrivatelyAsked) => {
    t.calls.push('pay-privately');
    return t.payPrivately!(...a);
  }
}));
vi.mock('vaults-web-shared/vault-public-payout.js', async (real) => ({
  ...(await real<typeof VaultPublicPayoutModule>()),
  payPubliclyFromCompanyVault: (...a: PayPubliclyAsked) => {
    t.calls.push('pay-publicly');
    return t.payPublicly!(...a);
  }
}));
vi.mock('vaults-web-shared/proposal-approved-on-device.js', async (real) => ({
  ...(await real<typeof ProposalApprovedOnDeviceModule>()),
  approveOnDevice: (...a: ApproveAsked) => {
    t.calls.push('approve');
    return t.approve!(...a);
  }
}));
vi.mock('vaults-web-shared/one-off-here.js', async (real) => ({
  ...(await real<typeof OneOffHereModule>()),
  oneOffsHere: async () => {
    t.calls.push('every-one-off');
    return { believed: [], unread: [] };
  },
  oneOffRaisedByHere: (...a: FoundAsked) => t.found!(...a),
  refuseAOneOffToAnotherVendorHere: (...a: VendorCheckedAsked) => {
    t.calls.push('vendor-checked');
    return t.vendorChecked!(...a);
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
vi.mock('vaults-web-shared/spending-policy-read-here.js', async (real) => ({
  ...(await real<typeof SpendingPolicyReadHereModule>()),
  spendingPolicyHere: (...a: PolicyAsked) => t.policy!(...a)
}));

const { RunNotChargedHere } = await import('vaults-web-shared/run-charged-here.js');
const { oneOffPaymentAction } = await import('./one-off-payment.js');
const { oneOffAskedOf } = await import('./one-off-payment-asked.js');
const { payDoorsFor } = await import('./one-off-payment-doors.js');
const { companyRecordsFor, pureCircuits } = await import('./company-records-in-the-wallet.js');
const { OneOffRefused } = await import('vaults-core/midnight/one-off-kind.js');
const op = await import('vaults-web-shared/vault-payment-in-flight.js');
const { StepOvertaken } = await import('vaults-web-shared/vault-step-out-refused.js');
const { NotProvedHere, madeAgainHere } = await import('vaults-web-shared/payment-proved-where-chosen.js');
const { ProofServerFailed } = await import('vaults-web-shared/proof-server-failed.js');
const { PersonPaidAlready } = await import('vaults-web-shared/line-paid-here.js');
const { LegNotRaisedHere } = await import('vaults-web-shared/leg-raise-doors.js');
const { OneOffPaidAlready, OneOffRaisedAtAnotherSeat } = await import('vaults-web-shared/one-off-under-way.js');
const { ApprovalNotOwed } = await import('vaults-web-shared/proposal-approved-on-device.js');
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

const secret = newSecret();
const identity = identityFromSecret(secret);
const LABEL = drawCompanyLabel();
const VAULT = 'de'.repeat(32) as Hex;
const CHAIN_ID = 'ab'.repeat(32);
const NET = 'undeployed' as const;
const PRIVATE_TO = payeeFor('0a'.repeat(32), NET).bech32;
const PUBLIC_TO = unshieldedPayeeFor('0b'.repeat(32), NET).bech32;
const NOW_MS = 1_800_000_000_000;
const NOW = BigInt(NOW_MS / 1000);
const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};

const intent = (fields: Record<string, string | undefined> = {}): ActIntent =>
  intentNamed('one-off-payment', {
    record: 'acc_1',
    company: LABEL,
    account: ACCOUNT,
    vault: VAULT,
    token: TEST_TOKEN,
    amount: '250',
    payee: PRIVATE_TO,
    payeeName: 'Acme Printing',
    reason: 'Business cards',
    ...fields
  });
const PROPOSAL_WITH_ITS_PAYMENT = intent({ proposal: 'prp_abcdefghijkl' });
const BARE_PROPOSAL = intent({
  vault: undefined,
  token: undefined,
  amount: undefined,
  payee: undefined,
  payeeName: undefined,
  reason: undefined,
  proposal: 'prp_abcdefghijkl'
});

const ctxWith = (i: ActIntent = intent()) => {
  const calls: string[] = [];
  const told: Record<string, unknown> = {};
  const shown: string[] = [];
  const ctx = aStepContext({
    intent: i,
    steps: 6,
    keys: pinnedIn({ accounts: {} }, LABEL, ACCOUNT),
    held: { identity, secret, account: 0 },
    call: async (method: string, path: string) => {
      calls.push(`${method} ${path}`);
      return { status: 200, body: {} };
    },
    tell: (o) => {
      Object.assign(told, o);
    },
    show: (words) => {
      shown.push(words.key);
    }
  });
  return { ctx, calls, told, shown };
};

const KEYS = aCompanyKeyHere();
const chainSays = { now: [] as RoundOnChain[] };
const standingApi = async (path: string, init?: RequestInit) => {
  t.calls.push(`api ${init?.method ?? 'GET'} ${path}`);
  /* The service's answer of where the proposal stands names the proposal asked about, unless a case says otherwise. */
  return path.endsWith('/standing')
    ? (t.standing ?? { id: 'prp_abcdefghijkl', chainId: CHAIN_ID, status: 'open' })
    : [];
};
/** One of the step's own calls handed to the person's wallet, whose answer is then lost. */
const handedToTheChain = (doors: { readonly handOver: HandOver }, circuit: string) =>
  doors.handOver.toChain!('AAAA', { kind: 'account-call', contract: ACCOUNT, circuit }).catch(() => undefined);

const reachOf = ({
  api = standingApi,
  ...over
}: Partial<CompanyReach> & { readonly api?: (path: string, init?: RequestInit) => Promise<unknown> } = {}) =>
  viewOverItsApi({
    ...aCompanyReachServing({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: SEAT,
      leaf: 'aa'.repeat(32),
      companyKey: '11'.repeat(32),
      companyKeys: KEYS,
      holders: async () => ({ ...holdersAdopting([VAULT]), seats: ['aa'.repeat(32)], account: ACCOUNT }),
      judges: judgesServing({
        directoryHereFor: () => async () => aDirectoryWith('acc_1', []),
        filingJudgeFor: () => async () => () => null,
        leavesFor: () => async () => []
      }),
      roster: async () => ({ ...acmeAccountOf('acc_1', [], ACCOUNT, LABEL), notBelieved: [], refused: [] }),
      builder: aWorkerAnswering({
        roundsOnChain: async ({ chainIds }) => {
          const next = chainSays.now.length > 1 ? chainSays.now.shift()! : chainSays.now[0]!;
          return Object.fromEntries(chainIds.map((id) => [id, next]));
        }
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
      }),
      handOver: theWalletSends(() => undefined),
      ...over
    }),
    api
  });

const action = (over: Partial<CompanyReach> = {}) =>
  oneOffPaymentAction(
    aOneOffPaymentReach({
      now: () => NOW_MS,
      pause: async () => {
        /* waits for nothing */
      },
      reachFor: async () => reachOf(over),
      assets: registryWithTestPrivateForms(),
      network: NET,
      waitMs: 3,
      everyMs: 1
    })
  );
const ORDER = (form: 'shielded' | 'unshielded', paid = false) => ({
  order: { form, vault: VAULT, payments: [{ index: 0, kind: form, leaf: 'f0'.repeat(32), paid }] },
  proposalId: 'prp_abcdefghijkl'
});
/** What the page's one-off asks, as the action reads it; throws when the action would refuse it. */
const askedOf = (i: ActIntent) => {
  const asked = oneOffAskedOf(i, NET, registryWithTestPrivateForms());
  if ('key' in asked) throw new Error(`the one-off was refused: ${asked.key}`);
  return asked;
};
const OPEN = (approvals: number, needed: number): RoundOnChain => ({ held: 'open', approvals, needed, raisedAt: 1 });
const RECORD = (over: Record<string, unknown> = {}) => ({
  proposal: { id: 'prp_abcdefghijkl', chainId: CHAIN_ID },
  vault: VAULT,
  asset: TEST_TOKEN,
  amount: 250n,
  payee: { ref: null, name: 'Acme Printing', address: PRIVATE_TO, network: NET },
  reason: 'Business cards',
  ...over
});

/** Runs the action's steps after the upkeep: the seat, then the raise or approval, the charge and the payment. */
const run = async (a: ActionDefinition, i: ActIntent = intent()) => {
  const steps = a.steps(i);
  const { ctx, told, calls } = ctxWith(i);
  const ends: unknown[] = [];
  for (const s of [steps[0]!, steps[2]!, steps[3]!, steps[4]!]) ends.push((await s.run(ctx)) ?? 'done');
  return { told, calls, ends };
};

beforeEach(() => {
  t.calls = [];
  t.chosen = null;
  t.standing = null;
  chainSays.now = [OPEN(1, 1)];
  t.raise = async () => ({ id: 'prp_abcdefghijkl', chainId: CHAIN_ID, status: 'open' });
  t.toPay = async () => ORDER('shielded');
  t.charge = async () => ({ state: 'no-policy' });
  t.payPrivately = async () => ({ txRef: 'r1' });
  t.payPublicly = async () => ({ txRef: 'r2' });
  t.approve = async () => ({});
  t.found = async () => ({ oneOff: RECORD() });
  t.vendorChecked = async () => undefined;
  t.policy = async () => ({ state: 'none' });
});

describe('the window lists what the one-off pays, to whom, and what the wallet does, before the passkey', () => {
  it("names the page's words as the page's, the form the address decides and every step as the action's own", async () => {
    const shown = await action().shown(intent());
    const keys = shown.map((l) => [l.key, l.from]);
    /* RED WHEN: the amount, the payee, the name, the reason or the vault is shown as something the wallet read itself. */
    for (const k of ['amount', 'payee', 'name', 'reason'])
      expect(keys, k).toContainEqual([`act.one-off-payment.shown.${k}`, 'page']);
    expect(keys).toContainEqual(['act.vault.shown.not-called', 'page']);
    /* RED WHEN: a private address is not shown as paid privately, or the wallet's own window and record are not shown. */
    for (const k of ['private', 'window', 'record', 'carry-out', 'nothing-else'])
      expect(keys, k).toContainEqual([`act.one-off-payment.shown.${k}`, 'action']);
    /* RED WHEN: the upkeep every seat action does is not shown before the passkey. */
    for (const k of ['may', 'rotation', 'roster', 'vaults', 'anchor'])
      expect(keys, k).toContainEqual([`act.upkeep.shown.${k}`, 'action']);
    /* RED WHEN: a public address is shown without the sentence the product says wherever a person is paid publicly. */
    expect((await action().shown(intent({ payee: PUBLIC_TO }))).map((l) => l.key)).toContain(
      'act.one-off-payment.shown.public'
    );
    expect(WORDS['act.one-off-payment.shown.public']).toContain(PUBLIC_PAYMENT_SAYS);
    /* RED WHEN: the steps are not the seat, the upkeep first, the raise, the charge, the payment and the upkeep last, in that order. */
    expect(
      action()
        .steps(intent())
        .map((s) => s.title.key)
    ).toEqual([
      'act.one-off-payment.step.seat',
      'act.upkeep.step.first',
      'act.one-off-payment.step.raise',
      'act.one-off-payment.step.charge',
      'act.one-off-payment.step.pay',
      'act.upkeep.step.last'
    ]);
    /* RED WHEN: a proposal raised elsewhere is carried on under the raise's title. */
    expect(action().steps(PROPOSAL_WITH_ITS_PAYMENT)[2]!.title.key).toBe('act.one-off-payment.step.approve');
  });

  it('refuses before anything is read a payment of nothing, an address it cannot pay, no reason, and a proposal named without the payment it should be', async () => {
    const a = action();
    expect(await a.check(intent(), HELD)).toBeNull();
    expect(await a.check(PROPOSAL_WITH_ITS_PAYMENT, HELD)).toBeNull();
    /* RED WHEN: a payment of nothing is raised. */
    expect((await a.check(intent({ amount: '0' }), HELD))?.key).toBe('act.one-off-payment.why.nothing');
    /* RED WHEN: an address this wallet cannot pay on its network is taken. */
    expect((await a.check(intent({ payee: 'not-an-address' }), HELD))?.key).toBe('act.one-off-payment.why.payee');
    /* RED WHEN: the record's own rules are not the ones that decide, so a payment with no reason is raised. */
    expect((await a.check(intent({ reason: '  ' }), HELD))?.key).toBe('act.one-off-payment.why.not-a-payment');
    /* RED WHEN: a proposal is approved and paid on one passkey with nothing of the payment named in the window. */
    expect((await a.check(BARE_PROPOSAL, HELD))?.key).toBe('act.one-off-payment.why.not-a-vault');
    expect((await a.check(intent({ proposal: 'prp_abcdefghijkl', amount: '0' }), HELD))?.key).toBe(
      'act.one-off-payment.why.nothing'
    );
    /* RED WHEN: the form is taken from anything but the address. */
    expect(askedOf(intent({ payee: PUBLIC_TO })).form).toBe('public');
  });
});

describe('at one approval it is raised, charged and paid in the same window', () => {
  it('raises in a window it sets itself, reads the chain, and carries the payment out privately', async () => {
    const { told } = await run(action());
    /* RED WHEN: the one-off is not raised, charged and paid in order at one approval, or paid publicly to a private address. */
    expect(t.calls.filter((c) => !c.startsWith('api'))).toEqual([
      'raise',
      'to-pay',
      'charge',
      'to-pay',
      'pay-privately'
    ]);
    /* RED WHEN: the page is told anything but where it got to, the approvals and how many it needs. */
    expect(told).toEqual({ state: 'paid', approvals: 1, needed: 1, charge: 'none' });
  });

  it('says when it carried on a payment already raised, and what makes a second one', async () => {
    const shownFor = async (round: object): Promise<string[]> => {
      t.raise = async () => ({ id: 'prp_abcdefghijkl', chainId: CHAIN_ID, status: 'open', ...round });
      const steps = action().steps(intent());
      const { ctx, shown } = ctxWith();
      for (const n of [0, 2]) await steps[n]!.run(ctx);
      return shown;
    };
    /* RED WHEN: a person who pressed Pay again is not told that no second payment was raised, or is told so of a first one. */
    expect(await shownFor({ carriedOn: true })).toEqual(['act.one-off-payment.carried-on']);
    expect(await shownFor({})).toEqual([]);
    expect(WORDS['act.one-off-payment.carried-on']).toMatch(/raised no second one.*with a different reason/u);
  });

  it('opens the window five minutes before now and closes it a week later, or at the end of the policy period holding now', async () => {
    let asked = null as RaiseAsked[1] | null;
    t.raise = async (_d, input) => {
      asked = input;
      return { id: 'prp_abcdefghijkl', chainId: CHAIN_ID };
    };
    await run(action());
    /* RED WHEN: the window is the page's, or not from five minutes before now to a week later. */
    expect([asked?.opensAt, asked?.closesAt]).toEqual([NOW - 300n, NOW + 7n * 86_400n]);
    /* RED WHEN: the one-off is sealed under anything but the company's keys this wallet holds. */
    expect(Object.values(asked ?? {})).toContain(KEYS);
    const terms = {
      periodStart: NOW - 86_400n,
      periodLength: 3n * 86_400n,
      periodLimit: 1000n,
      bands: [1, 2, 3, 4].map(() => ({ ceiling: 1000n, approvals: 1n }))
    };
    t.policy = async () => ({ state: 'set', policy: { terms, blinding: new Uint8Array(32) } });
    await run(action());
    /* RED WHEN: a window crossing out of the policy's period is raised, which the chain would never charge. */
    expect(asked?.closesAt).toBe(NOW + 2n * 86_400n);
    t.policy = async () => ({ state: 'set', policy: { terms: { ...terms, bands: [] }, blinding: new Uint8Array(32) } });
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    await steps[0]!.run(ctx);
    /* RED WHEN: a policy this device cannot use stops the raise with words saying something may have been sent. */
    expect((await refusedAs(steps[2]!.run(ctx))).words.key).toBe('act.one-off-payment.why.not-raised');
  });

  it("builds the raise on the account state this wallet read, never the service's", async () => {
    let doors = null as RaiseAsked[0] | null;
    t.raise = async (d) => {
      doors = d;
      return { id: 'prp_abcdefghijkl', chainId: CHAIN_ID };
    };
    await run(action());
    const state = await doors?.service.callState('acc_1');
    /* RED WHEN: the raise is built on the call state the service hands the page. */
    expect(state).toEqual({ blockHash: 'b'.repeat(64), accountState: 'AS', parameters: 'PP', account: ACCOUNT });
    expect(t.calls).not.toContain('api GET /api/accounts/acc_1/call-state');
  });

  it('pays publicly when the address is public', async () => {
    t.toPay = async () => ORDER('unshielded');
    t.payPublicly = async () => ({ txRef: 'r2' });
    await run(action(), intent({ payee: PUBLIC_TO }));
    /* RED WHEN: a public one-off is paid privately, or never paid. */
    expect(t.calls).toContain('pay-publicly');
    expect(t.calls).not.toContain('pay-privately');
  });

  it('pays nothing again when the account already records it paid', async () => {
    t.toPay = async () => ORDER('shielded', true);
    const { told } = await run(action());
    /* RED WHEN: a payment the account already records is charged or paid again. */
    expect(t.calls.filter((c) => c === 'charge' || c.startsWith('pay-'))).toEqual([]);
    expect(told['state']).toBe('already-paid');
    /* RED WHEN: a payment this wallet still keeps is left kept by the press that finds it made, so its vault is never retired. */
    expect(t.calls).toContain(`settle ${VAULT}`);
  });

  it('one the network shows made already is refused once the payment kept of it is settled, whether that could be settled or not', async () => {
    for (const settles of [null, new Error('the indexer did not answer')]) {
      t.calls.length = 0;
      t.settles = settles;
      t.raise = async () => {
        throw new OneOffPaidAlready('prp_abcdefghijkl', NOW + 60n);
      };
      const steps = action().steps(intent());
      const { ctx } = ctxWith();
      await steps[0]!.run(ctx);
      /* RED WHEN: a payment that could not be settled hides that it was made, or the kept one is not looked at. */
      expect((await refusedAs(steps[2]!.run(ctx))).words.key).toBe('act.one-off-payment.why.paid-already');
      expect(t.calls).toContain(`settle ${VAULT}`);
    }
    t.settles = null;
  });

  it('one raised before the person’s role changed names the proposal to open, and is not carried on', async () => {
    t.raise = async () => {
      throw new OneOffRaisedAtAnotherSeat('prp_abcdefghijkl');
    };
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    await steps[0]!.run(ctx);
    /* RED WHEN: the person is told to press Pay again in a minute, which changes nothing. */
    expect((await refusedAs(steps[2]!.run(ctx))).words).toEqual({
      key: 'act.one-off-payment.why.raised-at-another-seat',
      values: { proposal: 'prp_abcdefghijkl' }
    });
  });
});

describe('above one approval it stops after the proposal', () => {
  it('tells the approvals and how many it needs, and neither charges nor pays', async () => {
    chainSays.now = [OPEN(1, 2)];
    const { told } = await run(action());
    /* RED WHEN: a proposal short of its approvals is charged or paid, or the page is not told it waits. */
    expect(t.calls.filter((c) => !c.startsWith('api'))).toEqual(['raise']);
    expect(told).toEqual({ state: 'awaiting-approvals', approvals: 1, needed: 2 });
  });

  it('a raise the chain has not shown in time is refused as sent, never as nothing done', async () => {
    chainSays.now = [{ held: 'never', approvals: 0 }];
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    await steps[0]!.run(ctx);
    const e = await refusedAs(steps[2]!.run(ctx));
    /* RED WHEN: a raise that was sent and not yet seen reads as a refusal before anything was sent. */
    expect(e.words.key).toBe('act.one-off-payment.why.raise-not-seen');
  });

  it('a proposal the chain no longer holds open is refused', async () => {
    chainSays.now = [{ held: 'closed', approvals: 0 }];
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    await steps[0]!.run(ctx);
    /* RED WHEN: a proposal the account no longer holds open is charged or paid. */
    expect((await refusedAs(steps[2]!.run(ctx))).words.key).toBe('act.one-off-payment.why.closed');
  });

  it('one another window paid while this one was getting ready is told as paid, and nothing is sent', async () => {
    t.charge = async () => {
      chainSays.now = [{ held: 'closed', approvals: 1, closedBy: ['recordPaymentFromVault'] }];
      throw new RunNotChargedHere('the chain holds no open proposal for this run, so there is nothing to charge');
    };
    const { told } = await run(action());
    /* RED WHEN: a payment the account shows made is told as one that was not charged and so not paid. */
    expect(told['state']).toBe('already-paid');
    expect(t.calls).not.toContain('pay-privately');
  });

  it('is carried out as far as the account itself allows: its refusal of the charge for want of approvals stops it, never a guess', async () => {
    t.charge = async () => {
      throw new Error('the charge was not built', { cause: new CompactError(NOT_ENOUGH_APPROVALS) });
    };
    const { told } = await run(action());
    /* RED WHEN: a charge the account refuses for want of approvals is told as a failure, or is followed by a payment. */
    expect(told['state']).toBe('awaiting-approvals');
    expect(t.calls).not.toContain('pay-privately');
    chainSays.now = [{ ...OPEN(1, 1), outrun: true }];
    t.calls = [];
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    for (const i of [0, 2]) await steps[i]!.run(ctx);
    /* RED WHEN: a proposal whose hold was outrun by a removal is not tried at all, though the account may still carry it out with more approvals. */
    const e = await refusedAs(steps[3]!.run(ctx));
    expect(t.calls).toContain('charge');
    /* RED WHEN: a removal's extra approval is not named when it is what stops the charge. */
    expect(e.words.key).toBe('act.one-off-payment.why.outrun');
  });
});

describe('a proposal raised on another device is approved here, then charged and paid', () => {
  it('approves it when the chain shows it short, then carries it out once the chain shows it at its bar', async () => {
    chainSays.now = [OPEN(1, 2), OPEN(2, 2)];
    const { told } = await run(action(), PROPOSAL_WITH_ITS_PAYMENT);
    /* RED WHEN: a proposal raised elsewhere is not approved from this seat, or is paid without the chain showing its approvals. */
    expect(t.calls.filter((c) => !c.startsWith('api'))).toEqual([
      'vendor-checked',
      'approve',
      'to-pay',
      'charge',
      'to-pay',
      'pay-privately'
    ]);
    expect(told).toEqual({ state: 'paid', approvals: 2, needed: 2, charge: 'none' });
  });

  it('approves nothing at its bar, takes the account\'s "already approved" as no approval owed, and refuses what is no one-off', async () => {
    chainSays.now = [OPEN(2, 2)];
    const atItsBar = await run(action(), PROPOSAL_WITH_ITS_PAYMENT);
    /* RED WHEN: a one-off the chain shows with the approvals the account needs, by its hold and its vault's bar now, is approved again. */
    expect(t.calls).not.toContain('approve');
    expect(atItsBar.told['state']).toBe('paid');
    t.calls = [];
    chainSays.now = [OPEN(1, 2)];
    t.approve = async () => {
      throw new ApprovalNotOwed('counted');
    };
    const { told } = await run(action(), PROPOSAL_WITH_ITS_PAYMENT);
    expect(t.calls).toContain('approve');
    /* RED WHEN: a seat that approved already stops the action instead of saying the others must approve. */
    expect(told['state']).toBe('awaiting-approvals');
    t.found = async () => null;
    const steps = action().steps(PROPOSAL_WITH_ITS_PAYMENT);
    const { ctx } = ctxWith(PROPOSAL_WITH_ITS_PAYMENT);
    await steps[0]!.run(ctx);
    /* RED WHEN: a proposal the company's records do not hold as a one-off is approved or paid as one. */
    expect((await refusedAs(steps[2]!.run(ctx))).words.key).toBe('act.one-off-payment.why.not-a-one-off');
  });
});

describe('a one-off is approved and paid through the one approval for every kind', () => {
  it("approve-proposal of the one-off kind opens, checks, approves, charges and pays it exactly as the one-off's own approval does", async () => {
    const one = approveProposalAction(
      anApprovalReach({
        now: () => NOW_MS,
        pause: async () => {
          /* waits for nothing */
        },
        reachFor: async () => reachOf(),
        assets: registryWithTestPrivateForms(),
        network: NET,
        waitMs: 3,
        everyMs: 1,
        commitments: async () => MidnightCommitments,
        ...AFTER_A_REMOVAL
      })
    );
    const asked = intentNamed('approve-proposal', { ...PROPOSAL_WITH_ITS_PAYMENT.fields, kind: 'one-off' });
    expect(await one.check(asked, HELD)).toBeNull();
    chainSays.now = [OPEN(1, 2), OPEN(2, 2)];
    const { told } = await run(one, asked);
    /* RED WHEN: a one-off approved through the one approval is approved, charged or paid other than its own approval does it. */
    expect(t.calls.filter((c) => !c.startsWith('api'))).toEqual([
      'vendor-checked',
      'approve',
      'to-pay',
      'charge',
      'to-pay',
      'pay-privately'
    ]);
    expect(told).toEqual({ state: 'paid', approvals: 2, needed: 2, charge: 'none' });
    /* RED WHEN: the one approval accepts a kind no proposal of the company has, or a one-off with what it pays missing. */
    expect((await one.check({ ...asked, fields: { ...asked.fields, kind: 'payroll' } }, HELD))?.key).toBe(
      'act.approve-proposal.why.not-a-proposal'
    );
    expect((await one.check(intentNamed('approve-proposal', { ...asked.fields, amount: undefined }), HELD))?.key).toBe(
      'act.approve-proposal.why.not-a-proposal'
    );
  });
});

describe('every stop has its words, and one after a send never reads as nothing handed over', () => {
  it('a raise that may have gone, a payment not yet seen and one refused before it was sent each say so', async () => {
    const stop = async (i: number) => {
      const steps = action().steps(intent());
      const { ctx } = ctxWith();
      for (const s of steps.slice(0, i).filter((_s, n) => n !== 1)) await s.run(ctx);
      return (await refusedAs(steps[i]!.run(ctx))).words.key;
    };
    const handedOver = async (doors: RaiseAsked[0]) => {
      await handedToTheChain(doors, 'propose');
    };
    t.raise = async (doors) => {
      await handedOver(doors);
      throw new Error('the page lost the answer');
    };
    /* RED WHEN: a raise the page may have sent is refused with words saying nothing was sent. */
    expect(await stop(2)).toBe('act.one-off-payment.why.raise-may-be-sent');
    t.raise = async (doors) => {
      await handedOver(doors);
      throw Object.assign(new Error('refused. Nothing was sent.'), { nothingWasSent: true });
    };
    /* RED WHEN: a raise the service refused before sending reads as one that may be out. */
    expect(await stop(2)).toBe('act.one-off-payment.why.not-raised');
    t.raise = async () => {
      throw new Error('this device could not build it. Nothing was built or sent.');
    };
    /* RED WHEN: a raise refused while it was built, before anything was handed over, reads as one that may be out. */
    expect(await stop(2)).toBe('act.one-off-payment.why.not-raised');
    t.raise = async () => ({ id: 'prp_abcdefghijkl', chainId: CHAIN_ID });
    t.payPrivately = async () => {
      throw new op.PaymentNotYetSeen(VAULT, 'r1');
    };
    /* RED WHEN: a payment handed over and not yet seen reads as one to make again. */
    expect(await stop(4)).toBe('act.one-off-payment.why.payment-not-seen');
    t.payPrivately = async () => {
      throw new NotProvedHere({ service: 'https://prover.acme.example', why: 'no-proof' });
    };
    /* RED WHEN: a payment its service may still send is told as one nothing can come of. */
    expect(await stop(4)).toBe('act.one-off-payment.why.not-proved');
    expect(WORDS['act.one-off-payment.why.not-proved']).toBe('{says}');
    const badProof = refusedForItsProof(refusedBeforeSending(new Error('the proof was not valid')));
    for (const over of [
      new op.PaymentRefusedOnChain(VAULT, 'r1'),
      new StepOvertaken(VAULT, 'this payment'),
      badProof
    ]) {
      t.payPrivately = async (doors) => {
        await handedToTheChain(doors, 'payPrivately');
        throw over;
      };
      /* RED WHEN: a payment the chain refused, or another step overtook, is told as one that may still be on its way. */
      expect(await stop(4), over.name).toBe('act.one-off-payment.why.not-paid');
    }
  });

  it('has words for every stop it can make', () => {
    const source = readFileSync(new URL('./one-off-payment.ts', import.meta.url), 'utf8');
    const keys = [
      ...source.matchAll(/why\('([a-z-]+)'/gu),
      ...source.matchAll(/refusedAfter\(e, handed, '([a-z-]+)', '([a-z-]+)'\)/gu)
    ]
      .flatMap((m) => m.slice(1))
      .filter(Boolean);
    expect(keys.length).toBeGreaterThan(20);
    /* RED WHEN: a stop of this action has no words in the wallet, so the window shows a bare key. */
    for (const k of new Set(keys)) expect(WORDS[`act.one-off-payment.why.${k}`], k).toBeTypeOf('string');
    /* RED WHEN: a stop of the company read this action reaches has no words of its own. */
    for (const k of [
      'not-a-company',
      'no-saved-keys',
      'no-seat',
      'seat-not-held',
      'not-on-chain',
      'roster-not-opened'
    ]) {
      expect(WORDS[`act.one-off-payment.why.${k}`], k).toBeTypeOf('string');
    }
  });
});

describe('a payment whose person is found paid as it is made', () => {
  it('ends as one that was paid already, with nothing more sent', async () => {
    t.payPrivately = async () => {
      throw new PersonPaidAlready(VAULT, '0d'.repeat(32));
    };
    /* RED WHEN: a payment its proving service sent itself is told as a failure, so the person pays it some other way. */
    expect((await run(action(), intent())).told).toMatchObject({ state: 'already-paid' });
  });
});

describe('where its payments are proved', () => {
  const AT = 'https://prover.acme.example';
  const LEAF = '0d'.repeat(32);
  const provingWith = (
    fields: Readonly<Record<string, string>>,
    answer: (lines: readonly Words[]) => boolean,
    proverAnswers?: (at: string) => Promise<string | null>
  ) => {
    const { ctx, told } = ctxWith();
    const lines: string[][] = [];
    const doing: (StepStage | null)[] = [];
    const held: (number | null)[] = [];
    const doors = payDoorsFor(
      {
        ...ctx,
        intent: intent(fields),
        doing: (stage) => void doing.push(stage),
        heldByAService: (notSentHere) => void held.push(notSentHere),
        proveHereInstead: async (said) => {
          lines.push(said.map((l) => l.key));
          return answer(said);
        }
      },
      reachOf({}),
      aOneOffPaymentReach({
        now: () => NOW_MS,
        pause: async () => undefined,
        ...(proverAnswers === undefined ? {} : { proverAnswers })
      })
    );
    const pay = (fails = false) =>
      madeAgainHere(doors.proving, LEAF, () =>
        doors.proving!.proved({
          leaf: LEAF,
          secret: 's1',
          build: async (prover) => {
            if (prover !== undefined && fails) throw new ProofServerFailed('no-proof');
            return prover?.at ?? 'here';
          }
        })
      );
    return { pay, lines, doing, held, told };
  };
  const answers = async () => null;
  const ACTIONS_THAT_PAY = ['pay-run', 'one-off-payment', 'approve-proposal'];

  it("at the company's own server, which the step says while it works, and on this device where none is chosen", async () => {
    t.chosen = { prover: 'own', at: AT };
    const at = provingWith({}, () => true, answers);
    expect(await at.pay()).toEqual({ built: AT, provedAt: AT });
    /* RED WHEN: the window does not say a server is proving, or goes on saying it once it is done. */
    expect(at.doing).toEqual([{ provingAt: AT }, null]);
    /* RED WHEN: the action is not told that a server holds the payment, so a Stop says nothing of it. */
    expect(at.held).toEqual([1, null]);
    /* RED WHEN: the page is not told whether a server could still send a payment, and guesses. */
    expect(at.told).toMatchObject({ heldByAService: 0 });
    expect(ACTIONS_THAT_PAY.map((name) => intentShapeOf(name)?.outcome?.['heldByAService'])).toEqual([
      'count',
      'count',
      'count'
    ]);
    t.chosen = null;
    expect(await provingWith({}, () => true, answers).pay()).toEqual({ built: 'here' });
  });

  it("on this device when the page's box says so, and the window says it before the passkey", async () => {
    t.chosen = { prover: 'own', at: AT };
    /* RED WHEN: the box does not win over the company's choice, or can name anything but this device. */
    expect(await provingWith({ provedOn: 'device' }, () => true, answers).pay()).toEqual({ built: 'here' });
    expect(await provingWith({ provedOn: 'https://elsewhere.example' }, () => true, answers).pay()).toMatchObject({
      built: AT
    });
    const shown = async (fields: Readonly<Record<string, string>>) =>
      (await action().shown(intent(fields))).flatMap((l) => (l.key.startsWith('act.prove-here.shown') ? [l.key] : []));
    /* RED WHEN: a payment that may go to a server is approved with nothing said of it. */
    expect([await shown({ provedOn: 'device' }), await shown({})]).toEqual([
      ['act.prove-here.shown'],
      ['act.prove-here.shown-company']
    ]);
  });

  it('asks the person in words when a server fails, and never says one was sent nothing that was sent the payment', async () => {
    t.chosen = { prover: 'own', at: AT };
    const failed = provingWith({}, () => true, answers);
    expect(await failed.pay(true)).toEqual({ built: 'here' });
    expect(failed.lines).toEqual([
      [
        'act.prove-here.no-proof',
        'act.prove-here.nothing-sent-here',
        'act.prove-here.may-still-send',
        'act.prove-here.yes'
      ]
    ]);
    const unasked = provingWith({}, () => false);
    /* RED WHEN: a wallet with no way to ask a server sends it a payment, or asks its person about it. */
    expect([await unasked.pay(), unasked.lines]).toEqual([{ built: 'here' }, []]);
    const silent = provingWith(
      {},
      () => false,
      async () => 'it answered 502'
    );
    await expect(silent.pay()).rejects.toBeInstanceOf(NotProvedHere);
    expect(silent.lines).toEqual([['act.prove-here.not-answering', 'act.prove-here.yes']]);
    for (const why of [
      'not-answering',
      'not-sent',
      'answered-otherwise',
      'no-proof',
      'nothing-sent-here',
      'may-still-send',
      'yes',
      'shown'
    ])
      expect(WORDS[`act.prove-here.${why}`], why).toBeTypeOf('string');
    expect(WORDS['act.prove-here.not-answering']).toMatch(/sent nothing/u);
    expect(WORDS['act.prove-here.may-still-send']).toMatch(/could still send it .* could pay them twice/u);
  });
});

describe("the doors are the wallet's own reads and the action's listed calls", () => {
  it('sends no payment through the service, and reads the payments, the policy and the proposals from the chain and its records', async () => {
    const { ctx } = ctxWith();
    const asked: string[] = [];
    const r = reachOf({
      api: async (path: string, init?: RequestInit) => {
        asked.push(`${init?.method ?? 'GET'} ${path}`);
        return [];
      }
    });
    const doors = payDoorsFor(
      ctx,
      r,
      aOneOffPaymentReach({
        now: () => NOW_MS,
        pause: async () => {
          /* waits for nothing */
        }
      })
    );
    const records = companyRecordsFor(r, { assets: registryWithTestPrivateForms() }, await pureCircuits());
    await records.runs();
    await records.proposals!();
    const shape = intentShapeOf('one-off-payment')!;
    /* RED WHEN: a read goes through a call the action's entry does not list, which the page would refuse. */
    for (const c of asked) expect(routeOf(shape, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
    expect(asked).toEqual(['GET /api/accounts/acc_1/runs', 'GET /api/accounts/acc_1/proposals']);
    /* RED WHEN: the vault's secret is not the one this wallet keeps, or the chain is read through anything but this wallet's indexer. */
    await vaultSecretsKeptFor(r.onDevice, 'usr_a').keep(VAULT, '0e'.repeat(32), standIn<SealedPool>({ version: 1 }));
    expect((await doors.secretKeptHere!.held(VAULT)).records).toHaveLength(1);
    expect(await doors.indexer()).toEqual(r.chain.indexer);
    /* RED WHEN: the account's record of payments is read from anything but this wallet's chain read. */
    expect((await records.payments.read(['e1'])).entries).toBe(1);
    /* RED WHEN: where a proposal stands is read without this wallet's seat, so whether its approval is already counted is never said. */
    const seats: (string | undefined)[] = [];
    const seen = reachOf({
      builder: {
        ...r.builder,
        roundsOnChain: async (q) => {
          seats.push(q.seat);
          return {};
        }
      }
    });
    await companyRecordsFor(seen, { assets: registryWithTestPrivateForms() }, await pureCircuits()).roundsOnChain!([
      'ab'.repeat(32)
    ]);
    expect(seats).toEqual([SEAT.signingSecret]);
  });
});

describe("a payment to a vendor entry is asked by the entry, and approved only for the entry's own address", () => {
  const VENDOR = 'ven_0123456789abcdef0123';
  const TO_THE_VENDOR = intent({ proposal: 'prp_abcdefghijkl', vendor: VENDOR });
  const VENDORS_RECORD = RECORD({ payee: { ref: VENDOR, name: 'Acme Printing', address: PRIVATE_TO, network: NET } });

  it("takes the vendor entry beside the address, shown as the page's words, and refuses one that is not a vendor entry's id", async () => {
    /* RED WHEN: the vendor entry the page names is dropped, so the payment is raised to the address alone. */
    expect(askedOf(intent({ vendor: VENDOR })).payee.ref).toBe(VENDOR);
    expect(askedOf(intent()).payee.ref).toBeNull();
    /* RED WHEN: a vendor entry is named by anything but its id. */
    expect((await action().check(intent({ vendor: 'ven_nothex' }), HELD))?.key).toBe(
      'act.one-off-payment.why.not-a-payment'
    );
    const keys = (await action().shown(TO_THE_VENDOR)).map((l) => [l.key, l.from]);
    /* RED WHEN: the window does not show the vendor entry, or shows the page's words as the wallet's own reading. */
    expect(keys).toContainEqual(['act.one-off-payment.shown.vendor', 'page']);
    expect((await action().shown(PROPOSAL_WITH_ITS_PAYMENT)).map((l) => l.key)).not.toContain(
      'act.one-off-payment.shown.vendor'
    );
  });

  it('reads the one-off by the name its proposal gives, checks it against the vendor entry, and approves nothing it refuses', async () => {
    t.found = async () => ({ oneOff: VENDORS_RECORD });
    chainSays.now = [OPEN(1, 2), OPEN(2, 2)];
    await run(action(), TO_THE_VENDOR);
    /* RED WHEN: approving one one-off opens every one-off the company ever made. */
    expect(t.calls).not.toContain('every-one-off');
    /* RED WHEN: a one-off to a vendor entry is approved without checking it pays that entry. */
    expect(t.calls.indexOf('vendor-checked')).toBeGreaterThan(-1);
    expect(t.calls.indexOf('vendor-checked')).toBeLessThan(t.calls.indexOf('approve'));
    t.calls = [];
    t.vendorChecked = async () => {
      throw new OneOffRefused(
        'This one-off payment is not made: it pays another address than the vendor entry it names.'
      );
    };
    const steps = action().steps(TO_THE_VENDOR);
    const { ctx } = ctxWith(TO_THE_VENDOR);
    await steps[0]!.run(ctx);
    /* RED WHEN: a one-off whose address is not the vendor entry's is approved. */
    const refused = await refusedAs(steps[2]!.run(ctx));
    expect(refused.words.key).toBe('act.one-off-payment.why.not-as-shown');
    expect(t.calls).not.toContain('approve');
    /* RED WHEN: a record naming another vendor entry, or none, than the window showed is approved. */
    for (const ref of [null, 'ven_ffffffffffffffffffff']) {
      t.found = async () => ({
        oneOff: RECORD({ payee: { ref, name: 'Acme Printing', address: PRIVATE_TO, network: NET } })
      });
      const again = action().steps(TO_THE_VENDOR);
      const c = ctxWith(TO_THE_VENDOR).ctx;
      await again[0]!.run(c);
      expect((await refusedAs(again[2]!.run(c))).words.key).toBe('act.one-off-payment.why.not-as-shown');
    }
  });

  it('tells a proposal that can never match as not as shown, and one the records do not hold yet as not found', async () => {
    const refusedWith = async (read: 'found' | 'vendor', message: string, marks: object = {}) => {
      t.found = async () =>
        read === 'found'
          ? Promise.reject(Object.assign(new OneOffRefused(message), marks))
          : { oneOff: VENDORS_RECORD };
      t.vendorChecked = async () => {
        if (read === 'vendor') throw new OneOffRefused(message);
      };
      t.calls = [];
      const steps = action().steps(TO_THE_VENDOR);
      const { ctx } = ctxWith(TO_THE_VENDOR);
      await steps[0]!.run(ctx);
      const refused = await refusedAs(steps[2]!.run(ctx));
      expect(t.calls).not.toContain('approve');
      return refused.words.key;
    };
    /* RED WHEN: a proposal whose record is paid from another vault, in another currency, or filed by another seat is told as a wait. */
    for (const m of [
      'The one-off payment this proposal names is paid from another vault.',
      'The one-off payment this proposal names is paid in another currency.',
      'The one-off payment this proposal names was filed by another seat than the one that raised it.'
    ]) {
      expect(await refusedWith('found', m), m).toBe('act.one-off-payment.why.not-as-shown');
    }
    /* RED WHEN: a vendor entry that holds other keys than the payment pays is told as a wait. */
    expect(
      await refusedWith(
        'vendor',
        'This one-off payment is not made: it pays other keys than the vendor entry it names.'
      )
    ).toBe('act.one-off-payment.why.not-as-shown');
    /* RED WHEN: a record the company has not filed yet is told as a mismatch, so a signer is told not to approve what only needs time. */
    expect(
      await refusedWith('found', "The company's records hold no one-off payment by the name this proposal gives.")
    ).toBe('act.one-off-payment.why.not-found');
    /* RED WHEN: a service that is down has the person told that the payment is not in the company's records. */
    expect(await refusedWith('found', "the company's service could not be reached", { unreached: true })).toBe(
      'act.reach.why.service-unreached'
    );
  });

  it("reads the company's vendors through its own records, with the calls the action lists", async () => {
    const records = companyRecordsFor(
      reachOf(),
      { assets: registryWithTestPrivateForms(), network: NET },
      await pureCircuits()
    );
    /* RED WHEN: the wallet has no way to read the vendor entry a payment names. */
    expect(typeof records.vendors).toBe('function');
  });
});

describe('approving names the payment, and the wallet approves nothing but what it named', () => {
  it("shows the page's payment as the page's beside the proposal, and refuses a record that is not that payment", async () => {
    const keys = (await action().shown(PROPOSAL_WITH_ITS_PAYMENT)).map((l) => [l.key, l.from]);
    /* RED WHEN: the approval's window names a proposal and not the amount, payee, name, reason and vault it pays. */
    for (const k of ['proposal', 'amount', 'payee', 'name', 'reason'])
      expect(keys, k).toContainEqual([`act.one-off-payment.shown.${k}`, 'page']);
    expect(keys).toContainEqual(['act.vault.shown.not-called', 'page']);
    /* RED WHEN: the window does not say the record is opened after the passkey and must match what it shows. */
    expect(keys).toContainEqual(['act.one-off-payment.shown.matched', 'action']);
    for (const [field, other] of [
      ['amount', 251n],
      ['reason', 'Something else'],
      ['vault', 'ef'.repeat(32)],
      ['asset', 'aa'.repeat(32)]
    ] as const) {
      t.calls = [];
      t.found = async () => ({ oneOff: RECORD({ [field]: other }) });
      const steps = action().steps(PROPOSAL_WITH_ITS_PAYMENT);
      const { ctx } = ctxWith(PROPOSAL_WITH_ITS_PAYMENT);
      await steps[0]!.run(ctx);
      /* RED WHEN: a record whose payment differs from the one the window showed is approved or paid. */
      expect((await refusedAs(steps[2]!.run(ctx))).words.key, field).toBe('act.one-off-payment.why.not-as-shown');
      expect(t.calls, field).not.toContain('approve');
    }
    for (const payee of [
      { ref: null, name: 'Someone else', address: PRIVATE_TO, network: NET },
      { ref: null, name: 'Acme Printing', address: PUBLIC_TO, network: NET }
    ]) {
      t.found = async () => ({ oneOff: RECORD({ payee }) });
      const steps = action().steps(PROPOSAL_WITH_ITS_PAYMENT);
      const { ctx } = ctxWith(PROPOSAL_WITH_ITS_PAYMENT);
      await steps[0]!.run(ctx);
      /* RED WHEN: a record paying another address, or under another name, than the window showed is approved. */
      expect((await refusedAs(steps[2]!.run(ctx))).words.key, payee.name).toBe('act.one-off-payment.why.not-as-shown');
    }
  });

  it('reads the count from the chain once its approval is counted, and judges it at the bar the account applies now', async () => {
    chainSays.now = [OPEN(1, 2), OPEN(2, 2)];
    const { told } = await run(action(), PROPOSAL_WITH_ITS_PAYMENT);
    /* RED WHEN: the count read after the approval is not the chain's, so a payment at its bar is told as awaiting the others. */
    expect(told).toEqual({ state: 'paid', approvals: 2, needed: 2, charge: 'none' });
  });

  it('a standing the service answers under another proposal is refused, and nothing is approved', async () => {
    chainSays.now = [OPEN(1, 2)];
    t.standing = { id: 'prp_other', chainId: 'ee'.repeat(32), status: 'open' };
    const steps = action().steps(PROPOSAL_WITH_ITS_PAYMENT);
    const { ctx } = ctxWith(PROPOSAL_WITH_ITS_PAYMENT);
    await steps[0]!.run(ctx);
    /* RED WHEN: the service's answer about another proposal is relabelled as this one's and handed to the approval. */
    expect((await refusedAs(steps[2]!.run(ctx))).words.key).toBe('act.one-off-payment.why.not-approved');
    expect(t.calls).not.toContain('approve');
  });

  it('a one-off raised before a signer was removed, or under a vault bar since raised, waits for the approvals the account needs now', async () => {
    chainSays.now = [{ ...OPEN(2, 2), removals: 1 }];
    const removed = await run(action(), PROPOSAL_WITH_ITS_PAYMENT);
    /* RED WHEN: a one-off is judged at its hold's bar alone, though the account needs one more approval for each signer removed since it was raised. */
    expect(removed.told).toMatchObject({ state: 'awaiting-approvals', approvals: 2, needed: 3 });
    expect(t.calls).not.toContain('charge');
    t.calls = [];
    chainSays.now = [OPEN(2, 2)];
    const raised = await run(
      action({
        holders: async () => ({
          ...holdersAdopting([VAULT]),
          seats: ['aa'.repeat(32)],
          vaultThresholds: [{ vault: VAULT, threshold: 3 }],
          account: ACCOUNT
        })
      }),
      PROPOSAL_WITH_ITS_PAYMENT
    );
    /* RED WHEN: a one-off is judged at its hold's bar alone, though its vault's bar has risen since it was raised. */
    expect(raised.told).toMatchObject({ state: 'awaiting-approvals', approvals: 2, needed: 3 });
  });
});

describe('the window says only what the settlement gives', () => {
  it("never says the service is sent nothing, and shows a public payment's facts as public", async () => {
    const keys = (await action().shown(intent({ payee: PUBLIC_TO }))).map((l) => l.key);
    /* RED WHEN: a public payment's window says it is private, or leaves out the record and what it sends. */
    expect(keys).toEqual(
      expect.arrayContaining(['act.one-off-payment.shown.public', 'act.one-off-payment.shown.record'])
    );
    expect(keys).not.toContain('act.one-off-payment.shown.private');
    /* RED WHEN: the window promises the service never sees the amount, payee or name, which a public payment's transaction carries. */
    expect(WORDS['act.one-off-payment.shown.record']).not.toMatch(/never sent/u);
    expect(WORDS['act.one-off-payment.shown.record']).toMatch(/carry no amount, payee or name/u);
    /* RED WHEN: a private payment is said to hide its amount entirely, though a policy band's approvals can show its range. */
    expect(WORDS['act.one-off-payment.shown.private']).toMatch(/band/u);
    /* RED WHEN: the private one-off window does not say a payment leaving the vault is public and countable, or the public one omits the currency. */
    expect(WORDS['act.one-off-payment.shown.private']).toMatch(
      /a payment left this vault[\s\S]*count how many payments/u
    );
    expect(WORDS['act.one-off-payment.shown.public']).toMatch(/the amount and the currency/u);
    /* RED WHEN: the window says a payment is made once others approve, though a signer must carry it out. */
    expect(WORDS['act.one-off-payment.shown.carry-out']).toMatch(/running this action again/u);
    /* RED WHEN: an outrun proposal is said never to be carried out, though more approvals carry out a payment. */
    expect(WORDS['act.one-off-payment.why.outrun']).not.toMatch(/never/u);
  });

  it("shows the amount in the currency's own units and name, beside the smallest-unit figure", async () => {
    const line = (await action().shown(intent())).find((l) => l.key === 'act.one-off-payment.shown.amount')!;
    /* RED WHEN: the amount is shown only as a raw integer and a hexadecimal id, or the raw figure is lost. */
    expect(line.values).toEqual({ shown: '2.50', symbol: 'tPAY', name: 'Test Pay', amount: '250', token: TEST_TOKEN });
    expect(WORDS['act.one-off-payment.shown.amount']).toMatch(/\{shown\} \{symbol\}/u);
    /* RED WHEN: a currency the wallet does not know is shown as if it did. */
    expect((await action().shown(intent({ token: 'ab'.repeat(32) }))).map((l) => l.key)).toContain(
      'act.one-off-payment.shown.amount-raw'
    );
  });

  it("opens the window inside the policy period holding now, at its start when now is its first minutes, and closes it at that period's end", async () => {
    let asked = null as RaiseAsked[1] | null;
    t.raise = async (_d, input) => {
      asked = input;
      return { id: 'prp_abcdefghijkl', chainId: CHAIN_ID };
    };
    const policy = (periodStart: bigint) => async () => ({
      state: 'set',
      policy: {
        terms: {
          periodStart,
          periodLength: 86_400n,
          periodLimit: 1000n,
          bands: [1, 2, 3, 4].map(() => ({ ceiling: 1000n, approvals: 1n }))
        },
        blinding: new Uint8Array(32)
      }
    });
    t.policy = policy(NOW - 60n);
    await run(action());
    /* RED WHEN: in a period's first minutes the window opens in the period before, so it cannot be charged. */
    expect([asked?.opensAt, asked?.closesAt]).toEqual([NOW - 60n, NOW - 60n + 86_400n]);
    t.policy = policy(NOW + 60n - 86_400n);
    await run(action());
    /* RED WHEN: a minute before a period ends the window runs past it, or opens later than five minutes ago. */
    expect([asked?.opensAt, asked?.closesAt]).toEqual([NOW - 300n, NOW + 60n]);
    /* RED WHEN: the window's shortness near a period's end goes unsaid. */
    expect(WORDS['act.one-off-payment.shown.window']).toMatch(/shorter/u);
  });
});

describe('every step of the action runs in its order, and the company is read again after an upkeep that changed it', () => {
  it('runs the upkeep first, reads the company again for the raise, and runs the upkeep last', async () => {
    let reads = 0;
    const a = oneOffPaymentAction(
      aOneOffPaymentReach({
        now: () => NOW_MS,
        pause: async () => {
          /* waits for nothing */
        },
        reachFor: async () => {
          reads += 1;
          return reachOf();
        },
        assets: registryWithTestPrivateForms(),
        network: NET,
        waitMs: 3,
        everyMs: 1
      })
    );
    const { ctx } = ctxWith();
    for (const s of a.steps(intent())) await s.run(ctx);
    /* RED WHEN: the upkeep is not run first and last around the raise, charge and payment. */
    expect(t.calls.filter((c) => !c.startsWith('api'))).toEqual([
      'upkeep-first',
      'raise',
      'to-pay',
      'charge',
      'to-pay',
      'pay-privately',
      'upkeep-last'
    ]);
    /* RED WHEN: a raise is sealed on the company as read before an upkeep that changed its key. */
    expect(reads).toBe(2);
  });
});

describe('a step that is not reached says so, and no stop after a send reads as nothing handed over', () => {
  it('says the charge and the payment need approvals while the payment waits for them, and the charge not needed when the vault has no policy', async () => {
    /* RED WHEN: a charge that was not needed, the vault having no policy, is listed as done. */
    expect((await run(action())).ends).toEqual(['done', 'done', 'not-needed', 'done']);
    /* RED WHEN: a charge and a payment that were made are listed as anything but done. */
    t.charge = async () => ({ state: 'charged', spentBefore: 0n });
    expect((await run(action())).ends).toEqual(['done', 'done', 'done', 'done']);
    t.charge = async () => ({ state: 'no-policy' });
    /* RED WHEN: a payment short of its approvals is listed as charged or paid, or as needing neither. */
    chainSays.now = [OPEN(1, 2)];
    expect((await run(action())).ends).toEqual(['done', 'done', 'needs-approvals', 'needs-approvals']);
    chainSays.now = [OPEN(1, 1)];
    /* RED WHEN: the charge step does not say whether there was a charge. */
    expect((await run(action())).told['charge']).toBe('none');
    t.charge = async () => ({ state: 'charged', spentBefore: 0n });
    expect((await run(action())).told['charge']).toBe('charged');
  });

  it('a charge that may have gone, an approval that may have gone, and a payment the account refuses for want of approvals each say what happened', async () => {
    const stopAt = async (i: number, over: ActIntent = intent()) => {
      const steps = action().steps(over);
      const { ctx, told } = ctxWith(over);
      for (const s of [0, 2, 3, 4].filter((n) => n < i)) await steps[s]!.run(ctx);
      const e = await steps[i]!.run(ctx).then(
        () => undefined,
        (x: unknown) => x
      );
      return { key: e instanceof StepRefused ? e.words.key : undefined, told };
    };
    t.charge = async (doors) => {
      await handedToTheChain(doors, 'clearRun');
      throw new Error('the charge was not built', { cause: new CompactError(NOT_ENOUGH_APPROVALS) });
    };
    /* RED WHEN: a charge handed to the page is told as awaiting approvals, as if nothing was sent. */
    expect((await stopAt(3)).key).toBe('act.one-off-payment.why.charge-may-be-sent');
    t.charge = async () => ({ state: 'no-policy' });
    t.approve = async (doors) => {
      await handedToTheChain(doors, 'approve');
      throw new Error('the page lost the answer');
    };
    chainSays.now = [OPEN(1, 2)];
    /* RED WHEN: an approval handed to the page is told as not made. */
    expect((await stopAt(2, PROPOSAL_WITH_ITS_PAYMENT)).key).toBe('act.one-off-payment.why.approval-may-be-sent');
    t.approve = async () => ({});
    chainSays.now = [OPEN(1, 1)];
    t.payPrivately = async () => {
      throw new Error('the payment was not built', { cause: new CompactError(NOT_ENOUGH_APPROVALS) });
    };
    const short = await stopAt(4);
    /* RED WHEN: a payment the account refuses for want of approvals, with nothing handed over, is told as failed. */
    expect(short.key).toBeUndefined();
    expect(short.told['state']).toBe('awaiting-approvals');
    t.payPrivately = async () => {
      throw new op.PaymentNotAsBuilt(VAULT, 'r1', 'other');
    };
    /* RED WHEN: a payment the network shows other than as built is told as a plain failure. */
    expect((await stopAt(4)).key).toBe('act.one-off-payment.why.payment-not-as-built');
  });

  it("a one-off the records do not hold, and a proposal closed after its charge was sent, are told in the one-off's own words", async () => {
    const steps = action().steps(intent());
    const { ctx } = ctxWith();
    for (const s of [0, 2]) await steps[s]!.run(ctx);
    t.toPay = async () => {
      throw new LegNotRaisedHere('no such one-off');
    };
    /* RED WHEN: a one-off this wallet cannot find after its proposal was sent is told with payroll's "nothing was written down or sent". */
    expect((await refusedAs(steps[3]!.run(ctx))).words.key).toBe('act.one-off-payment.why.not-found');
    t.toPay = async () => ORDER('shielded');
    chainSays.now = [OPEN(1, 1), { held: 'closed', approvals: 0 }];
    t.charge = async (doors) => {
      await handedToTheChain(doors, 'clearRun');
      throw new Error("the charge was sent, and the chain your wallet reads no longer holds this run's proposal open");
    };
    const again = action().steps(intent());
    const fresh = ctxWith();
    for (const s of [0, 2]) await again[s]!.run(fresh.ctx);
    /* RED WHEN: a charge sent onto a proposal the network then shows closed is told as "did not confirm it went". */
    expect((await refusedAs(again[3]!.run(fresh.ctx))).words.key).toBe('act.one-off-payment.why.closed');
  });

  it('tells the claim and seat stops what to do next, and the window as the code sets it', () => {
    /* RED WHEN: the window is worded as opening now, though the code opens it five minutes before now. */
    expect(WORDS['act.one-off-payment.shown.window']).toMatch(/five minutes before now/u);
    /* RED WHEN: the sentence read before the passkey does not say what each of the two signatures covers. */
    expect(WORDS['act.claim-by-address.shown.proof']).toMatch(
      /signs one claim with the key of the address you were added with.*also signs a code/u
    );
    /* RED WHEN: a stop of the claim or the seat action ends at what did not happen, with nothing for the reader to do. */
    for (const [k, way] of [
      ['act.claim-by-address.why.not-a-company', /Open the invitation link again/u],
      ['act.claim-by-address.why.not-a-payee', /Ask the person who added you/u],
      ['act.claim-by-address.why.no-payslip-key', /Reload the page/u],
      ['act.claim-by-address.why.another-company', /Open the link you were sent/u],
      ['act.seat-invited.why.not-a-company', /Open the invitation link again/u],
      ['act.seat-invited.why.another-company', /Open the link you were sent/u],
      ['act.seat-invited.why.no-free-seat', /Tell the signer who invited you/u],
      ['act.seat-invited.why.taken-by-another', /Ask the signer who invited you/u],
      ['act.one-off-payment.why.payee', /Check the address/u],
      ['act.one-off-payment.why.not-a-payment', /enter the payment again/u]
    ] as const) {
      expect(WORDS[k], k).toMatch(way);
    }
  });

  it('says only true things, each with what to do next', () => {
    const w = (k: string) => WORDS[`act.one-off-payment.${k}`]!;
    /* RED WHEN: a closed proposal that may have been paid is told as never paid, with no way forward. */
    expect(w('why.closed')).toMatch(/may already have been paid/u);
    expect(w('why.closed')).toMatch(/check the vault's payments/u);
    /* RED WHEN: a stop after the proposal was sent says nothing was written down or sent. */
    expect(w('why.not-found')).not.toMatch(/Nothing was written down/u);
    /* RED WHEN: a stop shows a bare placeholder, or speaks of "this page" inside the wallet. */
    for (const k of ['why.not-a-one-off', 'why.charge-not-seen']) expect(w(k), k).not.toMatch(/\{says\}|this page/u);
    /* RED WHEN: a refusal names no way to resolve it. */
    for (const [k, way] of [
      ['why.not-a-company', /Reload the page/u],
      ['why.seat-not-held', /Ask a signer/u],
      ['why.not-on-chain', /Finish creating/u],
      ['why.not-a-vault', /enter the payment again/u],
      ['why.not-a-currency', /enter the payment again/u],
      ['why.nothing', /enter the payment again/u],
      ['why.not-as-shown', /Do not approve it/u],
      ['why.not-a-one-off', /Do not approve it/u]
    ] as const) {
      expect(w(k), k).toMatch(way);
    }
    /* RED WHEN: the window leaves out the record and its entry the page is handed to file. */
    expect(w('shown.nothing-else')).toMatch(/sealed record and its entry/u);
    /* RED WHEN: after two removals the wallet says one more approval is enough. */
    expect(w('why.outrun')).toMatch(/Each change needs one more approval/u);
    expect(w('why.outrun')).toMatch(/enough other signers/u);
    /* RED WHEN: the window says it pays a payment, or claims the amount is hidden from whoever has seen the vault's earlier payments. */
    expect(w('headline')).toMatch(/^Make a one-off payment/u);
    expect(w('shown.private')).toMatch(/earlier payments/u);
    /* RED WHEN: the window ends a payment still awaiting approvals as done, or says pressing again carries this one on in raise mode. */
    expect(w('over.awaiting')).toMatch(/Not paid yet/u);
    expect(w('over.continue')).toMatch(/second payment/u);
  });
});
