/**
 * One run of the signers' system end to end, on the real ledger: raised on a signer's device (its approval), charged to
 * its vault's period and paid, until the payment lands; the stand-ins are named where they are used.
 */
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { CompiledContract } from '@midnight-ntwrk/compact-js';
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import * as L from '@midnightntwrk/ledger-v9';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { holdersInAccountState, seatsInAccountState } from 'midnight-identity/profile/account-state';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf, readAccountAddress, readVaultAddress } from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { type ActIntent, intentShapeOf, parseAsk, routeOf } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { roundsOnChainIn } from 'vaults-web-shared/account-rounds-read.js';
import { type DeviceSigner, recordsReaderOf } from 'vaults-web-shared/deposit-on-device.js';
import {
  type AccountDeployed,
  accountDeployedIn,
  type GovernedCallOrder,
  type OpenedRound,
  raisesARun,
  spendingPolicyKeysOf
} from 'vaults-web-shared/governed-call-builder.js';
import { type GovernedCallDoors } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { payAnApprovedLeg } from 'vaults-web-shared/leg-paid-here.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { type ChargeInFlight } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import type { LegRaiseDoors } from 'vaults-web-shared/run-raised-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { chainReadThroughTheWallet, setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import { readTransaction } from 'vaults-web-shared/vault-builder.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import {
  attestedIn,
  deviceSignerFrom,
  directoryHere,
  directoryJudge,
  readersIn
} from 'vaults-web-shared/vault-page-doors.js';
import { type PaymentInFlight, type PaymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { openCompanyVaultPool } from 'vaults-web-shared/vault-pool-opened.js';
import {
  type DepositInFlight,
  depositIntoCompanyVault,
  type DepositsInFlight
} from 'vaults-web-shared/vault-private-deposit.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { vaultsReadInTheView } from 'vaults-web-shared/vaults-read-in-the-view.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  aChainServing,
  aCompanyReachServing,
  type CompanyJudges,
  HELD,
  judgesServing,
  nothingElse
} from '../../apps/wallet/src/actions/a-company-reach.test-support.js';
import { changeThresholdAction } from '../../apps/wallet/src/actions/change-threshold.js';
import { type StepContext, StepRefused } from '../../apps/wallet/src/actions/definition.js';
import { oneOffPaymentAction } from '../../apps/wallet/src/actions/one-off-payment.js';
import { pinnedIn } from '../../apps/wallet/src/actions/seats-the-words-make.test-support.js';
import { stepOverItsCall } from '../../apps/wallet/src/actions/step-views.test-support.js';
import { base64FromBytes, readWhatThePageAsks } from '../../apps/wallet/src/chain/balance-for-page.js';
import { vaultInState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { rolesInAccountState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import type { CompanyKeyHere } from '../../packages/web-shared/src/company-key-here.js';
import { companyViewFor, viewHeldOver } from '../../packages/web-shared/src/company-view.js';
import { manifestServiceOf, serviceSource } from '../../packages/web-shared/src/records-source.js';
import { treeKeptInMemory } from '../../packages/web-shared/src/tree-kept-here.js';
import { newStateBlinding, openAccount, sealAccount, sealState } from '../../src/core/account.js';
import { type Asset, StaticAssetRegistry } from '../../src/core/assets.js';
import {
  fromHex,
  type Hex,
  type newSigningKeypair,
  newWrappingKeypair,
  signingPublicKeyOf,
  toHex
} from '../../src/core/crypto.js';
import { signedFoundingState } from '../../src/core/founding-state.js';
import { NothingWasSent } from '../../src/core/jobs.js';
import type { LedgerStatus } from '../../src/core/ledger.js';
import { newProposalId } from '../../src/core/proposal-filing.js';
import { openSealedRun } from '../../src/core/run-legs.js';
import type { SeatOpening } from '../../src/core/seat-opening.js';
import { countedRightsOf } from '../../src/core/seat-rights.js';
import type { PayrollRun, RosterEmployee, SealedProposal } from '../../src/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from '../../src/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys } from '../../src/core/vault-keys.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from '../../src/core/wallet-unlock.js';
import type { PostgresStore } from '../../src/db/postgres-store.js';
import type { PostgresCompanyRecords } from '../../src/db/vault-records.js';
import { MidnightCommitments } from '../../src/midnight/commitments.js';
import { recordsKeypairFrom } from '../../src/midnight/company-nonce-secret.js';
import { DEPLOYED_CIRCUITS } from '../../src/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from '../../src/midnight/note-index.js';
import { buildRetryRun, buildRun, rootOfPayments } from '../../src/midnight/payout-tree.js';
import { companyRecordEntry } from '../../src/midnight/record-manifest.js';
import type { WireRecord } from '../../src/midnight/sealed-record-wire.js';
import { type SealedCompanyRecord, signCompanyFiling } from '../../src/midnight/sealed-record-wire.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from '../../src/midnight/vault-contract.js';
import { MemorySealedPoolStore } from '../../src/midnight/vault-pool.js';
import { companyRecordsRoutes } from '../../src/server/company-records-route.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { companyCheck } from '../../src/server/readers-route.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { runRoutes } from '../../src/server/run-routes.js';
import type { DirectoryChainRead } from '../../src/server/seat-directory-route.js';
import { seatDirectoryRoutes } from '../../src/server/seat-directory-route.js';
import { type DirectoryOf, directoryOf } from '../../src/server/seat-directory-route.js';
import { accountVerifierKeysIn } from '../../src/server/vault-chain.js';
import {
  companyVaultAt,
  mountVaultRecords,
  vaultAccountFromTheIndexer
} from '../../src/server/vault-records-authority.js';
import { keptInMemory } from '../../src/server/vault-records-kept-in-memory.test-support.js';
import { aLedgerUnderneath } from '../../src/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { accountAddressFrom } from '../../src/testing/branded-ids.js';
import { leavesOfTheContract } from '../../src/testing/directory-seats.js';
import { aServedDatabase } from '../../src/testing/fresh-store.js';
import { keptNowIn } from '../../src/testing/kept-now.js';
import { noOneOffsHere } from '../../src/testing/no-one-offs.js';
import { payeeAddressFromKeys } from '../../src/testing/payees.js';
import { portOf } from '../../src/testing/port-of.js';
import { anchoredOver, headsCheckedHere, onChainOf, roundsOnATestChain } from '../../src/testing/record-tree-double.js';
import { theMembersScope } from '../../src/testing/scopes-through-their-checks.js';
import { servedBytes } from '../../src/testing/served-state.js';
import { signedInByTheTestHeader } from '../../src/testing/signed-in-here.js';
import { vaultDetails } from '../../src/testing/vault-details.js';
import { storeReachOver, viewOver } from '../../src/testing/writes-over-a-send.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import { readProvenTransaction } from '../../src/wiring/proven-submission.js';
import { startingLedgerFrom } from '../../src/wiring/vault-submission.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
import { anAccountBornHeld } from './an-account-born-held.js';
import { inviteeSeatCall } from './an-invitee-takes-the-seat.js';
import { keysFoldedIntoTheRoster } from './keys-folded-into-the-roster.js';
import { keysOnDisk } from './keys-on-disk.js';
import {
  change,
  COMPANY_LABEL,
  invitedAddressCommitmentOf,
  invitedAddressFor,
  leafOfDevice,
  privateStateFor,
  ZERO_32
} from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';
import {
  directoryBelievedOver,
  directoryChainOver,
  directoryHereOver,
  fileOwnEntry,
  madeForTheWallet,
  mayFileUnderOver
} from './the-chain-as-a-wallet-reads-it.js';

/** Deposits or payments on their way, kept for the length of one test, sealed as the page keeps them. */
const keptOnThisDevice = <T>(kind: 'deposit' | 'payment'): KeptOnThisDevice<T> =>
  sealedOnThisDevice<T>(
    inFlightRecordsInMemory(),
    { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
    kind
  );
const inFlightInMemory = (): DepositsInFlight => keptOnThisDevice<DepositInFlight>('deposit');
const paymentsInFlight = (): PaymentsInFlight => keptOnThisDevice<PaymentInFlight>('payment');

const NET = 'undeployed';
const RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];
const ACCOUNT_ID = 'acc_paying';
const TOKEN = 'a7'.repeat(32) as Hex;
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

/** A deposit built here has no proof, which the worker's reader cannot read: the product's own reader reads it, as built. */
const readsUnproven = {
  readTransaction: async ({ transaction }: { transaction: string }) =>
    readTransaction(
      {
        ledger: {
          Transaction: {
            deserialize: (s: L.Signaturish['instance'], _p: string, b: L.Bindingish['instance'], raw: Uint8Array) =>
              L.Transaction.deserialize(s, 'pre-proof', b, raw)
          }
        }
      },
      Buffer.from(transaction, 'base64')
    )
};
const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
const vaultLedgerOf = (state: { serialize(): Uint8Array }) => vaultModule.ledger(asRuntime(state).data);
const accountLedgerOf = (state: { serialize(): Uint8Array }) => accountModule.ledger(asRuntime(state).data);
const accountCircuits = accountModule.pureCircuits;

/** The label the account below carries, as its founding signer's wallet drew it. */
const LABEL = companyLabelOf(COMPANY_LABEL);
/* The saved keys hold only the company's pin: the steps here are handed their reach of the company. */
/** The doors of a wallet step these cases never reach: reaching one fails the case by name. */
const STEP_DOORS_NOT_REACHED = {
  show: nothingElse('showing the person a step'),
  confirm: nothingElse('asking the person to confirm'),
  releaseReadKeys: nothingElse('handing a page read keys'),
  sentByTheWallet: nothingElse('sending straight to the chain'),
  seenOnTheChain: nothingElse('waiting to be seen on the chain')
};

const pinnedOnly = (account: string) => ({
  open: () => ({
    read: () => pinnedIn({ accounts: {} }, LABEL, account),
    metadata: nothingElse('reading the metadata of the keys'),
    seal: nothingElse('sealing the keys'),
    letGo: nothingElse('letting the keys go')
  }),
  keep: async () => {
    /* the pin is kept by the test, not here */
  }
});

const releasedCompanyKey = (words: string, account: string): Uint8Array => {
  const ask = parseAsk(
    unlockAsk({
      name: 'Confidential Accounts',
      rdns: 'social.lemonade.confidential-accounts',
      purpose: UNLOCK_PURPOSE,
      nonce: 'derivation-has-no-conversation',
      expiresAt: UNLOCK_WINDOW_MS,
      company: LABEL,
      account: readAccountAddress(account)
    }),
    'https://payroll.example',
    0
  );
  if (ask.kind !== 'unlock') throw new Error('not an unlock');
  return unlockKeyFor(identityFromWords(words), ask);
};

/** Any transaction the chain takes: proven or not, bound or not. */
type ChainTransaction = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;

/** A transaction a helper hands over untyped, read as the ledger's own. */
const aTransaction = (tx: unknown): ChainTransaction => {
  if (!(tx instanceof L.Transaction)) throw new Error('not a ledger transaction');
  return tx;
};

/** The name this chain files an unproven transaction under: a hash of its first identifier, the same way in and out. */
const nameOf = (tx: ChainTransaction): string => {
  try {
    return String(tx.transactionHash());
  } catch {
    return createHash('sha256').update(String(tx.identifiers()[0])).digest('hex');
  }
};

/** The ledger's own state machine, one transaction per block, signatures checked, every block's events kept. */
class Chain {
  state: L.LedgerState = L.LedgerState.blank(NET);
  everCreated = new Map<string, Set<string>>();
  /* The state each deploy left at its address, as an indexer answers for the deploy of a contract. */
  deploys = new Map<string, L.ContractState>();
  events = new Map<string, L.Event[]>();
  applied: { name: string; ok: boolean; error: string; tx: ChainTransaction }[] = [];
  apply(tx: ChainTransaction): { ok: boolean; error: string } {
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = false;
    s.enforceLimits = false;
    s.verifySignatures = true;
    const now = new Date();
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const [next, result] = this.state.apply(
      tx.wellFormed(this.state, s, now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    const ok = result.type === 'success';
    const name = nameOf(tx);
    if (ok) {
      for (const intent of tx.intents?.values() ?? []) {
        for (const action of intent.actions ?? []) {
          if ('initialState' in action && action.address !== undefined)
            this.deploys.set(String(action.address).toLowerCase(), action.initialState);
        }
      }
      /* Each transaction is its own block, so the commitment tree's root is one a later spend may prove against. */
      this.state = next.postBlockUpdate(now);
      this.events.set(name, [...result.events]);
      for (const offer of [tx.guaranteedOffer, ...(tx.fallibleOffer ? [...tx.fallibleOffer.values()] : [])]) {
        for (const out of offer?.outputs ?? []) {
          if (out.contractAddress === undefined) continue;
          const k = String(out.contractAddress).toLowerCase();
          this.everCreated.set(k, (this.everCreated.get(k) ?? new Set()).add(String(out.commitment).toLowerCase()));
        }
      }
    }
    this.applied.push({ name, ok, error: String(result.error ?? ''), tx });
    return { ok, error: String(result.error ?? '') };
  }
  contract(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null;
    }
  }
  /** The contract at `address`, which a step here has already put on the chain. */
  held(address: string): L.ContractState {
    const c = this.contract(address);
    if (c === null) throw new Error(`the chain holds no contract at ${address}`);
    return c;
  }
}

/** An event's details as the indexer serves them, each part only where the event carries it. */
const detailsOf = (c: L.EventDetails) => ({
  tag: String(c.tag),
  ...('commitment' in c && c.commitment !== undefined ? { commitment: String(c.commitment) } : {}),
  ...('contract' in c && c.contract !== undefined ? { contract: String(c.contract) } : {}),
  ...('mtIndex' in c && c.mtIndex !== undefined ? { mtIndex: c.mtIndex } : {})
});

const accountKeys = accountVerifierKeysIn(fileURLToPath(new URL('../..', import.meta.url)));

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
/* Every circuit of the account and of the vault has its verifier key on disk, and each is the key this build compiled. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = KEYS.ok;
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a private payment was not made out of a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

/** Every reach for who holds the contracts, made on the signers' side while the run goes from raise to payment. */
let committeeReads: string[] = [];
/** Whether the run is under way: before it, the vault is created and handed to the committee, which is the super admins' work. */
let underWay = false;
/** Every name a read here gives who holds a contract by: the committee, its threshold and deploy committee, and the maintenance authority. */
const WHO_HOLDS = new Set(['committee', 'threshold', 'foundingCommittee', 'maintenanceAuthority']);
/** The door the service reads a contract's state through, as `committeeReads` names it. */
const THE_SERVICES_STATE_READ = "the service's read of a contract";
/** A contract's state as the service gets it during the run, every part answered as before, with a reach for its authority recorded. */
function stateWithoutWhoHolds<T>(door: string, state: T): T {
  if (!underWay || state === null || typeof state !== 'object') return state;
  return new Proxy(state, {
    get(t, p) {
      if (typeof p === 'string' && WHO_HOLDS.has(p)) committeeReads.push(`${door}.${p}`);
      const v = Reflect.get(t, p, t);
      return typeof v === 'function' ? v.bind(t) : v;
    }
  });
}
/** A read of the account as the signers' side gets it during the run: all but who holds the contracts, a reach for which is recorded. */
function withoutWhoHolds<T extends object>(door: string, read: T): T {
  if (!underWay) return read;
  const withheld = (p: string | symbol): boolean => {
    if (typeof p !== 'string' || !WHO_HOLDS.has(p)) return false;
    committeeReads.push(`${door}.${p}`);
    return true;
  };
  return new Proxy(read, {
    get: (t, p, r) => (withheld(p) ? undefined : Reflect.get(t, p, r)),
    has: (t, p) => !withheld(p) && Reflect.has(t, p),
    ownKeys: (t) => Reflect.ownKeys(t).filter((k) => typeof k !== 'string' || !WHO_HOLDS.has(k)),
    getOwnPropertyDescriptor: (t, p) =>
      typeof p === 'string' && WHO_HOLDS.has(p) ? undefined : Reflect.getOwnPropertyDescriptor(t, p)
  });
}

describe.skipIf(!KEYS_ON_DISK)(
  "ONE RUN, RAISED, APPROVED, CHARGED AND PAID ON THE SIGNERS' DEVICES [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    let chain: Chain;
    let depositor: AWalletThatPaysPrivately;
    let server: ReturnType<express.Express['listen']>;
    let base: string;
    let store: PostgresStore;
    let served: Awaited<ReturnType<typeof aServedDatabase>>;
    const keptNow = keptNowIn(() => store);
    let viewingKey: Hex;
    let company: Hex;
    /* The account as its deploy left it: the first step of its history, which a device reads how it was deployed from. */
    let deployed: { serialize(): Uint8Array };
    let words: string;
    let me: DeviceSigner;
    let founder: AccountPrivateState;
    let founderOpening: SeatOpening;
    let signing: ReturnType<typeof newSigningKeypair>;
    let wrapping: ReturnType<typeof newWrappingKeypair>;
    let sent: string[];
    let arrivals: string[];
    let serverStores: Map<WireRecord, MemorySealedPoolStore>;
    /* The company's records of every vault's spending policy, as the seats filed them. */
    let policyRecords: SealedCompanyRecord[] = [];
    /* The company's records the service keeps, as the product's records mount keeps them: what an entry is checked against. */
    let companyRecords: PostgresCompanyRecords;
    /* The company's first state, as its founding seat signed it, made once per test. */
    let firstStateKept: ReturnType<typeof signedFoundingState> | undefined;

    const vaultZk = new NodeZkConfigProvider(new URL('../managed-vault', import.meta.url).pathname);
    const accountZk = new NodeZkConfigProvider(new URL('../managed', import.meta.url).pathname);
    /* The vault's keys with the account's served beside them by circuit name, as the worker routes them. */
    const both = new (class extends NodeZkConfigProvider<string> {
      override getZKIR(c: string) {
        return ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE.includes(c) ? accountZk.getZKIR(c) : super.getZKIR(c);
      }
      override getProverKey(c: string) {
        return ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE.includes(c) ? accountZk.getProverKey(c) : super.getProverKey(c);
      }
      override getVerifierKey(c: string) {
        return ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE.includes(c) ? accountZk.getVerifierKey(c) : super.getVerifierKey(c);
      }
    })(new URL('../managed-vault', import.meta.url).pathname);
    const vaultCompiled = (w: unknown) =>
      CompiledContract.make('Vault', vaultModule.Contract).pipe(CompiledContract.withWitnesses(w));
    const accountCompiled = CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    );
    const neverAsked = {
      check: async () => {
        throw new Error('asked to check a circuit');
      },
      prove: async () => {
        throw new Error('asked to prove a circuit');
      },
      lookupKey: async () => undefined
    };
    /* The number an ask carries, which its answer is matched to. */
    /** The worker's own handler through the page's own client, with no Worker and no prover; `over` replaces the call builder. */
    const builder = (over?: Parameters<typeof callsTheProductBuilds>[0]) => {
      const deps = async () => ({
        ledger: L,
        vault: vaultModule,
        runtimeState: runtime.ContractState,
        contracts: callsTheProductBuilds(over),
        /* The indexer the wallet names, over this chain: the only source the worker reads the vault, a step's base and its judge from. */
        chainSourceAt: () => ({
          contractState: async (v: string) => chain.contract(v),
          deployState: async (v: string) => chain.deploys.get(v.toLowerCase()) ?? null,
          transactions: { of: async () => [...chain.events.keys()].reverse() },
          events: {
            eventsOf: async (tx: CreatingTransaction) => {
              const hash = String('hash' in tx ? tx.hash : undefined);
              const events = chain.events.get(hash);
              if (events === undefined) throw new NoteIndexUnreadable('the indexer does not hold this transaction yet');
              return events.map((e) => ({ transactionHash: hash, details: detailsOf(e.content) }));
            }
          },
          atOneBlock: async (vault: string, account: string) => {
            const v = chain.contract(vault);
            const a = chain.contract(account);
            if (v === null || a === null) return null;
            return {
              blockHash: 'b1'.repeat(32),
              zswap: chain.state.zswap,
              vault: v,
              parameters: chain.state.parameters,
              account: a
            };
          }
        }),
        compiled: vaultCompiled({
          noteToSpend: () => {
            throw new Error('nothing here spends');
          },
          nonceSecret: () => {
            throw new Error('nothing here spends');
          }
        }),
        compiledWith: vaultCompiled,
        zkConfig: both,
        /* The company account beside the vault, as the worker loads it: its compiled contract, its functions and its ledger. */
        accountCompiled,
        accountZkConfig: accountZk,
        accountPure: accountModule.pureCircuits,
        accountLedger: accountModule.ledger,
        /* What a vault's account is held against before money goes in or out: the compiled account's own digests. */
        accountExpectedVk: accountModule.expectedVk,
        /* What a vault's first secret run is made again with, where its approval is built. */
        startPure: { vault: vaultModule.pureCircuits, account: accountModule.pureCircuits },
        /* What a one-off payment's leaf is made again with, where its raise is built. */
        vaultDetails,
        /* The account's keys as the worker checks them; nothing deploys an account from here, so its compiler is never asked. */
        accountKeys: {
          ...checkedAccountKeys(
            async (c) => accountZk.getVerifierKey(c),
            accountModule.expectedVk,
            (b) => new Uint8Array(createHash('sha256').update(b).digest())
          ),
          getArtifactRuntimeVersion: async (): Promise<string> => {
            throw new Error('no account is deployed here');
          }
        },
        /* Every proving file here is on disk, so there is nothing to fetch ahead of a proof. */
        provingWarmed: async () => undefined,
        /* The vault's keys as the worker checks them before reading a vault as it was born. */
        vaultKeys: checkedAccountKeys(
          async (c) => vaultZk.getVerifierKey(c),
          vaultModule.expectedVk,
          (b) => new Uint8Array(createHash('sha256').update(b).digest()),
          'the vault'
        ),
        prove: async (unproven: Provable, circuit?: string) => {
          if (circuit !== undefined) return unproven;
          if (!(unproven instanceof L.Transaction))
            throw new Error('only a deposit is proved here, and it is a ledger transaction');
          return unproven.prove(neverAsked, L.CostModel.initialCostModel());
        }
      });
      return aWorkerInThisProcess(deps, NET);
    };
    /* A proven transaction is read by the service's own reader; the unproven ones this watch makes, as themselves. */
    const readers = {
      proven: async (b: Uint8Array) => {
        try {
          return await readProvenTransaction(b);
        } catch {
          return L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', b);
        }
      },
      finished: async (b: Uint8Array) => L.Transaction.deserialize('signature', 'pre-proof', 'binding', b)
    };

    beforeEach(async () => {
      chain = new Chain();
      policyRecords = [];
      firstStateKept = undefined;
      /* The depositor's wallet holds its own private coins before anything else is on the chain. */
      depositor = aWalletThatPaysPrivately(NET);
      chain.apply(aTransaction(depositor.seedTransaction(TOKEN, [100_000n, 100_000n, 100_000n, 100_000n])));
      chain.applied.pop();
      served = await aServedDatabase();
      ({ store, records: companyRecords } = served);
      words = newWords().join(' ');
      /* The founding seat as the founding signer's device makes it: its leaf commits to their wallet's key for the company. */
      ({ device: founder, opening: founderOpening } = madeForTheWallet(
        privateStateFor(1),
        identityFromWords(words),
        LABEL
      ));
      /* The company account, created as its founding signer's browser creates one: held by their committee key from its first transaction. */
      const made = await anAccountBornHeld({
        network: NET,
        founder: identityFromWords(words),
        label: LABEL,
        foundingLeaf: hex(leafOfDevice(founder))
      });
      for (const step of [made.deploy.proven, made.insert.proven]) {
        const seeded = chain.apply(
          L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
            'signature',
            'proof',
            'pre-binding',
            step
          ).bind()
        );
        if (!seeded.ok) throw new Error(`the company account was not created: ${seeded.error}`);
        chain.applied.pop();
        if (step === made.deploy.proven) deployed = chain.held(made.deploy.address.toLowerCase());
      }
      company = made.deploy.address.toLowerCase() as Hex;
      /* The founding seat's own key signs its filings, as a device's seat key does: the one key the account seats it by. */
      signing = {
        secret: hex(founder.secretKey) as Hex,
        publicKey: signingPublicKeyOf(hex(founder.secretKey) as Hex)
      } as ReturnType<typeof newSigningKeypair>;
      wrapping = newWrappingKeypair();
      me = { signerId: 'ada', wrappingSecret: wrapping.secret, companyKey: releasedCompanyKey(words, company) };
      sent = [];
      arrivals = [];
      /* A company of one, with its roster sealed under a viewing key the page holds, as the product keeps it. */
      viewingKey = toHex(new Uint8Array(32).fill(0x5e));
      await keptNow.account(
        sealAccount(
          {
            id: ACCOUNT_ID,
            createdAt: new Date().toISOString(),
            name: 'Northwind',
            companyLabel: LABEL,
            /* The account's address, recorded on the company as the account-creation route records it once the deploy is read. */
            contractAddress: company,
            addressSource: 'chain',
            signers: [
              {
                /* The founding signer's own seat, as the chain seats it: a records key is believed only for the seat held. */
                id: 'ada',
                userId: 'ada',
                name: 'Ada',
                status: 'active',
                role: 'admin',
                leafCommitment: hex(leafOfDevice(founder)),
                signingPublicKey: signing.publicKey,
                wrappingPublicKey: wrapping.publicKey
              }
            ],
            policy: { limitsByRole: {} },
            recovery: { signerIds: ['ada'], threshold: 1 },
            wrappedKeys: []
          },
          viewingKey,
          []
        )
      );
      await keptNow.at(ACCOUNT_ID).write((ops) =>
        ops.recordAccountOpening({
          accountId: ACCOUNT_ID,
          foundingKey: made.foundingKey,
          foundingLeaf: hex(leafOfDevice(founder)),
          companyLabel: LABEL
        })
      );
      await keptNow.at(ACCOUNT_ID).write((ops) =>
        ops.recordAccountDeploy({
          accountId: ACCOUNT_ID,
          address: company,
          foundingKey: made.foundingKey,
          recordedAt: new Date().toISOString(),
          deploy: base64FromBytes(made.deploy.proven),
          insert: base64FromBytes(made.insert.proven)
        })
      );
      const app = express();
      const signedIn = signedInByTheTestHeader(() => served.sql);
      const member = companyCheck;
      /* An event as the service passes it on: its index in decimal. */
      const servedOnTheWire = (transactionHash: string, e: L.Event) => {
        const { mtIndex, ...rest } = detailsOf(e.content);
        return {
          transactionHash,
          details: { ...rest, ...(mtIndex === undefined ? {} : { mtIndex: String(mtIndex) }) }
        };
      };
      /* A state the service hands back, which this chain gave it. */
      const stateIn = (s: unknown): L.ContractState => {
        if (!(s instanceof L.ContractState)) throw new Error('not a contract state of this chain');
        return s;
      };
      const vaultChain: VaultChain = {
        contractState: async (v) => stateWithoutWhoHolds(THE_SERVICES_STATE_READ, chain.contract(v)),
        serialize: (s) => stateIn(s).serialize(),
        notesOf: (s) => [...vaultLedgerOf(stateIn(s)).notes].map((c: Uint8Array) => hex(c) as Hex),
        startingLedgerOf: (s) =>
          startingLedgerFrom(vaultLedgerOf(stateIn(s)), vaultModule.pureCircuits.copiesWrittenKey()),
        everCreated: async (v) => chain.everCreated.get(v.toLowerCase()) ?? new Set(),
        /* One moment of this chain: both contracts and the commitment tree as it stands. */
        payoutState: async (vault, account) => {
          const v = chain.contract(vault);
          const a = chain.contract(account);
          if (v === null || a === null) return null;
          const b64 = (x: { serialize(): Uint8Array }) => base64FromBytes(x.serialize());
          return {
            blockHash: 'b1'.repeat(32),
            vaultState: b64(v),
            zswapState: b64(chain.state.zswap),
            parameters: b64(chain.state.parameters),
            accountState: b64(a)
          };
        },
        /* As the indexer serves them: the transaction's own events, named by its hash. */
        eventsOf: async (tx) => (chain.events.get(tx) ?? []).map((e) => servedOnTheWire(tx, e)),
        /* The account alone at the same moment: what a raise of the company's proposals is built on. */
        accountCallState: async (account) => {
          const as = chain.contract(account);
          if (as === null) return null;
          return {
            blockHash: 'b1'.repeat(32),
            accountState: base64FromBytes(as.serialize()),
            parameters: base64FromBytes(chain.state.parameters.serialize())
          };
        },
        /* As an indexer would answer it: the one applied transaction whose events carry this output, made for this vault. */
        createdBy: async (v, commitment) => {
          for (const [name, events] of chain.events) {
            if (
              events.some(
                ({ content: c }) =>
                  c.tag === 'zswapOutput' &&
                  'commitment' in c &&
                  String(c.commitment).toLowerCase() === commitment.toLowerCase() &&
                  String(c.contract).toLowerCase() === v.toLowerCase()
              )
            ) {
              return {
                transactionHash: name as Hex,
                events: events.map((e) => servedOnTheWire(name, e))
              };
            }
          }
          return null;
        }
      };
      /* A fee payer that adds no fee, names what it finalises as the chain names it, and whose submission is the chain applying it. */
      const payer = {
        addFeeAndFinalise: async (tx: ChainTransaction) => ({ tx, transactionHash: () => nameOf(tx) }),
        submit: async (finalised: { tx: ChainTransaction }) => {
          const r = chain.apply(finalised.tx);
          if (!r.ok) throw new Error(`the chain refused it: ${r.error}`);
          return { ref: String(finalised.tx.identifiers()[0]), at: new Date().toISOString() };
        },
        release: async () => {
          /* nothing is held for a fee here */
        },
        payingFor: () => {
          /* no fee is counted here */
        },
        capacity: async () => ({ dust: 1n, night: 1n })
      };
      const ledger = new ChainLedger(
        aLedgerUnderneath({}),
        {
          network: NET,
          contractAddress: null,
          indexerUrl: 'x',
          indexerWsUrl: 'x',
          nodeUrl: 'x',
          proverUrl: 'x',
          sealedStateRoot: 'x',
          privateStateId: 'x',
          zkConfigPath: 'x',
          vaultZkConfigPath: 'x'
        },
        {
          maintenanceAuthority: { kind: 'unmaintainable' },
          compiled: {},
          customer: {
            balanceOwnLegs: async () => {
              throw new Error('no company wallet is asked');
            },
            coinPublicKey: () => '',
            encryptionPublicKey: () => '',
            release: async () => {
              /* the company's wallet holds nothing here */
            }
          },
          sponsor: payer,
          storagePassword: async () => 'x'
        }
      );
      const watched = {
        sendVault: (...args: Parameters<NonNullable<typeof ledger.sendVault>>) => {
          arrivals.push(args[2]);
          return ledger.sendVault(...args);
        }
      };
      /* The service's own read of the account for its directory: who holds the account is left out while the run is under way. */
      const directoryChain: DirectoryChainRead = async (id, seats) => {
        const read = await directoryChainOver(() => chain.contract(company))(id, seats);
        return read === null
          ? null
          : { ...read, seats: withoutWhoHolds("the service's read of the account", read.seats) };
      };
      app.use(seatDirectoryRoutes({ signedIn, member, store, chain: directoryChain }));
      /* The routes a run drawn and raised on a device is filed and relayed through, over this chain. */
      const directoryNow: DirectoryOf = (scope, also) => directoryOf(store, directoryChain, scope, also);
      app.use(runRoutes({ signedIn, member, store, directoryOf: directoryNow, wiring: () => 'simulated' }));
      app.use(
        proposalRelayRoutes({
          signedIn,
          member,
          refuseSigningSecret: (_q, _r, next) => next(),
          store,
          directoryOf: directoryNow,
          ledger: {
            wiring: 'simulated',
            status: async (): Promise<LedgerStatus | null> => {
              const l = accountLedgerOf(chain.held(company));
              return {
                assets: [],
                vaultThresholds: [],
                signerCount: Number(l.signerLeaves.size()),
                threshold: Number(l.threshold),
                openProposals: [...l.openProposals].map(([id, c]: [Uint8Array, Uint8Array]) => ({
                  id: hex(id) as Hex,
                  change: hex(c) as Hex,
                  approvals: Number(l.approvalCounts.member(id) ? l.approvalCounts.lookup(id) : 0n) + (underWay ? 1 : 0)
                })),
                movementCount: Number(l.movements.size()),
                retiredVaults: [...l.retiredAt].map(([v]) => hex(v))
              };
            },
            submitProvenCall: async (_accountId: string, bytes: Uint8Array) => {
              const tx = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', bytes);
              const r = chain.apply(tx);
              if (!r.ok) throw new NothingWasSent(`the chain refused it: ${r.error}. Nothing was sent.`);
              return { ref: nameOf(tx), at: new Date().toISOString() };
            }
          },
          recordRefusal: () => undefined,
          wiring: () => 'simulated',
          proposalIdOf: (h, salt, v) => MidnightCommitments.proposalId(h as Hex, salt as Hex, v as Hex | undefined)
        })
      );
      /* The company's proposals as the service lists them, where a vault's start finds its own. */
      app.get('/api/accounts/:id/proposals', signedIn, member, async (req, res) => {
        res.json(await keptNow.at(String(req.params.id)).read((reads) => reads.listProposals()));
      });
      app.get('/api/accounts/:id/runs', signedIn, member, async (req, res) => {
        res.json(await keptNow.at(String(req.params.id)).read((reads) => reads.listRuns()));
      });
      app.use(
        companyRecordsRoutes({
          signedIn,
          member,
          records: companyRecords,
          store,
          directoryOf: directoryNow
        })
      );
      app.use(
        companyVaultRoutes({
          signedIn,
          member,
          store,
          company: async () => ({
            address: company,
            threshold: 1,
            vaultThresholds: [],
            seats: Number(accountLedgerOf(chain.held(company)).signerLeaves.size())
          }),
          ledger: watched,
          chain: vaultChain,
          verifierKeys: async () =>
            new Map(
              await Promise.all([...VAULT_CIRCUITS].map(async (c) => [c, await vaultZk.getVerifierKey(c)] as const))
            ),
          account: {
            circuits: DEPLOYED_CIRCUITS,
            verifierKeys: accountKeys
          },
          readers
        })
      );
      serverStores = new Map(RECORDS.map((r) => [r, new MemorySealedPoolStore()]));
      mountVaultRecords(app, {
        signedIn,
        member,
        records: keptInMemory((r) => serverStores.get(r)!),
        accountOf: vaultAccountFromTheIndexer({
          queryContractState: async (a) => {
            const c = chain.contract(a);
            return c === null ? null : servedBytes(c.serialize());
          }
        }),
        vaultOf: companyVaultAt(store),
        mayFileUnder: mayFileUnderOver(store, directoryChain)
      });
      /* The company's records: every filing entered and every header kept, as the whole server serves them. */
      app.use(
        recordManifestRoutes({
          signedIn,
          member,
          store,
          directoryOf: directoryNow,
          filedAs: filedAsIn({
            company: companyRecords,
            vault: keptInMemory((r) => serverStores.get(r)!),
            runs: (scope) => store.at(scope).read((r) => r.listRuns()),
            proposals: (scope) => store.at(scope).read((r) => r.listProposals())
          })
        })
      );
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
      });
      base = `http://127.0.0.1:${portOf(server)}`;
    });
    afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

    /* ------------------------------------------------------------ the page */
    const http = async (path: string, init: { method: string; body?: unknown } = { method: 'GET' }) => {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      if (body !== undefined) sent.push(body);
      const r = await fetch(base + path, {
        method: init.method,
        ...(body === undefined ? {} : { body }),
        headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok)
        throw Object.assign(new Error(json.error ?? `status ${r.status}`), {
          status: r.status,
          nothingWasSent: json.nothingWasSent
        });
      return json;
    };
    const at = `/api/accounts/${ACCOUNT_ID}`;
    const service: VaultService = {
      keys: () => http(`${at}/vault-keys`),
      deploy: (tx) => http(`${at}/vaults`, { method: 'POST', body: { tx } }),
      handover: (vault, tx) => http(`${at}/vaults/${vault}/handover`, { method: 'POST', body: { tx } }),
      chain: (vault) => http(`${at}/vaults/${vault}/chain`),
      deposit: (vault, tx) => http(`${at}/vaults/${vault}/deposit`, { method: 'POST', body: { tx } }),
      depositPublicly: (vault, tx) => http(`${at}/vaults/${vault}/public-deposit`, { method: 'POST', body: { tx } }),
      payoutState: (vault) => http(`${at}/vaults/${vault}/payout-state`),
      payout: (vault, tx) => http(`${at}/vaults/${vault}/payout`, { method: 'POST', body: { tx } }),
      merge: (vault, tx) => http(`${at}/vaults/${vault}/merge`, { method: 'POST', body: { tx } }),
      payoutPublicly: (vault, tx) => http(`${at}/vaults/${vault}/public-payout`, { method: 'POST', body: { tx } }),
      startAccountCall: (vault, body) => http(`${at}/vaults/${vault}/start/account`, { method: 'POST', body }),
      startSecret: (vault, tx) => http(`${at}/vaults/${vault}/start/secret`, { method: 'POST', body: { tx } }),
      startCopy: (vault, tx, place) => http(`${at}/vaults/${vault}/start/copy`, { method: 'POST', body: { tx, place } })
    };
    /* The pacing every operation takes, and the company as the vault check counts it: a stand-in of three full seats and one approval. */
    const pacing = {
      sleep: async () => {
        /* nothing here waits on a clock */
      },
      waitMs: 3,
      everyMs: 1,
      vaultName: (v: string) => v,
      /* The indexer this signer's own wallet names: the worker reads the vault there, over the chain above. */
      indexer: async () => ({
        indexerUri: 'https://indexer.example/api/v3/graphql',
        indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
      }),
      approvers: async () =>
        approverRosterFrom({
          threshold: 1,
          vaultThresholds: [],
          seated: ['e1', 'e2', 'e3'].map((leaf) => ({ leaf, rights: EVERY_RIGHT })),
          adoptedVaults: [],
          companyWide: 'cc'.repeat(32)
        })
    };
    const wire: WireSend = async (path, init) => {
      if (init.body !== undefined) sent.push(init.body);
      const r = await fetch(base + path, {
        method: init.method,
        ...(init.body === undefined ? {} : { body: init.body }),
        headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };
    /* The page's own requests, as `api` makes them. */
    const api = async (path: string, init?: RequestInit) =>
      http(path, {
        method: String(init?.method ?? 'GET'),
        ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) })
      });
    /* The page's one filing call over the service's own manifest route, signed by this device's seat. */
    const enteredThrough = () =>
      recordsEnteredFor(manifestServiceOf(serviceSource(api, ACCOUNT_ID)), ACCOUNT_ID, signing.secret as Hex);
    /** How the account was deployed, read as a device reads it from the account's history (`accountDeployedIn`), never a stand-in. */
    const deployRead = (): AccountDeployed | null =>
      accountDeployedIn(
        { runtimeState: runtime.ContractState },
        [
          { kind: 'deploy', state: deployed.serialize() },
          { kind: 'call', state: chain.held(company).serialize() }
        ],
        seatsInAccountState
      );
    /** Who holds the company, its seats and the vaults it adopted, as the signer's own wallet reads them off the chain for each step. */
    const holdersRead = () => {
      const deploy = deployRead();
      if (deploy === null)
        throw new Error("the account's history does not open with its deploy, so its founding seat cannot be said");
      return {
        ...holdersInAccountState(chain.held(company).serialize(), hex(accountCircuits.policyBarKey())),
        founding: deploy.seats[0]!,
        foundingCommittee: deploy.committee
      };
    };
    /* Who filed each version, judged afresh for every read: the directory read again and the account read off the chain. */
    const records = (record: WireRecord) =>
      new HttpSealedPoolStore(
        record,
        storeReachOver(wire, ACCOUNT_ID),
        signing.secret,
        directoryJudge({
          accountId: ACCOUNT_ID,
          label: LABEL,
          viewingKey,
          filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
          holders: async () =>
            withoutWhoHolds("a device's read of the account", {
              ...holdersRead(),
              account: accountAddressFrom(company)
            }),
          attested: async () =>
            attestedIn(openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)),
          anchored: anchoredOver(api, ACCOUNT_ID, () => onChainOf([], { approvals: 1, seats: [] }, deployRead())),
          leaves: leavesOfTheContract
        })
      );
    const walletReads = async () => ({ holders: withoutWhoHolds("the wallet's read of the account", holdersRead()) });
    const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
    const wallet = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
      const asProven = {
        Transaction: {
          deserialize: (_s: string, _p: string, b: 'pre-binding', raw: Uint8Array) =>
            L.Transaction.deserialize('signature', 'pre-proof', b, raw)
        }
      };
      const read = readWhatThePageAsks(asProven, ask.transaction, ask.vault);
      /* Paid for with the stand-in wallet's own private coin, as a wallet does, then bound. */
      return {
        transaction: base64FromBytes(aTransaction(depositor.payFor(read.tx)).bind().serialize()),
        leaves: read.leaves
      };
    };

    /** A vault born held by the committee, started, its pool open, and 1,000 in it: the existing path, run to its end. */
    const aFundedVault = async (
      as: {
        readonly me: DeviceSigner;
        readonly signers: () => Promise<readonly { id: string; wrappingPublicKey: string }[]>;
      } = { me, signers }
    ): Promise<{ vault: Hex; note: { nonce: Hex; token: Hex; value: bigint } }> => {
      await keysFoldedIntoTheRoster(
        store,
        await theMembersScope(served.sql, 'ada', ACCOUNT_ID),
        viewingKey,
        LABEL,
        company,
        'ada',
        signVaultKeys(
          ACCOUNT_ID,
          'ada',
          {
            committeeKey: committeeKeyFor(identityFromWords(words), LABEL),
            recordsKey: recordsReaderOf(me.companyKey).publicKey,
            ...((st) => ({ recordsKeyStatement: st.signature as Hex, recordsKeySeat: st.seat as Hex }))(
              signRecordsKey(
                identityFromWords(words),
                LABEL,
                accountAddressFrom(company),
                me.companyKey,
                hex(leafOfDevice(founder))
              )
            )
          },
          signing.secret
        )
      );
      const poolDoors = {
        ...pacing,
        service,
        builder: builder(),
        account: readAccountAddress(company)!,
        onChain: walletReads,
        me: as.me,
        myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
        signers: as.signers,
        records
      };
      /* The founding signer's press, with who holds the account as their wallet read it off the chain just then. */
      const press = (resume?: Hex) =>
        createCompanyVault(
          {
            ...poolDoors,
            account: readAccountAddress(company)!,
            builder: builder(),
            material: {
              signingSecret: hex(founder.secretKey),
              blinding: hex(founder.blinding),
              scope: hex(founder.scope)
            },
            /* Where the vault's adoption and first secret run are written down, by the founding seat under its own filing key. */
            proposals: (({ callState, send, file, sealedProposals }) => ({
              accountId: ACCOUNT_ID,
              companyKeys: viewingKey,
              signingSecret: signing.secret as Hex,
              directory: directoryHereOver({
                viewingKey,
                api,
                accountId: ACCOUNT_ID,
                label: LABEL,
                account: company,
                accountState: () => chain.contract(company),
                deployed: () => deployed,
                roster: async () =>
                  openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)
              }),
              entered: recordsEnteredFor(
                manifestServiceOf(serviceSource(api, ACCOUNT_ID)),
                ACCOUNT_ID,
                signing.secret as Hex
              ),
              service: { callState, send, file: file!, sealedProposals: sealedProposals! }
            }))(governedCallServiceThrough(viewOver(api, ACCOUNT_ID))),
            secretReaders: {
              company: LABEL,
              read: async (v: Hex) => {
                const vaultAddress = readVaultAddress(v);
                if (vaultAddress === null) throw new Error(`not a vault's address: ${v}`);
                return {
                  ...seatsInAccountState(chain.held(company).serialize()),
                  vault: vaultInState(vaultAddress, chain.held(v).serialize())
                };
              },
              roster: async () =>
                rosterVaultKeys(
                  openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)
                ),
              /* Each reader's seat's opening, from the company's directory as this device believes it. */
              directory: directoryBelievedOver({
                viewingKey,
                api: api,
                accountId: ACCOUNT_ID,
                label: LABEL,
                account: company,
                accountState: () => chain.contract(company),
                deployed: () => deployed,
                roster: async () =>
                  openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)
              })
            }
          },
          resume
        );
      /* The founding signer's own directory entry, filed from their device: the account is the committee's from its first transaction. */
      await fileOwnEntry({
        viewingKey,
        signingSecret: signing.secret,
        api,
        accountId: ACCOUNT_ID,
        person: 'ada',
        identity: identityFromWords(words),
        label: LABEL,
        account: company,
        companyKey: me.companyKey,
        signingKey: signing.publicKey,
        seat: hex(leafOfDevice(founder)),
        opening: founderOpening,
        founding: hex(leafOfDevice(founder))
      });
      /* Deployed born held, read as it was born, adopted and started by one press: its secret set and every copy written. */
      const created = await press();
      if (created.state !== 'started') throw new Error(`the vault was not started: ${JSON.stringify(created)}`);
      const { vault } = created;
      await openCompanyVaultPool(poolDoors, vault, async () => {
        /* nothing is told the page here */
      });
      const deposited = await depositIntoCompanyVault(
        {
          ...poolDoors,
          company: LABEL,
          account: readAccountAddress(company)!,
          builder: { ...builder(), ...readsUnproven },
          pay: wallet,
          inFlight: inFlightInMemory()
        },
        vault,
        { token: TOKEN, value: 1_000n }
      );
      return { vault, note: deposited.note };
    };

    /* A run drawn, raised and approved on a signer's device, and paid from the vault; the people the device believes are a stand-in. */
    const PAY_ROW: Asset = {
      code: TOKEN,
      symbol: 'tPAY',
      name: 'Test Pay',
      decimals: 0,
      ledger: { shielded: TOKEN, unshielded: TOKEN } as Asset['ledger'],
      enabled: true,
      sortOrder: 1
    };
    const aPersonPaidPrivately = (n: number, name: string, amount: bigint): RosterEmployee => {
      const k = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      return {
        id: `emp_${n}`,
        accountId: ACCOUNT_ID,
        name,
        email: `${name.toLowerCase()}@acme.example`,
        title: 'Eng',
        asset: TOKEN,
        baseAmount: amount,
        startDate: '2026-09-01',
        status: 'active',
        wrappingPublicKey: newWrappingKeypair().publicKey,
        handedOverBy: `usr_${n}`,
        admittedBy: 'ada',
        admittedAt: '2026-09-02T00:00:00.000Z',
        selfRaised: false,
        address: payeeAddressFromKeys(
          { coinPublicKey: k.coinPublicKey as Hex, encryptionPublicKey: k.encryptionPublicKey as Hex },
          NET
        )
      };
    };
    const A_HEAD = '1c'.repeat(32) as Hex;
    /* The one seat of this company holds its approval of a proposal when the account holds that seat's marker for it. */
    const markerOfTheSeat = (id: Uint8Array): Uint8Array =>
      accountCircuits.approvalNullifierOf(Buffer.from(signing.secret, 'hex'), Buffer.from(company, 'hex'), id);
    /* Where each proposal stands, as the wallet's indexer shows this file's chain. */
    const watching = roundsOnATestChain(async () => {
      const l = accountLedgerOf(chain.held(company));
      return [...l.openProposals].map(([id]) => ({
        id: hex(id),
        approvals: Number(l.approvalCounts.member(id) ? l.approvalCounts.lookup(id) : 0n),
        approvedBy: l.approvals.member(markerOfTheSeat(id)) ? [signing.secret] : []
      }));
    });
    /** The company's records as the founding signer's device opens them: directory, people, first state, runs, proposals and chain. */
    const recordsHere = (
      people: readonly RosterEmployee[]
    ): CompanyRecordsHere & { proposals: () => Promise<SealedProposal[]> } => {
      const registry = new StaticAssetRegistry([PAY_ROW]);
      /* One first state per company: every device reads the same blinding the founding seat signed. */
      const firstState = (firstStateKept ??= signedFoundingState(
        ACCOUNT_ID,
        sealState({ entries: [] }, newStateBlinding(), viewingKey, 0),
        signing.secret
      ));
      return {
        oneOffs: noOneOffsHere(),
        directory: async (asked) =>
          directoryHere(
            {
              accountId: ACCOUNT_ID,
              label: LABEL,
              viewingKey,
              filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
              holders: async () =>
                withoutWhoHolds("a device's read of the account", {
                  ...holdersRead(),
                  account: accountAddressFrom(company)
                }),
              attested: async () =>
                attestedIn(
                  openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)
                ),
              leaves: leavesOfTheContract,
              /* The company's records over the service's own manifest route, after the batch the founding device anchored. */
              anchored: anchoredOver(api, ACCOUNT_ID, undefined, undefined, {
                seat: hex(leafOfDevice(founder)),
                signingSecret: signing.secret as Hex,
                records: [firstState],
                committee: [committeeKeyFor(identityFromWords(words), LABEL)],
                directory: (await keptNow.at(ACCOUNT_ID).read((reads) => reads.directoryFilingsOf())).slice(0, 1),
                deployed: deployRead()
              })
            },
            asked
          ),
        people: async () => ({
          people: people.map((person) => ({ person, version: 1, handedOver: true })),
          notBelieved: [],
          notPayable: []
        }),
        state: async (id) => (id === '0' ? firstState : null),
        runs: () => keptNow.at(ACCOUNT_ID).read((reads) => reads.listRuns()),
        proposals: () => keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals()),
        /* The heads of the company's records this device checked: a fixed stand-in head, since this file proves the payment. */
        checked: async () => headsCheckedHere(A_HEAD),
        roundsOnChain: (ids: readonly string[]) => watching(ids, signing.secret),
        registry,
        roundIdentity: accountCircuits,
        payments: {
          paidOnceOf: accountCircuits.paidOnceOf,
          paidMovementOf: accountCircuits.paidMovementOf,
          /* What the person's own wallet reads off the account: the entries it holds, its open proposals, how many entries in all. */
          read: async (entries) => {
            const l = accountLedgerOf(chain.held(company));
            const key = accountCircuits.payKeyCommitmentKey();
            return {
              payKeyCommitment: l.signerRoles.member(key) ? hex(l.signerRoles.lookup(key)) : null,
              held: entries.filter((e) => l.movements.member(fromHex(e))),
              openRounds: [...l.openProposals].map(([id]) => hex(id)).sort(),
              entries: Number(l.movements.size())
            };
          }
        },
        policy: async () => ({ threshold: 1, limitsByRole: {} }),
        /* Stand-in: the vault's spending-policy records are the list above; the account's map of roles is read by the wallet's own reader. */
        spendingPolicies: {
          versions: async (id) => policyRecords.filter((r) => r.id === id),
          /* Filed as the product's records mount files one: kept, then entered in the company's records by this device's seat. */
          file: async (rec) => {
            const signed = signCompanyFiling(rec, signing.secret as Hex);
            policyRecords = [...policyRecords, signed];
            await companyRecords.under(await theMembersScope(served.sql, 'ada', ACCOUNT_ID)).put(signed);
            await enteredThrough().enter([companyRecordEntry(signed)]);
          },
          me: { signerId: hex(leafOfDevice(founder)), wrappingSecret: recordsKeypairFrom(me.companyKey).secret as Hex },
          keys: async (input) => spendingPolicyKeysOf({ accountPure: accountCircuits }, input),
          grantReaders: async () => [],
          onChain: chainReadThroughTheWallet(async (asked) => ({
            roles: rolesInAccountState(chain.held(company).serialize(), asked)
          }))
        }
      };
    };
    /** The founding signer's device raising a leg: the proving is the account's own call, built from their private state with the device's order. */
    const raisingOn = (here: Awaited<ReturnType<typeof recordsHere>>): LegRaiseDoors => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({ account: company, blockHash: '00'.repeat(32), accountState: '', parameters: '' })
      },
      builder: {
        governedCall: async ({ order, opened }: { order: GovernedCallOrder; opened: OpenedRound }) => {
          if (!raisesARun(order)) throw new Error('only a run is raised on this device');
          if (opened.raiseBy === undefined) throw new Error('the proposal names no time it must be raised by');
          const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
          const staged = {
            ...founder,
            assetId: fromHex(order.half.assetId!),
            assetBlinding: fromHex(order.half.assetBlinding!),
            changeAmount: BigInt(order.half.changeAmount!),
            changeBatchDigest: fromHex(order.half.changeBatchDigest!),
            proposalSalt: fromHex(order.half.proposalSalt!)
          };
          const built = await callsTheProductBuilds().buildCall(
            accountZk,
            {
              compiledContract: accountCompiled,
              circuitId: 'propose',
              contractAddress: company,
              coinPublicKey: keys.coinPublicKey,
              network: NET,
              read: readFrom(asRuntime(chain.held(company))),
              initialPrivateState: staged,
              args: [
                ZERO_32,
                fromHex(order.run.root),
                BigInt(order.run.payees),
                BigInt(order.run.opensAt),
                BigInt(order.run.closesAt),
                BigInt(order.run.required ?? '0'),
                true,
                fromHex(order.run.vault),
                BigInt(opened.raiseBy)
              ]
            },
            keys.encryptionPublicKey
          );
          return { tx: base64FromBytes(built.private.unprovenTx.serialize()) };
        }
      },
      material: { signingSecret: signing.secret as Hex, blinding: hex(founder.blinding) as Hex },
      accountId: ACCOUNT_ID,
      records: here,
      holdings: { held: async () => ({ of: 'held', amount: 1n << 100n }), fits: async () => ({ of: 'fits' }) },
      filing: {
        seat: hex(leafOfDevice(founder)),
        keyEpoch: 0,
        salt: () => toHex(new Uint8Array(randomBytes(32))),
        newId: () => newProposalId()
      },
      company: { account: company, label: LABEL },
      runs: {
        detailsOf: vaultDetails,
        runPayload: accountCircuits.runPayload,
        proposalIdOf: accountCircuits.proposalIdOf,
        noVault: accountCircuits.noVault,
        retrySaltOf: accountCircuits.retrySaltOf,
        buildRun,
        buildRetryRun,
        rootOfPayments
      },
      assets: here.registry!,
      waitMs: 50,
      everyMs: 10,
      sleep: async () => undefined,
      /* The filings entered where this file watches them, and the anchor recorded, never proved here. */
      recorded: { entered: enteredThrough(), anchor: async () => ({ anchored: 0, head: '00'.repeat(32) }) }
    });

    /* A vault's spending policy set from a device, and runs from that vault raised, approved, charged and paid. */
    const DAY = 86_400n;
    /* Four bands of one approval each - the company has one signer - a limit of 2,000 a period, and a period ending in two hours. */
    const policyTermsAt = (now: bigint) => ({
      bands: ['1000', '10000', '100000', '1000000'].map((ceiling) => ({ ceiling, approvals: '1' })),
      periodLimit: '2000',
      periodStart: String(now + 7_200n - 30n * DAY),
      periodLength: String(30n * DAY)
    });
    /** The founding signer's device setting a policy: the governance doors over the product's routes and this chain. */
    const governingOn = (here: Awaited<ReturnType<typeof recordsHere>>) => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({
          account: company,
          blockHash: '00'.repeat(32),
          accountState: base64FromBytes(chain.held(company).serialize()),
          parameters: base64FromBytes(L.LedgerParameters.initialParameters().serialize())
        }),
        sealedProposals: async () => await keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())
      },
      builder: builder(),
      material: { signingSecret: hex(founder.secretKey), blinding: hex(founder.blinding), scope: hex(founder.scope) },
      accountId: ACCOUNT_ID,
      records: here,
      filing: {
        seat: hex(leafOfDevice(founder)),
        keyEpoch: 0,
        salt: () => toHex(new Uint8Array(randomBytes(32))),
        newId: () => newProposalId(),
        entered: enteredThrough()
      },
      approvers: pacing.approvers,
      vaultName: (v: Hex) => v,
      sleep: async () => {
        /* nothing here waits on a clock */
      },
      waitMs: 50,
      everyMs: 1
    });
    /** A second device of the signer: its own worker, its own reads, its own store for a charge on its way, and the routes. */
    const aSecondDevice = () => ({
      ...pacing,
      service,
      me,
      myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
      signers,
      records,
      account: readAccountAddress(company)!,
      onChain: walletReads,
      builder: builder(),
      inFlight: paymentsInFlight(),
      paidYet: async () => null,
      /* No seat is believed on this device, so a rebuild on the way to the payment files nothing. */
      seatHere: undefined,
      charge: (id: string, body: { tx: string; filer: string }) =>
        governedCallServiceThrough(viewOver(api, ACCOUNT_ID)).charge!(id, body),
      filer: signing.publicKey,
      chargesInFlight: sealedOnThisDevice<ChargeInFlight>(
        inFlightRecordsInMemory(),
        { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
        'charge'
      )
    });
    const paidAmongNow = async (leaves: readonly Hex[]) => {
      const l = accountLedgerOf(chain.held(company));
      return {
        known: true,
        paid: leaves.filter((leaf) => l.movements.member(accountCircuits.paidMovementOf(fromHex(leaf))))
      };
    };
    /** A run drawn on the founding signer's device for `people` and raised there in `[opensAt, closesAt)`. */
    const drawnAndRaised = async (
      people: readonly RosterEmployee[],
      period: string,
      vault: Hex,
      opensAt: bigint,
      closesAt: bigint
    ) => {
      const here = recordsHere(people);
      const drawn: PayrollRun = await drawRunHere(
        {
          view: viewOver(api, ACCOUNT_ID),
          accountId: ACCOUNT_ID,
          viewingKey,
          keyEpoch: 0,
          signingSecret: signing.secret as Hex,
          company: { account: company, label: LABEL },
          records: here,
          by: 'ada',
          registry: here.registry!,
          entered: enteredThrough()
        },
        { period }
      );
      const round = raiseRunOnDevice(raisingOn(here), {
        runId: drawn.id,
        viewingKey,
        vault,
        opensAt: String(opensAt),
        closesAt: String(closesAt)
      });
      return { drawn, round };
    };

    /** The approving device: the company's records it reads, the service's routes, and its signer's own call built from their private state. */
    const approvingOn = (here: CompanyRecordsHere): GovernedCallDoors => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({ account: company, blockHash: '00'.repeat(32), accountState: '', parameters: '' }),
        sealedProposals: async () => await keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())
      },
      builder: {
        governedCall: async ({ order, opened }: { order: GovernedCallOrder; opened: OpenedRound }) => {
          if (order.circuit !== 'approve')
            throw new Error(`this device was asked to build ${order.circuit}, and it only approves here`);
          const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
          const built = await callsTheProductBuilds().buildCall(
            accountZk,
            {
              compiledContract: accountCompiled,
              circuitId: 'approve',
              contractAddress: company,
              coinPublicKey: keys.coinPublicKey,
              network: NET,
              read: readFrom(asRuntime(chain.held(company))),
              initialPrivateState: {
                ...founder,
                runOpenings: {
                  [opened.chainId]: {
                    payload: fromHex(opened.digest),
                    vault: fromHex(opened.vault!),
                    salt: fromHex(opened.salt)
                  }
                }
              },
              args: [fromHex(order.proposal)]
            },
            keys.encryptionPublicKey
          );
          return { tx: base64FromBytes(built.private.unprovenTx.serialize()) };
        }
      },
      material: {
        signingSecret: signing.secret as Hex,
        blinding: hex(founder.blinding) as Hex,
        scope: hex(founder.scope) as Hex
      },
      accountId: ACCOUNT_ID,
      records: here,
      sleep: async () => undefined,
      waitMs: 5,
      everyMs: 1
    });

    /** A vault made, funded and given a spending policy; then a run raised at its band, approved, charged and paid, on devices alone. */
    const raisedApprovedChargedAndPaid = async () => {
      committeeReads = [];
      const { vault } = await aFundedVault();
      const now = BigInt(Math.floor(Date.now() / 1000));
      const dana = aPersonPaidPrivately(1, 'Dana', 600n);
      const set = await setSpendingPolicyOnDevice(governingOn(recordsHere([dana])), {
        viewingKey,
        vault,
        asset: TOKEN,
        terms: policyTermsAt(now)
      });
      if (set.state !== 'done')
        throw new Error("the vault's spending policy was not set, so no run here is raised at a band or charged");
      underWay = true;
      try {
        const first = await drawnAndRaised([dana], '2026-10', vault, now - 600n, now + 3_600n);
        const round = await first.round;
        const raised = openSealedRun(
          (await keptNow.at(ACCOUNT_ID).read((reads) => reads.listRuns())).find((r) => r.id === first.drawn.id)!,
          viewingKey
        );
        const leg = Object.values(raised.payout ?? {})[0]!;
        const second = recordsHere([dana]);
        const shown = await governedCallServiceThrough(viewOver(api, ACCOUNT_ID)).standing(round.id);
        /* Each step's refusal is kept rather than thrown, so every assertion below says what it found. */
        const approval = await approveOnDevice(approvingOn(second), { round: shown, viewingKey }).catch(
          (e: Error) => e
        );
        const readsBeforePaying = [...committeeReads];
        const before = chain.applied.length;
        const done = await payAnApprovedLeg(aSecondDevice(), {
          records: second,
          accountId: ACCOUNT_ID,
          runId: first.drawn.id,
          viewingKey,
          deps: {
            detailsOf: vaultDetails,
            runPayload: accountCircuits.runPayload,
            proposalIdOf: accountCircuits.proposalIdOf,
            paidAmong: paidAmongNow
          }
        }).catch((e: Error) => e);
        return {
          leg,
          approval,
          readsBeforePaying,
          done,
          landed: chain.applied.slice(before).map((a) => [a.ok, a.error]),
          paid: (await paidAmongNow([...leg.leaves] as Hex[])).paid,
          leaves: [...leg.leaves],
          reads: [...committeeReads]
        };
      } finally {
        underWay = false;
      }
    };

    it(
      'a run raised on one device, approved on another, charged to its period and paid lands its payment on the chain',
      /* Every step is a call on the real ledger: a vault made and funded, a policy set, a run raised, approved, charged and paid. */
      { timeout: 120_000 },
      async () => {
        const t = await raisedApprovedChargedAndPaid();
        /* RED WHEN: a run from a vault under a policy is raised needing none of the approvals its band needs. */
        expect.soft(t.leg.required).toBe(1n);
        /* The second device holds the same seat, reads its approval marker on the chain, and builds and sends nothing. */
        expect
          .soft(t.approval instanceof Error ? t.approval.message : 'an approval was sent')
          .toMatch(/already counts your approval of this proposal/);
        /* RED WHEN: the raise or the approval reads who holds the contracts, on a device or at the service; the payment is the next test's. */
        expect.soft(t.readsBeforePaying).toEqual([]);
        /* RED WHEN: the approvals the run was raised needing are dropped when it is charged or paid. */
        expect
          .soft(t.done instanceof Error ? t.done.message : t.done.steps.map((st) => st.kind))
          .toEqual(['charge', 'payment']);
        expect.soft(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        expect.soft(t.paid).toEqual(t.leaves);
      }
    );

    /* Opening the vault for a step out of it asks the wallet only whether the account adopted the vault, never who holds it. */
    it(
      "nothing on the signers' devices, or in the service's reads of the account, from the raise to the payment landing, reads who holds the contracts",
      { timeout: 120_000 },
      async () => {
        const t = await raisedApprovedChargedAndPaid();
        expect(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: a signer's device, or the service's read of the account for its directory, reads who holds the contracts during the run. */
        expect(t.reads.filter((r) => !r.startsWith(THE_SERVICES_STATE_READ))).toEqual([]);
      }
    );

    /* The wallet's own reach into the company as the founding signer's wallet holds it: the chain, the service's routes and the builder. */
    const theWalletsReach = async (here: Awaited<ReturnType<typeof recordsHere>>, leaf: string) => {
      const judge = directoryJudge({
        accountId: ACCOUNT_ID,
        label: LABEL,
        viewingKey,
        filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
        holders: async () => ({ ...holdersRead(), account: accountAddressFrom(company) }),
        attested: async () =>
          attestedIn(openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)),
        anchored: anchoredOver(api, ACCOUNT_ID, () => onChainOf([], { approvals: 1, seats: [] }, deployRead())),
        leaves: leavesOfTheContract
      });
      const chainIdsOnChain = (chainIds: readonly string[], seat?: string) =>
        Object.fromEntries(
          roundsOnChainIn(
            {
              accountPure: accountCircuits,
              accountLedger: accountModule.ledger,
              runtimeState: runtime.ContractState
            },
            [
              {
                kind: 'call',
                transaction: 'now',
                state: chain.held(company).serialize(),
                block: { height: 1, at: Date.now() },
                succeeded: true
              }
            ],
            chainIds,
            seat === undefined ? undefined : { account: company, signingSecret: seat }
          )
        );
      const keys: CompanyKeyHere = {
        epoch: 0,
        key: viewingKey,
        newest: 0,
        keyAt: () => viewingKey,
        sealing: () => ({ key: viewingKey, epoch: 0 }),
        seeds: [],
        answered: new Map(),
        notSealing: null
      };
      /* The step's view of the company, over the same service routes, holding who holds it as the chain does. */
      const noRead = (what: string) => async (): Promise<never> => {
        throw new Error(`this wallet's view here reads no ${what}`);
      };
      const stepView = viewHeldOver((from) =>
        companyViewFor(
          serviceSource(api, ACCOUNT_ID),
          {
            holders: async () => ({ ...holdersRead(), account: accountAddressFrom(company) }),
            onChain: noRead('anchors'),
            builder: { anchorHeads: noRead('heads') },
            kept: () => treeKeptInMemory()
          },
          noRead('held records'),
          from
        )
      );
      const walletsBuilder = {
        ...builder(),
        roundsOnChain: async ({ chainIds, seat }: { chainIds: readonly string[]; seat?: string }) =>
          chainIdsOnChain(chainIds, seat)
      };
      const reach = aCompanyReachServing({
        stepView,
        /* The company's records read through the step's view, as the wallet's reach reads them. */
        records: (asked: Parameters<ReturnType<typeof stepView.current>['records']>[0]) =>
          stepView.current().records(asked),
        accountId: ACCOUNT_ID,
        label: LABEL,
        account: accountAddressFrom(company),
        leaf,
        companyKey: toHex(me.companyKey),
        seat: {
          signerId: 'ada',
          signingSecret: signing.secret,
          wrappingSecret: wrapping.secret,
          blinding: hex(founder.blinding),
          scope: hex(founder.scope)
        },
        api,
        send: wire,
        stepTo: () => {
          /* the steps are not shown here */
        },
        holders: async () => ({ ...holdersRead(), account: accountAddressFrom(company) }),
        sealed: (await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount())) ?? undefined,
        served: () => viewingKey,
        companyKeys: keys,
        roster: async () => ({
          ...openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey),
          notBelieved: [],
          refused: []
        }),
        judges: judgesServing({
          directoryHereFor: () => here.directory,
          filingJudgeFor: () => judge,
          leavesFor: () => leavesOfTheContract,
          rosterReadsFor: () => ({
            filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
            holders: async () => ({ ...holdersRead(), account: accountAddressFrom(company) }),
            anchored: anchoredOver(api, ACCOUNT_ID, () => onChainOf([], { approvals: 1, seats: [] }, deployRead())),
            leaves: leavesOfTheContract
          })
        }),
        builder: walletsBuilder,
        vaultsHere: vaultsReadInTheView(() => stepView.current(), walletsBuilder),
        chain: aChainServing({
          indexer: {
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          },
          holders: async () => ({ ...holdersRead(), account: accountAddressFrom(company) }),
          callState: async () => ({
            blockHash: '00'.repeat(32),
            accountState: base64FromBytes(chain.held(company).serialize()),
            parameters: base64FromBytes(L.LedgerParameters.initialParameters().serialize())
          }),
          payments: async (_a: string, _l: string, entries: readonly string[]) => {
            const l = accountLedgerOf(chain.held(company));
            return {
              payKeyCommitment: null,
              held: entries.filter((e) => l.movements.member(fromHex(e))),
              openRounds: [],
              entries: Number(l.movements.size())
            };
          },
          roles: async (_a: string, _l: string, asked: readonly string[]) =>
            rolesInAccountState(chain.held(company).serialize(), asked)
        })
      });
      return reach;
    };

    /* The wallet's own one-off payment, run step by step as the wallet runs it, over the same ledger and service routes. */
    const oneOffInTheWallet = async () => {
      const here = recordsHere([]);
      const leaf = hex(leafOfDevice(founder));
      const signer = deviceSignerFrom(leaf, toHex(me.companyKey) as Hex);
      const { vault } = await aFundedVault({ me: signer, signers: () => readersIn(here.directory).signers() });
      const now = BigInt(Math.floor(Date.now() / 1000));
      const set = await setSpendingPolicyOnDevice(governingOn(here), {
        viewingKey,
        vault,
        asset: TOKEN,
        terms: policyTermsAt(now)
      });
      if (set.state !== 'done')
        throw new Error("the vault's spending policy was not set, so the one-off is not charged");
      await companyRecords.under(await theMembersScope(served.sql, 'ada', ACCOUNT_ID)).put(firstStateKept!);
      const calls: string[] = [];
      const told: Record<string, unknown> = {};
      const reach = await theWalletsReach(here, leaf);
      const payeeKeys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const payee = payeeAddressFromKeys(
        { coinPublicKey: payeeKeys.coinPublicKey as Hex, encryptionPublicKey: payeeKeys.encryptionPublicKey as Hex },
        NET
      ).bech32;
      const action = oneOffPaymentAction({
        chain: () => reach.chain,
        builder: () => reach.builder,
        now: () => Date.now(),
        pause: async () => {
          /* nothing here waits */
        },
        secrets: () => ({
          held: async () => null,
          keep: async () => {
            /* no secret outlives the call here */
          },
          drop: async () => {
            /* nothing was kept */
          }
        }),
        reachFor: async () => reach,
        kept: () => ({
          payments: paymentsInFlight(),
          charges: sealedOnThisDevice<ChargeInFlight>(
            inFlightRecordsInMemory(),
            { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
            'charge'
          )
        }),
        assets: new StaticAssetRegistry([PAY_ROW]),
        network: NET,
        waitMs: 50,
        everyMs: 1
      });
      const intent: ActIntent = {
        name: 'one-off-payment',
        fields: {
          record: ACCOUNT_ID,
          company: LABEL,
          account: company,
          vault,
          token: TOKEN,
          amount: '250',
          payee,
          payeeName: 'Acme Printing',
          reason: 'Business cards'
        }
      };
      const ctx: StepContext = stepOverItsCall({
        ...STEP_DOORS_NOT_REACHED,
        intent,
        asker: { origin: 'https://payroll.example', name: 'Payroll', rdns: 'example.payroll' },
        person: 'ada',
        held: HELD,
        at: { step: 1, steps: 6 },
        signal: new AbortController().signal,
        relay: async () => {
          throw new Error('the one-off hands nothing over but through its calls');
        },
        call: async (method: string, path: string, body?: string) => {
          calls.push(`${method} ${path}`);
          if (body !== undefined) sent.push(body);
          const r = await fetch(base + path, {
            method,
            ...(body === undefined ? {} : { body }),
            headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        },
        tell: (o: Record<string, unknown>) => {
          Object.assign(told, o);
        },
        keyring: pinnedOnly(company)
      });
      const before = chain.applied.length;
      const known = new Set((await keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())).map((p) => p.id));
      const refused = await (async () => {
        if ((await action.check(intent, HELD)) !== null) return 'checked';
        const steps = action.steps(intent);
        for (const i of [0, 2, 3, 4]) await steps[i]!.run(ctx);
        return null;
      })().catch((e: unknown) => (e instanceof StepRefused ? e.words : String(e)));
      const proposal = (await keptNow.at(ACCOUNT_ID).read((reads) => reads.listProposals())).find(
        (p) => !known.has(p.id)
      );
      const open = accountLedgerOf(chain.held(company)).openProposals;
      return {
        refused,
        told,
        calls,
        vault,
        payee,
        proposal,
        landed: chain.applied.slice(before).map((a) => [a.ok, a.error]),
        payments: vaultLedgerOf(chain.held(vault)).payments as bigint,
        charged:
          proposal === undefined || !open.member(fromHex(proposal.chainId))
            ? null
            : hex(open.lookup(fromHex(proposal.chainId))) === hex(accountCircuits.clearedMark())
      };
    };

    /* Needs contracts/managed/keys and contracts/managed-vault/keys, as this file's other cases do: `npm run compact`, then `npm run compact:vault -- --full`, build them. */
    it(
      "a one-off payment made in the wallet's own action at one approval is raised, charged to its period and paid on the chain",
      { timeout: 120_000 },
      async () => {
        sent = [];
        const t = await oneOffInTheWallet();
        /* RED WHEN: the wallet has no one-off payment action, or a step of it stops. */
        expect.soft(t.refused).toBeNull();
        expect.soft(t.told).toMatchObject({ state: 'paid', approvals: 1, needed: 1 });
        /* RED WHEN: the raise, the charge or the payment does not land on the ledger. */
        expect.soft(t.landed.length).toBeGreaterThanOrEqual(3);
        expect.soft(t.landed.every(([ok]) => ok)).toBe(true);
        /* RED WHEN: the vault pays nothing, or pays twice. */
        expect.soft(t.payments).toBe(1n);
        /* RED WHEN: a payment out of a vault under a spending policy is made without its charge to the period. */
        expect.soft(t.charged).toBe(true);
        /* RED WHEN: the action calls the service through a route its entry does not list, which the page would refuse. */
        const shape = intentShapeOf('one-off-payment')!;
        for (const c of t.calls) expect.soft(routeOf(shape, c.split(' ')[0]!, c.split(' ')[1]!), c).not.toBeNull();
        /* RED WHEN: the payee's address, name or the reason reaches the service in the clear. */
        for (const said of [t.payee, 'Acme Printing', 'Business cards'])
          expect
            .soft(
              sent.filter((b) => b.includes(said)),
              said
            )
            .toEqual([]);
      }
    );

    /* The wallet's own threshold change, step by step over the device's real builder: a second signer is seated first, so two can be set. */
    const thresholdChangedInTheWallet = async (newThreshold: number) => {
      /* The company has its vault and its first records before a second signer is seated, as a company does. */
      const here = recordsHere([]);
      const founderWallet = deviceSignerFrom(hex(leafOfDevice(founder)), toHex(me.companyKey) as Hex);
      await aFundedVault({ me: founderWallet, signers: () => readersIn(here.directory).signers() });
      await companyRecords.under(await theMembersScope(served.sql, 'ada', ACCOUNT_ID)).put(firstStateKept!);
      const guest = privateStateFor(2);
      const beaKeys = {
        signing: signingPublicKeyOf(hex(guest.secretKey) as Hex),
        wrapping: newWrappingKeypair().publicKey
      };
      const invite = invitedAddressFor(guest);
      const c = change(0n, 77);
      const governance = {
        kind: 'add-signer' as const,
        address: hex(invitedAddressCommitmentOf(invite)),
        scope: hex(guest.scope)
      };
      const payload = accountCircuits.signerInvitePayload(invitedAddressCommitmentOf(invite), guest.scope, 0n);
      const id = hex(accountCircuits.proposalIdOf(payload, accountCircuits.noVault(), c.salt));
      const callState = () => ({
        blockHash: '00'.repeat(32),
        accountState: base64FromBytes(chain.held(company).serialize()),
        parameters: base64FromBytes(L.LedgerParameters.initialParameters().serialize())
      });
      const send = (tx: string) => {
        const r = chain.apply(
          L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', Buffer.from(tx, 'base64'))
        );
        if (!r.ok) throw new Error(`the chain refused it: ${r.error}`);
      };
      const raised = await builder().governedCall({
        account: company,
        order: {
          circuit: 'propose',
          governance,
          proposal: id,
          half: {
            assetId: hex(c.asset),
            assetBlinding: hex(founder.assetBlinding),
            proposalSalt: hex(c.salt),
            changeAmount: '0',
            changeBatchDigest: hex(c.batch)
          }
        },
        material: {
          signingSecret: hex(founder.secretKey),
          blinding: hex(founder.blinding),
          scope: hex(founder.scope)
        },
        chain: callState(),
        opened: {
          chainId: id,
          digest: hex(payload),
          vault: hex(accountCircuits.noVault()),
          salt: hex(c.salt),
          summary: '',
          governance,
          half: { assetId: hex(c.asset), changeAmount: '0', changeBatchDigest: hex(c.batch) },
          raiseBy: String(Math.floor(Date.now() / 1000) + 86_400)
        }
      });
      send(raised.tx);
      send(
        await inviteeSeatCall({
          accountCompiled,
          accountZk,
          company,
          network: NET,
          accountState: chain.held(company).serialize(),
          who: guest,
          proposal: id,
          salt: hex(c.salt),
          invite
        })
      );
      const seatsOnChain = () => Number(accountLedgerOf(chain.held(company)).signerLeaves.size());
      const thresholdOnChain = () => Number(accountLedgerOf(chain.held(company)).threshold);
      const before = { seats: seatsOnChain(), threshold: thresholdOnChain() };

      const walletsOwn = await theWalletsReach(here, hex(leafOfDevice(founder)));
      /* The roster as this wallet believes it: the founding signer, and the invitee whose seat the account now holds, each active. */
      const reach = {
        ...walletsOwn,
        /* The indexer is the edge: no run is open on the chain, so none has been outrun by a removal. */
        builder: { ...walletsOwn.builder, runsOutrun: async () => ({}) },
        roster: async () => {
          const opened = openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey);
          return {
            ...opened,
            notBelieved: [],
            refused: [],
            signers: [
              ...opened.signers,
              {
                id: 'bea',
                userId: 'bea',
                name: 'Bea',
                status: 'active' as const,
                leafCommitment: hex(leafOfDevice(guest)),
                signingPublicKey: beaKeys.signing,
                wrappingPublicKey: beaKeys.wrapping
              }
            ]
          };
        } /* The directory as this wallet believes it: Bea's entry beside the founding seat's, with the rights her leaf's scope gives. */,
        judges: {
          ...walletsOwn.judges,
          directoryHereFor:
            (...a: Parameters<typeof walletsOwn.judges.directoryHereFor>) =>
            async (asked?: Parameters<ReturnType<CompanyJudges['directoryHereFor']>>[0]) => {
              const believed = await walletsOwn.judges.directoryHereFor(...a)(asked);
              const bea = {
                seat: hex(leafOfDevice(guest)),
                person: 'bea',
                signingKey: beaKeys.signing,
                wrappingKey: beaKeys.wrapping,
                role: null,
                retired: null,
                rights: countedRightsOf(hex(guest.scope), null)
              };
              return { ...believed, dir: { ...believed.dir, seats: [...believed.dir.seats, bea] } };
            }
        }
      };
      const action = changeThresholdAction({
        chain: () => reach.chain,
        builder: () => reach.builder,
        pause: async () => {
          /* nothing here waits */
        },
        reachFor: async () => reach,
        waitMs: 50,
        everyMs: 1
      });
      const intent: ActIntent = {
        name: 'change-threshold',
        fields: { record: ACCOUNT_ID, company: LABEL, account: company, threshold: String(newThreshold) }
      };
      const told: Record<string, unknown>[] = [];
      const ctx: StepContext = stepOverItsCall({
        ...STEP_DOORS_NOT_REACHED,
        intent,
        asker: { origin: 'https://payroll.example', name: 'Payroll', rdns: 'example.payroll' },
        person: 'ada',
        held: HELD,
        at: { step: 1, steps: 5 },
        signal: new AbortController().signal,
        relay: async () => {
          throw new Error('a threshold change hands nothing over but through its calls');
        },
        call: async (method: string, path: string, body?: string) => {
          if (body !== undefined) sent.push(body);
          const r = await fetch(base + path, {
            method,
            ...(body === undefined ? {} : { body }),
            headers: { 'content-type': 'application/json', 'x-test-person': 'ada' }
          });
          return { status: r.status, body: await r.json().catch(() => ({})) };
        },
        tell: (o: Record<string, unknown>) => {
          told.push(o);
        },
        keyring: pinnedOnly(company),
        /* What carrying the change out moves is pinned in the wallet's own tests; this case reads the chain itself after. */
        movesWhoHolds: () => {
          /* what the change moves is read off the chain after */
        }
      });
      const refused = await (async () => {
        if ((await action.check(intent, HELD)) !== null) return 'checked';
        const steps = action.steps(intent);
        for (const i of [0, 2, 3]) await steps[i]!.run(ctx);
        return null;
      })().catch((e: unknown) => (e instanceof StepRefused ? e.words : String(e)));
      return { refused, told, before, after: { seats: seatsOnChain(), threshold: thresholdOnChain() } };
    };

    it(
      "a threshold change made in the wallet's own action is raised, carried out and lands on the chain as the company's new threshold",
      { timeout: 120_000 },
      async () => {
        const t = await thresholdChangedInTheWallet(2);
        /* RED WHEN: the wallet has no threshold change action, or a step of it stops. */
        expect.soft(t.refused).toBeNull();
        /* RED WHEN: the raise step carries the change out itself, because the shared device code no longer honours the wallet's request to stop before the carrying out, or the account's own threshold stays where it was. */
        expect.soft(t.before).toEqual({ seats: 2, threshold: 1 });
        expect.soft(t.after).toEqual({ seats: 2, threshold: 2 });
        /* RED WHEN: the page is not told the change was carried out. */
        expect.soft(t.told).toContainEqual(expect.objectContaining({ state: 'carried-out' }));
      }
    );

    it(
      'the service pays the fee on a payment without reading who holds the vault or the account',
      { timeout: 120_000 },
      async () => {
        const t = await raisedApprovedChargedAndPaid();
        expect(t.landed).toEqual([
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: the service reads a contract's maintenance authority anywhere between the raise and the payment landing. */
        expect(t.reads).toEqual([]);
      }
    );
  }
);
