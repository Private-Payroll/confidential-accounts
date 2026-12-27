/** The company, the vault and the wallet doors the tests of a private and a public deposit stand on. */
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { AccountHoldersRead } from 'midnight-identity/profile/records-key';
import type { ActIntent } from 'midnight-identity/profile/request';
import { of } from 'rxjs';
import type { Hex } from 'vaults-core/core/crypto.js';
import { aCoinPaid, callsIn, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { accountAddressFrom, vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import type { OpenedAccount } from 'vaults-web-shared/company-judges.js';
import type { Kept } from 'vaults-web-shared/in-flight-on-this-device.js';
import type { DepositInFlight } from 'vaults-web-shared/private-deposit-in-flight.js';
import type { PublicDepositsKept } from 'vaults-web-shared/public-deposits-in-flight.js';
import type { CoinsKeptHere } from 'vaults-web-shared/vault-coins-kept-here.js';
import { inFlightInMemory, standIn, THE_CHAINS_TIME } from 'vaults-web-shared/vault-operation.test-support.js';
import type { DirectoryHere } from 'vaults-web-shared/vault-page-doors.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import { vi } from 'vitest';

import { facadeOf } from '../chain/a-facade-for-balancing.test-support.js';
import type { BalanceDoors } from '../chain/deposit-paid-here.js';
import type { HeldKeyring } from '../keyring/held-keyring.js';
import { askedAsTheRunnerAsks } from './asked-as-the-runner-asks.test-support.js';
import type { CompanyChain, CompanyReach } from './company-reach.js';
import type { ActionDefinition, ActKeyring, StepContext, Words } from './definition.js';
import type { DepositReach } from './deposit-in-the-wallet.js';
import { pinnedIn } from './seats-the-words-make.test-support.js';
import { stepOverItsCall, viewOverItsApi } from './step-views.test-support.js';

const secret = newSecret();
const identity = identityFromSecret(secret);
export const LABEL = drawCompanyLabel();
export const ACCOUNT = accountAddressFrom('c0'.repeat(32));
/* The saved keys hold only the company's pin: the steps here are handed their reach of the company. */
const PINNED_ONLY: ActKeyring = {
  open: () => standIn<HeldKeyring>({ read: () => pinnedIn({ accounts: {} }, LABEL, ACCOUNT) }),
  keep: async () => undefined
};
export const VAULT = vaultAddressFrom('de'.repeat(32));
export const TOKEN: Hex = '9b'.repeat(32);
export const LEAF = 'aa'.repeat(32);
const SEAT = {
  signerId: 's1',
  signingSecret: '01'.repeat(32),
  wrappingSecret: '02'.repeat(32),
  blinding: '03'.repeat(32),
  scope: '04'.repeat(32)
};
export const HELD = { identity, secret, account: 0, wallet: { drewTheLabel: () => true } };

export const intentOf = (name: 'private-deposit' | 'public-deposit', fields: Record<string, string> = {}): ActIntent =>
  ({
    name,
    fields: {
      record: 'acc_1',
      company: LABEL,
      account: ACCOUNT,
      vault: VAULT,
      token: TOKEN,
      amount: '1500000',
      called: 'Payroll',
      ...fields
    }
  }) as ActIntent;
export const MONEY = { token: TOKEN, value: 1_500_000n };

/** The ledger's own transaction of one call of the vault creating one coin of `value` of `token`, owing it. */
export const builtTx = (value: bigint, token = TOKEN, to: string = VAULT): Unproven =>
  callsIn([[to, 'deposit']], { guaranteedOffer: aCoinPaid(value, to, 0, token) });

/** The person's own wallet as far as paying a deposit goes, every step of it written in `paid`. */
export const balance = (tx: Unproven, paid: string[]) => (): BalanceDoors => ({
  ledger: async () => ({ Transaction: { deserialize: () => tx } }),
  facade: async () =>
    facadeOf({
      shielded: {
        state: {
          subscribe: (o: { next: (s: unknown) => void }) => {
            o.next({ progress: { isConnected: true, isStrictlyComplete: () => true } });
            return { unsubscribe: () => undefined };
          }
        }
      },
      state: () => of({ activeProtocolVersion: DefaultForkSchedule.v9 }),
      adoptTransaction: (bytes: Uint8Array) => ({ adopted: bytes }),
      balanceUnboundTransaction: async () => {
        paid.push('balanced');
        return { recipe: true };
      },
      signRecipe: async (r: unknown) => r,
      finalizeRecipe: async () => ({ serialize: () => new Uint8Array([1, 2, 3]) }),
      revert: async () => {
        paid.push('reverted');
      }
    }),
  dustKeys: vi.fn<BalanceDoors['dustKeys']>(),
  signSegment: vi.fn<BalanceDoors['signSegment']>(),
  stop: async () => {
    paid.push('stopped');
  }
});

/** The wallet's own storage for deposits on their way, in memory: what is kept can be read back as a later press would. */
export const keptHere = () => {
  const inFlight = new Map<string, Kept<DepositInFlight>>();
  const publicInFlight = new Map<string, Kept<PublicDepositsKept>>();
  return {
    inFlight: inFlightInMemory(inFlight),
    publicInFlight: inFlightInMemory(publicInFlight),
    coins: standIn<CoinsKeptHere>({})
  };
};

/** One step's context: what it told the page, and what it asked the person to confirm. */
export const ctxWith = (name: 'private-deposit' | 'public-deposit', over: Partial<StepContext> = {}) => {
  const told: Record<string, unknown> = {};
  const confirmed: string[][] = [];
  const ctx = standIn<StepContext>(
    stepOverItsCall({
      intent: intentOf(name),
      asker: { origin: 'https://app.example', name: 'Payroll', rdns: 'example.payroll' },
      person: 'usr_a',
      held: HELD,
      at: { step: 2, steps: 2 },
      signal: new AbortController().signal,
      call: askedAsTheRunnerAsks({ name }).counted(async () => ({ status: 404, body: { error: 'none' } })),
      tell: (o: Record<string, unknown>) => {
        Object.assign(told, o);
      },
      confirm: async (lines: readonly Words[]) => {
        confirmed.push(lines.map((l) => l.key));
      },
      keyring: PINNED_ONLY,
      ...over
    })
  );
  return { ctx, told, confirmed };
};

/** The wallet's own builder, whose chain has not seen any deposit and whose newest block is of `blockTime`. */
export const builderAt = (blockTime = THE_CHAINS_TIME) =>
  standIn<VaultBuilderClient>({
    vaultCallOnChain: async () => ({ of: 'not-seen' }),
    accountPresence: async () => ({ held: true, blockHeight: 1, blockTime, ttl: null })
  });
export const reachOf = (over: Partial<Pick<CompanyReach, 'builder' | 'handOver'>> = {}) =>
  standIn<CompanyReach>(
    viewOverItsApi({
      accountId: 'acc_1',
      label: LABEL,
      account: ACCOUNT,
      seat: SEAT,
      leaf: LEAF,
      companyKey: '11'.repeat(32),
      api: async (path: string, init?: RequestInit): Promise<unknown> => {
        throw Object.assign(new Error(`no answer for ${init?.method ?? 'GET'} ${path}`), { status: 404 });
      },
      send: async () => ({ status: 404, body: {} }),
      holders: async () =>
        standIn<AccountHoldersRead>({
          seats: [LEAF],
          committee: [],
          threshold: 1,
          approvals: 1,
          vaultThresholds: [],
          adoptedVaults: [VAULT],
          account: ACCOUNT
        }),
      judges: standIn<CompanyReach['judges']>({
        directoryHereFor: () => async () => standIn<DirectoryHere>({ dir: { seats: [] }, leafOf: () => null }),
        filingJudgeFor: () => async () => () => null
      }),
      sealed: {},
      companyKeys: {},
      roster: async () => standIn<OpenedAccount>({ id: 'acc_1', signers: [] }),
      builder: builderAt(),
      chain: standIn<CompanyChain>({
        indexer: { indexerUri: 'https://indexer.wallet.example', indexerWsUri: 'wss://indexer.wallet.example' }
      }),
      ...over
    })
  );

/* A reach whose chain, builder and balance a test never reads. */
const unread = (): never => {
  throw new Error('this test reads nothing of the chain');
};
export const reachWith = (over: Partial<DepositReach> = {}): DepositReach => ({
  chain: unread,
  builder: unread,
  now: () => 1,
  pause: async () => undefined,
  balance: unread,
  ...over
});

/** The deposit's own steps, without the upkeep every seat action does, which has its own tests. */
export const ownSteps = (action: ActionDefinition, name: 'private-deposit' | 'public-deposit') =>
  action.steps(intentOf(name)).filter((s) => !s.title.key.startsWith('act.upkeep.'));

/** What the deposit's own steps threw first, or null when they all ran. */
export const refusalOfRun = async (
  action: ActionDefinition,
  name: 'private-deposit' | 'public-deposit',
  ctx: StepContext
): Promise<unknown> => {
  for (const s of ownSteps(action, name)) {
    const [ran] = await Promise.allSettled([s.run(ctx)]);
    if (ran.status === 'rejected') return ran.reason;
  }
  return null;
};
