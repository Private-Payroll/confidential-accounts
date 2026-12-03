/**
 * One person paid privately out of a company's vault from a signer's device, through the routes the page calls, on the
 * ledger's own state machine; then the account, vault, pool and payee's coin read back. Stand-ins are named where used.
 */
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { CompiledContract } from '@midnight-ntwrk/compact-js';
import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as contracts from '@midnight-ntwrk/midnight-js-contracts';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import * as L from '@midnightntwrk/ledger-v9';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf, drawCompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { type DeviceSigner, recordsReaderOf } from 'vaults-web-shared/deposit-on-device.js';
import { depositFromSource, publicTokenFromTheWallet } from 'vaults-web-shared/deposit-source.js';
import { spendingPolicyKeysOf } from 'vaults-web-shared/governed-call-builder.js';
import { openTheRoundHere } from 'vaults-web-shared/governed-call-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { raisesARun } from 'vaults-web-shared/governed-call-wire.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { payAnApprovedLeg } from 'vaults-web-shared/leg-paid-here.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { type ChargeInFlight, periodTotalHere } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import type { LegRaiseDoors } from 'vaults-web-shared/run-raised-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { chainReadThroughTheWallet, setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import { spendingPolicyHere } from 'vaults-web-shared/spending-policy-read-here.js';
import { checkedHeadsInMemory } from 'vaults-web-shared/tree-kept-here.js';
import { readTransaction } from 'vaults-web-shared/vault-builder.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import { attestedIn, directoryHere } from 'vaults-web-shared/vault-page-doors.js';
import {
  mergeNotesInCompanyVault,
  payPrivatelyFromCompanyVault
} from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { type PaymentInFlight, type PaymentsInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { openCompanyVaultPool } from 'vaults-web-shared/vault-pool-opened.js';
import {
  type DepositInFlight,
  depositIntoCompanyVault,
  type DepositsInFlight
} from 'vaults-web-shared/vault-private-deposit.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { payPubliclyFromCompanyVault } from 'vaults-web-shared/vault-public-payout.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  base64FromBytes,
  readWhatThePageAsks,
  whyThePublicBalancingIsNotWhatWasApproved
} from '../../apps/wallet/src/chain/balance-for-page.js';
import { seatsInAccountState, vaultInState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { rolesInAccountState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { manifestServiceOf, serviceSource } from '../../packages/web-shared/src/records-source.js';
import { AccountService, newStateBlinding, openAccount, sealAccount, sealState } from '../../src/core/account.js';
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
import { SimulatedLedger } from '../../src/core/ledger.js';
import { newProposalId } from '../../src/core/proposal-filing.js';
import {
  assetOfLeg,
  factsOfThePaid,
  formOfLeg,
  legEmployees,
  legsOfRun,
  openSealedRun,
  payRecordsOf,
  runIdForLeg,
  runLegOf
} from '../../src/core/run-legs.js';
import type { SeatOpening } from '../../src/core/seat-opening.js';
import type { PayrollRun, RosterEmployee, RunLeg } from '../../src/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from '../../src/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys } from '../../src/core/vault-keys.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from '../../src/core/wallet-unlock.js';
import type { PostgresStore } from '../../src/db/postgres-store.js';
import {
  NOTHING_IS_KEPT_ELSEWHERE,
  openVaultRecords,
  type PostgresCompanyRecords
} from '../../src/db/vault-records.js';
import { MidnightCommitments } from '../../src/midnight/commitments.js';
import { openNonceSecrets, recordsKeypairFrom } from '../../src/midnight/company-nonce-secret.js';
import { DEPLOYED_CIRCUITS } from '../../src/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from '../../src/midnight/note-index.js';
import type { Payee } from '../../src/midnight/payee-address.js';
import { buildRetryRun, buildRun, rootOfPayments } from '../../src/midnight/payout-tree.js';
import { assemblePrivatePayments } from '../../src/midnight/private-payment-wire.js';
import { companyRecordEntry } from '../../src/midnight/record-manifest.js';
import { currentPayoutSeed } from '../../src/midnight/run-keys.js';
import type { WireRecord } from '../../src/midnight/sealed-record-wire.js';
import { type SealedCompanyRecord, signCompanyFiling } from '../../src/midnight/sealed-record-wire.js';
import { periodOf } from '../../src/midnight/spending-policy-record.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from '../../src/midnight/vault-contract.js';
import { PaymentJournalInStore } from '../../src/midnight/vault-journal.js';
import { SealedNotePool, type SealedPoolStore } from '../../src/midnight/vault-pool.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { runRoutes } from '../../src/server/run-routes.js';
import { seatDirectoryRoutes } from '../../src/server/seat-directory-route.js';
import { directoryOf } from '../../src/server/seat-directory-route.js';
import { accountVerifierKeysIn } from '../../src/server/vault-chain.js';
import { mountVaultRecords, vaultAccountFromTheIndexer } from '../../src/server/vault-records-authority.js';
import { readEachOf } from '../../src/server/vault-records-kept-in-memory.test-support.js';
import { aLedgerUnderneath } from '../../src/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { accountAddressFrom, vaultAddressFrom } from '../../src/testing/branded-ids.js';
import { leavesOfTheContract } from '../../src/testing/directory-seats.js';
import { aServedDatabase, freshStore } from '../../src/testing/fresh-store.js';
import { noOneOffsHere } from '../../src/testing/no-one-offs.js';
import { unshieldedPayeeFor } from '../../src/testing/payees.js';
import { payeeAddressFromKeys, payFor } from '../../src/testing/payees.js';
import {
  aRunDrawnHere,
  type CompanyHere,
  payeeHere,
  payingStateOf
} from '../../src/testing/payslips-of-a-run-drawn-here.js';
import { portOf } from '../../src/testing/port-of.js';
import { anchoredOver, roundsOnATestChain } from '../../src/testing/record-tree-double.js';
import { servedBytes } from '../../src/testing/served-state.js';
import { vaultDetails } from '../../src/testing/vault-details.js';
import { storeReachOver, viewOver } from '../../src/testing/writes-over-a-send.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import { readProvenTransaction } from '../../src/wiring/proven-submission.js';
import {
  refusalForDeposit,
  refusalForPayout,
  refusalForPublicDeposit,
  refusalForPublicPayout,
  startingLedgerFrom
} from '../../src/wiring/vault-submission.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
import { aWalletThatPaysPublicly } from './a-wallet-that-pays-publicly.js';
import { anAccountBornHeld } from './an-account-born-held.js';
import { keysFoldedIntoTheRoster } from './keys-folded-into-the-roster.js';
import { keysOnDisk } from './keys-on-disk.js';
import { change, COMPANY_LABEL, leafOfDevice, privateStateFor, rootOfTestLeaves, ZERO_32 } from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';
import {
  directoryBelievedOver,
  directoryChainOver,
  directoryHereOver,
  fileOwnEntry,
  judgeOver,
  madeForTheWallet,
  mayFileUnderOver,
  walletReadsOver
} from './the-chain-as-a-wallet-reads-it.js';

/** Deposits or payments on their way, kept for the length of one test, sealed as the page keeps them. */
/** The paying signer's seat as their device believes it: an admin's, which may file the vault's records. */
const anAdminsSeat = async () => ({ role: 'admin' as const, retired: null });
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

/** The ledger's markers, read from the words a reader passes; any other word is refused by name. */
const signatureMarker = (s: string): L.Signaturish['instance'] => {
  if (s === 'signature' || s === 'signature-erased') return s;
  throw new Error(`"${s}" is no signature marker`);
};
const proofMarker = (p: string): L.Proofish['instance'] => {
  if (p === 'proof' || p === 'pre-proof' || p === 'no-proof') return p;
  throw new Error(`"${p}" is no proof marker`);
};
const bindingMarker = (b: string): L.Bindingish['instance'] => {
  if (b === 'binding' || b === 'pre-binding' || b === 'no-binding') return b;
  throw new Error(`"${b}" is no binding marker`);
};

/** A deposit built here has no proof, which the worker's reader cannot read: the product's own reader reads it, as built. */
const readsUnproven = {
  readTransaction: async ({ transaction }: { transaction: string }) =>
    readTransaction(
      {
        ledger: {
          Transaction: {
            deserialize: (s: string, _p: string, b: string, raw: Uint8Array) =>
              L.Transaction.deserialize(signatureMarker(s), 'pre-proof', bindingMarker(b), raw)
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

/** Any of the ledger's transactions, proved or not, bound or not. */
type AnyTransaction = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;

/** What a builder hands back as a transaction, read as the ledger's own; anything else is refused. */
const theTransaction = (built: unknown): AnyTransaction => {
  if (!(built instanceof L.Transaction)) throw new Error('what was built is not a ledger transaction');
  return built;
};

/** A contract state the server hands back, read as the one this chain holds; anything else is refused. */
const theState = (state: unknown): L.ContractState => {
  if (!(state instanceof L.ContractState))
    throw new Error('what was handed back is not a contract state of this chain');
  return state;
};

/** What a fee payer here finalised, handed back to it to submit: the transaction inside; anything else is refused. */
const finalisedHere = (finalised: unknown): AnyTransaction => {
  if (typeof finalised !== 'object' || finalised === null || !('tx' in finalised)) {
    throw new Error('what was handed to submit is not what this fee payer finalised');
  }
  return theTransaction(finalised.tx);
};

/** An event's details as the indexer answers them: its tag, and its commitment, contract and tree index where it has them. */
const detailsOf = <I>(e: L.Event, index: (mtIndex: bigint) => I) => {
  const c = e.content;
  return {
    tag: String(c.tag),
    ...('commitment' in c ? { commitment: String(c.commitment) } : {}),
    ...('contract' in c && c.contract !== undefined ? { contract: String(c.contract) } : {}),
    ...('mtIndex' in c ? { mtIndex: index(c.mtIndex) } : {})
  };
};

type OutputEvent = Extract<L.EventDetails, { tag: 'zswapOutput' }>;
/** Whether an event is a coin's output, which names its commitment, its contract (none for a person's) and its tree index. */
const isOutput = (c: L.EventDetails): c is OutputEvent => c.tag === 'zswapOutput';

/** A contract action as `address/entry point`; a deploy or an update, which enters at no circuit, as `address/`. */
const calledAt = (a: L.ContractAction<L.Proofish>): string => {
  const entry = a instanceof L.ContractCall ? a.entryPoint : '';
  return `${String(a.address).toLowerCase()}/${entry instanceof Uint8Array ? new TextDecoder().decode(entry) : entry}`;
};

/** The name this chain files an unproven transaction under: a hash of its first identifier, the same way in and out. */
const nameOf = (tx: AnyTransaction): string => {
  try {
    return String(tx.transactionHash());
  } catch {
    return createHash('sha256').update(String(tx.identifiers()[0])).digest('hex');
  }
};

/** The ledger, but a finished transaction the device reads as proven is read as the unproven one: nothing here proves. */
const unprovenWhereProven = new Proxy(L, {
  get: (ledger, key) =>
    key !== 'Transaction'
      ? Reflect.get(ledger, key)
      : new Proxy(ledger.Transaction, {
          get: (tx, member) =>
            member !== 'deserialize'
              ? Reflect.get(tx, member)
              : (s: string, p: string, b: string, bytes: Uint8Array) => {
                  try {
                    return tx.deserialize(signatureMarker(s), proofMarker(p), bindingMarker(b), bytes);
                  } catch {
                    const read = proofMarker(p);
                    return tx.deserialize(
                      signatureMarker(s),
                      read === 'proof' ? 'pre-proof' : read,
                      bindingMarker(b),
                      bytes
                    );
                  }
                }
        })
});

/** The ledger's own state machine, one transaction per block, signatures checked, every block's events kept. */
class Chain {
  state = L.LedgerState.blank(NET);
  everCreated = new Map<string, Set<string>>();
  /* The state each deploy left at its address, as an indexer answers for the deploy of a contract. */
  deploys = new Map<string, L.ContractState>();
  events = new Map<string, L.Event[]>();
  applied: { name: string; ok: boolean; error: string; tx: AnyTransaction }[] = [];
  apply(tx: AnyTransaction): { ok: boolean; error: string } {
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
        for (const action of intent.actions) {
          if (action instanceof L.ContractDeploy)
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
  /** The contract at `address`, which the case put there: refused by name where there is none. */
  held(address: string): L.ContractState {
    const c = this.contract(address);
    if (c === null) throw new Error(`the chain holds no contract at ${address}`);
    return c;
  }
  contract(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null;
    }
  }
}

const accountKeys = accountVerifierKeysIn(fileURLToPath(new URL('../..', import.meta.url)));

/* Only a full compile makes the verifier keys, so the general checks skip this file by name and the key-building job runs it. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = KEYS.ok;
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a private payment was not made out of a company vault through the routes the page calls, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  "A PRIVATE PAYMENT OUT OF A COMPANY VAULT, FROM THE SIGNER'S DEVICE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    let chain: Chain;
    let depositor: AWalletThatPaysPrivately;
    let server: ReturnType<express.Express['listen']>;
    let base: string;
    let store: PostgresStore;
    let viewingKey: Hex;
    let company: Hex;
    /* The account as its deploy left it: what the signer's wallet reads its founding seat from. */
    let deployed: L.ContractState;
    let words: string;
    let me: DeviceSigner;
    let founder: AccountPrivateState;
    let founderOpening: SeatOpening;
    let signing: ReturnType<typeof newSigningKeypair>;
    let wrapping: ReturnType<typeof newWrappingKeypair>;
    let sent: string[];
    let arrivals: string[];
    let serverStores: Map<WireRecord, SealedPoolStore>;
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
    /** The worker's own handler through the page's own client, with no Worker and no prover; `over` replaces the call builder. */
    const builder = (over?: Parameters<typeof callsTheProductBuilds>[0]) => {
      const deps = async () => ({
        ledger: unprovenWhereProven,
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
              return events.map((e) => ({
                transactionHash: hash,
                details: detailsOf(e, BigInt)
              }));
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
        /* The same indexer asked for transactions by identifier: every one this chain was handed, with how it applied and what it called. */
        transactionsAt: () => ({
          byIdentifier: async (identifier: string) =>
            chain.applied
              .filter((a) =>
                (a.tx.identifiers() as string[]).map((i) => String(i).toLowerCase()).includes(identifier.toLowerCase())
              )
              .map((a) => ({
                hash: a.name,
                status: a.ok ? 'SUCCESS' : 'FAILURE',
                segments: null,
                calls: [...(a.tx.intents?.values() ?? [])].flatMap((i) =>
                  i.actions.map((c) => ({
                    address: String(c.address).toLowerCase(),
                    entryPoint: !(c instanceof L.ContractCall)
                      ? null
                      : c.entryPoint instanceof Uint8Array
                        ? new TextDecoder().decode(c.entryPoint)
                        : String(c.entryPoint)
                  }))
                )
              }))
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
          async (c) => await vaultZk.getVerifierKey(c),
          vaultModule.expectedVk,
          (b) => new Uint8Array(createHash('sha256').update(b).digest()),
          'the vault'
        ),
        prove: async (unproven: Provable, circuit?: string) => {
          if (circuit !== undefined) return unproven;
          if (!(unproven instanceof L.Transaction))
            throw new Error('this test proves only the ledger transactions it is handed');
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

    /** A call into the company account, built from one signer's own private state and applied by the chain. */
    const callAccount = async (circuitId: string, args: unknown[], privateState: AccountPrivateState) => {
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const built = await callsTheProductBuilds().buildCall(
        accountZk,
        {
          compiledContract: accountCompiled,
          circuitId,
          contractAddress: company,
          coinPublicKey: keys.coinPublicKey,
          network: NET,
          read: readFrom(asRuntime(chain.held(company))),
          initialPrivateState: privateState,
          args
        },
        keys.encryptionPublicKey
      );
      const r = chain.apply(theTransaction(built.private.transaction));
      if (!r.ok) throw new Error(`the chain refused ${circuitId}: ${r.error}`);
    };

    beforeEach(async () => {
      chain = new Chain();
      policyRecords = [];
      firstStateKept = undefined;
      /* The depositor's wallet holds its own private coins before anything else is on the chain. */
      depositor = aWalletThatPaysPrivately(NET);
      chain.apply(theTransaction(depositor.seedTransaction(TOKEN, [100_000n, 100_000n, 100_000n, 100_000n])));
      chain.applied.pop();
      const database = await aServedDatabase();
      ({ store, records: companyRecords } = database);
      const vaultRecords = await openVaultRecords(database.sql, { refuseToCreate: NOTHING_IS_KEPT_ELSEWHERE });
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
        const seeded = chain.apply(L.Transaction.deserialize('signature', 'proof', 'pre-binding', step).bind());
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
      await store.createAccount(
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
      await store.recordAccountOpening({
        accountId: ACCOUNT_ID,
        foundingKey: made.foundingKey,
        foundingLeaf: hex(leafOfDevice(founder)),
        companyLabel: LABEL
      });
      await store.recordAccountDeploy({
        accountId: ACCOUNT_ID,
        address: company,
        foundingKey: made.foundingKey,
        recordedAt: new Date().toISOString(),
        deploy: base64FromBytes(made.deploy.proven),
        insert: base64FromBytes(made.insert.proven)
      });
      const app = express();
      const signedIn: express.RequestHandler = (req, res, next) => {
        const p = req.headers['x-test-person'];
        if (typeof p !== 'string') {
          res.status(401).json({ error: 'not signed in' });
          return;
        }
        (req as { userId?: string }).userId = p;
        next();
      };
      const member: express.RequestHandler = async (req, res, next) => {
        const a = await store.getAccount(String(req.params.id));
        if (!a || !a.memberUserIds.includes((req as { userId?: string }).userId!)) {
          res.status(404).json({ error: 'account not found' });
          return;
        }
        next();
      };
      const vaultChain: VaultChain = {
        contractState: async (v) => chain.contract(v),
        serialize: (s) => theState(s).serialize(),
        notesOf: (s) => [...vaultLedgerOf(theState(s)).notes].map((c: Uint8Array) => hex(c) as Hex),
        startingLedgerOf: (s) =>
          startingLedgerFrom(vaultLedgerOf(theState(s)), vaultModule.pureCircuits.copiesWrittenKey()),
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
        eventsOf: async (tx) =>
          (chain.events.get(tx) ?? []).map((e) => ({
            transactionHash: tx,
            details: detailsOf(e, String)
          })),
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
                (e) =>
                  isOutput(e.content) &&
                  String(e.content.commitment).toLowerCase() === commitment.toLowerCase() &&
                  String(e.content.contract).toLowerCase() === v.toLowerCase()
              )
            ) {
              return {
                transactionHash: name as Hex,
                events: events.map((e) => ({
                  transactionHash: name,
                  details: detailsOf(e, String)
                }))
              };
            }
          }
          return null;
        }
      };
      /* A fee payer that adds no fee, names what it finalises as the chain names it, and whose submission is the chain applying it. */
      const payer = {
        addFeeAndFinalise: async (tx: unknown) => ({ tx, transactionHash: () => nameOf(theTransaction(tx)) }),
        submit: async (finalised: unknown) => {
          const tx = finalisedHere(finalised);
          const r = chain.apply(tx);
          if (!r.ok) throw new Error(`the chain refused it: ${r.error}`);
          return { ref: String(tx.identifiers()[0]), at: new Date().toISOString() };
        },
        release: async () => undefined,
        payingFor: () => undefined,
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
            release: async () => undefined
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
      app.use(
        seatDirectoryRoutes({ signedIn, member, store, chain: directoryChainOver(() => chain.contract(company)) })
      );
      /* The routes a run drawn and raised on a device is filed and relayed through, over this chain. */
      const directoryNow = (id: string) =>
        directoryOf(
          store,
          directoryChainOver(() => chain.contract(company)),
          id
        );
      app.use(runRoutes({ signedIn, member, store, directoryOf: directoryNow, wiring: () => 'simulated' }));
      const ownsProposal: express.RequestHandler = async (req, res, next) => {
        const p = await store.getProposal(String(req.params.id));
        const a = p === null ? null : await store.getAccount(p.accountId);
        return a?.memberUserIds.includes((req as { userId?: string }).userId!)
          ? next()
          : res.status(404).json({ error: 'not found' });
      };
      app.use(
        proposalRelayRoutes({
          signedIn,
          member,
          ownsProposal,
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
                  approvals: Number(l.approvalCounts.member(id) ? l.approvalCounts.lookup(id) : 0n)
                })),
                movementCount: Number(l.movements.size()),
                retiredVaults: [...l.retiredAt].map(([vault]) => hex(vault) as Hex).sort((a, b) => a.localeCompare(b))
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
        res.json(await store.listProposals(String(req.params.id)));
      });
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
      serverStores = new Map(RECORDS.map((r) => [r, vaultRecords.of(r)]));
      mountVaultRecords(app, {
        signedIn,
        records: { of: (r) => serverStores.get(r)!, readEach: readEachOf((r) => serverStores.get(r)!) },
        accountOf: vaultAccountFromTheIndexer({
          queryContractState: async (a) => {
            const c = chain.contract(a);
            return c === null ? null : servedBytes(c.serialize());
          }
        }),
        companies: async () =>
          (await store.listAccounts()).map((a) => ({
            id: a.id,
            contractAddress: company,
            memberUserIds: a.memberUserIds
          })),
        mayFileUnder: mayFileUnderOver(
          store,
          directoryChainOver(() => chain.contract(company))
        )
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
            vault: { of: (r) => serverStores.get(r)! },
            runs: (c) => store.listRuns(c),
            proposals: (c) => store.listProposals(c)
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
      sleep: async () => undefined,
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
    /* Who filed each version, judged afresh for every read: the directory read again and the account read off the chain. */
    const records = (record: WireRecord) =>
      new HttpSealedPoolStore(
        record,
        storeReachOver(wire, ACCOUNT_ID),
        signing.secret,
        judgeOver({
          viewingKey,
          api,
          accountId: ACCOUNT_ID,
          label: LABEL,
          account: company,
          accountState: () => chain.contract(company),
          deployed: () => deployed,
          roster: async () => openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey)
        })
      );
    /* Who holds the company and which vaults it adopted, as the signer's own wallet reads them off the chain for each step. */
    const walletReads = walletReadsOver(() => chain.contract(company), { state: () => deployed, label: () => LABEL });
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
        transaction: base64FromBytes(theTransaction(depositor.payFor(read.tx)).bind().serialize()),
        leaves: read.leaves
      };
    };

    /** A vault born held by the committee, started, its pool open, and 1,000 in it: the existing path, run to its end. */
    const aFundedVault = async (): Promise<{ vault: Hex; note: { nonce: Hex; token: Hex; value: bigint } }> => {
      await keysFoldedIntoTheRoster(
        store,
        ACCOUNT_ID,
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
        me,
        myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
        signers,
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
                roster: async () => openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey)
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
              read: async (v: Hex) => ({
                ...seatsInAccountState(chain.held(company).serialize()),
                vault: vaultInState(vaultAddressFrom(v), chain.held(v).serialize())
              }),
              roster: async () => rosterVaultKeys(openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey)),
              /* Each reader's seat's opening, from the company's directory as this device believes it. */
              directory: directoryBelievedOver({
                viewingKey,
                api: api,
                accountId: ACCOUNT_ID,
                label: LABEL,
                account: company,
                accountState: () => chain.contract(company),
                deployed: () => deployed,
                roster: async () => openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey)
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
      await openCompanyVaultPool(poolDoors, vault, async () => undefined);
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

    /** The vault's current secret, read back from the company's records and opened with this signer's own records key, as a payment out opens it. */
    const theSecretReadBack = async (vault: Hex): Promise<Hex> => {
      const opened = openNonceSecrets(
        (await records('nonce-secret').get(vault))!,
        vault,
        recordsKeypairFrom(me.companyKey)
      );
      return opened.secrets[opened.secrets.length - 1]! as Hex;
    };

    /** A one-person run of `amount`, raised on the account by its founding signer (the raise is the founding signer's approval, and the only transaction sent), and what the service would hand the device for it. */
    const anApprovedRun = async (
      vault: Hex,
      amount: bigint,
      paying?: { payee: Payee; token: Hex },
      /** For a payroll raised as more than one run: the run's own id, its own change and who it pays. */
      asRun?: { runId: string; changeSeed: number; person: string }
    ) => {
      const payeeKeys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const payee =
        paying?.payee ??
        payeeAddressFromKeys(
          { coinPublicKey: payeeKeys.coinPublicKey as Hex, encryptionPublicKey: payeeKeys.encryptionPublicKey as Hex },
          NET
        );
      /* The run pays the token it moves: its root commits to the token the vault hands the account. */
      const token = paying?.token ?? TOKEN;
      const facts = [{ payee, token, amount }];
      const run = buildRun(
        [{ epoch: 0, seed: toHex(new Uint8Array(randomBytes(32))) }],
        { accountId: ACCOUNT_ID, runId: asRun?.runId ?? 'run_1', epoch: 0 },
        facts,
        vaultDetails,
        payFor(facts, asRun === undefined ? {} : { people: [asRun.person] }),
        token
      );
      const now = BigInt(Math.floor(Date.now() / 1000));
      const window = { from: now - 600n, until: now + 3_600n };
      const c = change(0n, asRun?.changeSeed ?? 41);
      const idFrom = (leaves: Hex[], w: { from: bigint; until: bigint }) =>
        toHex(
          accountCircuits.proposalIdOf(
            accountCircuits.runPayload(
              fromHex(
                rootOfTestLeaves(
                  leaves,
                  leaves.map(() => amount),
                  fromHex(token)
                )
              ),
              BigInt(leaves.length),
              w.from,
              w.until,
              0n
            ),
            fromHex(vault),
            c.salt
          )
        );
      const id = idFrom(run.tree.leaves, window);
      const staged = {
        ...founder,
        assetId: c.asset,
        changeAmount: c.amount,
        changeBatchDigest: c.batch,
        proposalSalt: c.salt
      };
      /* No approvals beyond the vault's bar: `required` is nothing. */
      /* The founding signer's raise is its own approval, which meets the vault's bar. */
      await callAccount(
        'propose',
        [
          ZERO_32,
          fromHex(run.tree.root),
          run.tree.payees,
          window.from,
          window.until,
          0n,
          true,
          fromHex(vault),
          now + 86_400n
        ],
        staged
      );
      const paidNow = () =>
        new Set(
          run.tree.leaves.filter((leaf) =>
            accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(leaf)))
          )
        );
      const order = () => {
        const out = assemblePrivatePayments({
          order: {
            asset: token,
            form: payee.kind,
            vault,
            proposal: id,
            salt: toHex(c.salt),
            root: run.tree.root,
            payees: run.tree.payees,
            opensAt: window.from,
            closesAt: window.until
          },
          leaves: run.tree.leaves,
          window,
          idFrom,
          built: run,
          facts,
          paid: paidNow()
        });
        if ('refusal' in out) throw new Error(out.refusal);
        return out.order;
      };
      return { order, payeeKeys, leaf: run.tree.leaves[0]!, id };
    };

    it('ONE PERSON IS PAID: THE ACCOUNT RECORDS IT, THE VAULT SPENDS ITS NOTE AND KEEPS THE CHANGE, THE POOL SAYS SO, AND THE PAYEE HOLDS A COIN', async () => {
      const { vault, note } = await aFundedVault();
      /* The deploy, the five calls of the vault's start and the deposit, seven in all, every one applied; no hand-over of either contract.
       * RED WHEN: a step of the start is skipped or sent twice, the raiser approves its own raise again, or a hand-over is sent. */
      expect(chain.applied.map((a) => a.ok)).toEqual(Array(7).fill(true));
      const run = await anApprovedRun(vault, 250n);
      expect(accountLedgerOf(chain.held(company)).openProposals.member(fromHex(run.id))).toBe(true);
      const order = run.order();
      expect(order.payments.map((p) => p.paid)).toEqual([false]);
      const before = chain.applied.length;
      const done = await payPrivatelyFromCompanyVault(
        {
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
          seatHere: anAdminsSeat
        },
        { order, payment: order.payments[0]! }
      );

      /* ---- the chain applied exactly one more transaction, and the service paid for it as the vault's own coins ---- */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('proven-moving-the-vaults-own-coins');
      /* ---- the account records this person paid, against the run its signers approved ---- */
      const account = accountLedgerOf(chain.held(company));
      expect(account.movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))).toBe(true);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      /* ---- the vault: the spent note is gone and the change is held, by the vault's own commitments ---- */
      const held = async (n: { nonce: string; token: string; value: bigint }) =>
        (await builder().commitments({ vault, coin: { nonce: n.nonce, token: n.token, value: n.value.toString() } }))
          .held;
      const notesNow = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));
      expect(done.change).not.toBeNull();
      expect(notesNow).toEqual([await held({ ...done.change!, value: BigInt(done.change!.value) })]);
      expect(notesNow).not.toContain(await held(note));
      expect(vaultLedgerOf(chain.held(vault)).payments).toBe(1n);
      /* ---- the pool: the note gone, the change of 750 recorded with the transaction that made it ---- */
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes).toEqual([
        { nonce: done.change!.nonce, token: TOKEN, value: 750n, createdIn: chain.applied.at(-1)!.name }
      ]);
      expect(done.transactionHash).toBe(chain.applied.at(-1)!.name);
      /* ---- the journal wrote the payment down ---- */
      const journal = await new PaymentJournalInStore(
        records('payment-journal'),
        vault,
        { id: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).open();
      expect(journal.attempts).toEqual([
        expect.objectContaining({ spent: { nonce: note.nonce, token: TOKEN, value: 1_000n }, amount: 250n })
      ]);
      /* ---- the payee: one output that is not a contract's, of 250 in this token, and their own keys can read it ---- */
      const payTx = chain.events.get(chain.applied.at(-1)!.name)!;
      const toPeople = payTx.filter((e) => isOutput(e.content) && e.content.contract === undefined);
      expect(toPeople).toHaveLength(1);
      /* RED WHEN: the payment is encrypted to any key but the payee's own - their wallet would then never see it. */
      const paidWith = chain.applied.at(-1)!.tx;
      const offers = [
        paidWith.guaranteedOffer,
        ...(paidWith.fallibleOffer ? [...paidWith.fallibleOffer.values()] : [])
      ].filter((o) => o !== undefined);
      const found = (sk: L.ZswapSecretKeys) =>
        offers.flatMap((o) =>
          [...new L.ZswapLocalState().applyWithChanges(sk, o).changes].flatMap((c) =>
            [...c.receivedCoins].map((r) => [String(r.type), r.value])
          )
        );
      expect(found(run.payeeKeys)).toEqual([[TOKEN, 250n]]);
      expect(found(L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32))))).toEqual([]);
      /* ---- nothing the service received carried a key this device keeps ---- */
      for (const secret of [hex(me.companyKey), wrapping.secret, signing.secret, hex(founder.secretKey)]) {
        expect(sent.some((b) => b.includes(secret))).toBe(false);
      }
    });

    it('ONE PERSON PAID THE WHOLE NOTE: THE PAYMENT KEEPS NO CHANGE, IS KEPT ON THIS DEVICE BY ITS OWN TRANSACTION BEFORE IT IS SENT, AND IS RECORDED ONLY WHEN THE CHAIN SHOWS THAT TRANSACTION', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 1_000n);
      const order = run.order();
      const real = builder();
      /* What the vault worker reads of the payout the page sends, and every answer it gives about that payout on the chain. */
      const reads: Awaited<ReturnType<NonNullable<typeof real.readTransaction>>>[] = [];
      const looks: string[] = [];
      const watched = {
        ...real,
        readTransaction: async (i: { transaction: string }) => {
          const r = await real.readTransaction!(i);
          reads.push(r);
          return r;
        },
        vaultCallOnChain: async (i: Parameters<NonNullable<typeof real.vaultCallOnChain>>[0]) => {
          const seen = await real.vaultCallOnChain!(i);
          looks.push(seen.of);
          return seen;
        }
      };
      const inFlight = paymentsInFlight();
      const keptAtTheSend: (PaymentInFlight | null)[] = [];
      const before = chain.applied.length;
      const done = await payPrivatelyFromCompanyVault(
        {
          ...pacing,
          me,
          myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
          signers,
          records,
          account: readAccountAddress(company)!,
          onChain: walletReads,
          builder: watched,
          inFlight,
          seatHere: anAdminsSeat,
          service: {
            ...service,
            payout: async (v, tx) => {
              keptAtTheSend.push(await inFlight.get(vault));
              return service.payout(v, tx);
            }
          }
        },
        { order, payment: order.payments[0]! }
      );

      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(done.change).toBeNull();
      /* RED WHEN: the payout the page builds cannot be read for its identifiers, its time to live or its one call to this vault's payout. */
      expect(reads).toHaveLength(1);
      const read = reads[0]!;
      expect(read).not.toBeNull();
      expect(read!.identifiers.length).toBeGreaterThan(0);
      expect(typeof read!.timeToLive).toBe('number');
      expect(
        read!.calls.filter((c) => c.address === vault.toLowerCase().replace(/^0x/u, '') && c.entryPoint === 'payout')
      ).toHaveLength(1);
      /* RED WHEN: the record kept before the send does not name the payment's own transaction. */
      expect(keptAtTheSend).toHaveLength(1);
      expect(keptAtTheSend[0]).toMatchObject({
        change: null,
        identifiers: read!.identifiers,
        timeToLive: read!.timeToLive
      });
      /* RED WHEN: the identifiers read before the send are not among those of the transaction the chain applied. */
      const onChain = (chain.applied.at(-1)!.tx.identifiers() as string[]).map((i) => String(i).toLowerCase());
      expect(read!.identifiers.every((i) => onChain.includes(String(i).toLowerCase()))).toBe(true);
      /* RED WHEN: the payment is recorded on anything but the chain showing its own transaction take effect. */
      expect(looks.at(-1)).toBe('landed');
      expect([done.seenAs, done.transactionHash]).toEqual(['its-own-transaction', chain.applied.at(-1)!.name]);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes).toEqual([]);
      expect([...vaultLedgerOf(chain.held(vault)).notes]).toHaveLength(0);
      expect(await inFlight.get(vault)).toBeNull();
    });

    it("TWO NOTES ARE MERGED FROM THE DEVICE: WRITTEN DOWN, PAID FOR AS THE VAULT'S OWN COINS, KEPT AS ONE, AND A PAYMENT NEITHER COVERED SPENDS IT WITH NO REBUILD", async () => {
      const { vault, note } = await aFundedVault();
      const doors = {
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
        seatHere: anAdminsSeat
      };
      const second = await depositIntoCompanyVault(
        {
          ...doors,
          builder: { ...doors.builder, ...readsUnproven },
          company: LABEL,
          pay: wallet,
          inFlight: inFlightInMemory()
        },
        vault,
        { token: TOKEN, value: 500n }
      );
      const poolOf = async () =>
        new SealedNotePool(records('pool'), { signerId: 'ada', wrappingSecret: wrapping.secret }, signers).load(vault);
      const named = (await poolOf()).notes
        .map((n) => ({ nonce: n.nonce, token: n.token, value: n.value.toString() }))
        .sort((a, b) => Number(BigInt(b.value) - BigInt(a.value)));
      expect(named.map((n) => n.nonce)).toEqual([note.nonce, second.note.nonce]);
      const before = chain.applied.length;
      const merged = await mergeNotesInCompanyVault(doors, { vault, notes: named });

      /* ---- one transaction, applied, paid for as the vault moving its own coins ---- */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('proven-moving-the-vaults-own-coins');
      /* ---- the vault holds one note, worth both, and pays nobody: RED WHEN the merged coin is not the vault's or not the sum ---- */
      const held = async (n: { nonce: string; token: string; value: string }) =>
        (await builder().commitments({ vault, coin: n })).held;
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual([
        await held(merged.kept)
      ]);
      expect(merged.kept.value).toBe('1500');
      expect(
        chain.events
          .get(chain.applied.at(-1)!.name)!
          .filter((e) => isOutput(e.content) && e.content.contract === undefined)
      ).toEqual([]);
      /* ---- the pool: both notes gone, the merged one recorded under the merge's own transaction ---- */
      expect((await poolOf()).notes).toEqual([
        { nonce: merged.kept.nonce, token: TOKEN, value: 1_500n, createdIn: chain.applied.at(-1)!.name }
      ]);
      expect([merged.transactionHash, merged.seenAs]).toEqual([chain.applied.at(-1)!.name, 'its-own-transaction']);
      /* ---- the journal wrote the merge down as a merge, sending nothing out ---- */
      const journal = await new PaymentJournalInStore(
        records('payment-journal'),
        vault,
        { id: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).open();
      expect(journal.attempts.at(-1)).toEqual(
        expect.objectContaining({
          spent: { nonce: note.nonce, token: TOKEN, value: 1_000n },
          further: [{ nonce: second.note.nonce, token: TOKEN, value: 500n }],
          step: 'merge',
          amount: 0n
        })
      );

      /* ---- the merged note pays a person neither note could: read from the pool as advanced, nothing rebuilt ---- */
      const run = await anApprovedRun(vault, 1_200n);
      const order = run.order();
      const paid = await payPrivatelyFromCompanyVault(doors, {
        order,
        payment: order.payments[0]!,
        notes: [merged.kept]
      });
      expect(paid.spent).toBe(merged.kept.nonce);
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      expect((await poolOf()).notes.map((n) => n.value)).toEqual([300n]);
    });

    it('A MERGE WHOSE BUILD KEEPS A COIN WORTH LESS THAN THE NOTES IT SPENDS IS NOT SENT, AND THE VAULT AND ITS POOL ARE UNCHANGED', async () => {
      const { vault } = await aFundedVault();
      const doors = {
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
        seatHere: anAdminsSeat
      };
      await depositIntoCompanyVault({ ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() }, vault, {
        token: TOKEN,
        value: 500n
      });
      const poolOf = async () =>
        new SealedNotePool(records('pool'), { signerId: 'ada', wrappingSecret: wrapping.secret }, signers).load(vault);
      const before = (await poolOf()).notes;
      const named = before
        .map((n) => ({ nonce: n.nonce, token: n.token, value: n.value.toString() }))
        .sort((a, b) => Number(BigInt(b.value) - BigInt(a.value)));
      /* The stand-in hands back a kept coin worth one less than the notes, which the real ledger never builds: the build's own check must refuse it. */
      const short = builder({
        createUnprovenCallTxFromInitialStates: async (
          ...args: Parameters<typeof contracts.createUnprovenCallTxFromInitialStates>
        ) => {
          const built = await contracts.createUnprovenCallTxFromInitialStates(...args);
          if (args[1]?.circuitId !== 'mergeNotes') return built;
          const next = built.private.nextZswapLocalState;
          const outputs = [...next.outputs].map((o) => {
            const c = o.coinInfo;
            return o.recipient.is_left
              ? o
              : {
                  recipient: o.recipient,
                  coinInfo: { nonce: c.nonce, type: c.type, value: BigInt(c.value) - 1n }
                };
          });
          return { ...built, private: { ...built.private, nextZswapLocalState: { outputs } } };
        }
      });
      const applied = chain.applied.length;
      const refused = await mergeNotesInCompanyVault({ ...doors, builder: short }, { vault, notes: named }).catch(
        (e: Error) => e
      );
      /* RED WHEN: a merge is sent though the coin it keeps is not worth every note it spends - the difference leaves the vault's record. */
      expect(refused).toBeInstanceOf(Error);
      expect(refused instanceof Error ? refused.message : refused).toMatch(
        /does not keep one coin worth every note it spends/u
      );
      expect(chain.applied.length).toBe(applied);
      expect((await poolOf()).notes).toEqual(before);
    });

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
    /** The company's records as the founding signer's device opens them: the directory, the people, the first state, the runs and proposals, and the wallet's read of the account. */
    /* Where each proposal stands, as the wallet's indexer shows this file's chain to every device: each proposal the account holds, with its approvals. */
    const watching = roundsOnATestChain(async () => {
      const l = accountLedgerOf(chain.held(company));
      return [...l.openProposals].map(([id]: [Uint8Array, Uint8Array]) => ({
        id: hex(id),
        approvals: Number(l.approvalCounts.member(id) ? l.approvalCounts.lookup(id) : 0n)
      }));
    });
    const recordsHere = (
      people: readonly RosterEmployee[]
    ): CompanyRecordsHere & { proposals: () => ReturnType<typeof store.listProposals> } => {
      const registry = new StaticAssetRegistry([PAY_ROW]);
      /* One first state per company: every device reads the same blinding the founding seat signed. */
      const firstState = (firstStateKept ??= signedFoundingState(
        ACCOUNT_ID,
        sealState({ entries: [] }, newStateBlinding(), viewingKey, 0),
        signing.secret
      ));
      /* Where this device keeps the heads its reads checked: what a raise seals and an approval is checked against. */
      const checkedHere = checkedHeadsInMemory();
      const directory: CompanyRecordsHere['directory'] = async (asked) =>
        directoryHere(
          {
            accountId: ACCOUNT_ID,
            label: LABEL,
            viewingKey,
            filings: () => viewOver(api, ACCOUNT_ID).current().filings(),
            holders: async () => ({ ...(await walletReads()).holders, account: accountAddressFrom(company) }),
            attested: async () => attestedIn(openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey)),
            leaves: leavesOfTheContract,
            /* The company's records over the service's own manifest route, after the batch the founding device anchored. */
            anchored: anchoredOver(
              api,
              ACCOUNT_ID,
              undefined,
              undefined,
              {
                seat: hex(leafOfDevice(founder)),
                signingSecret: signing.secret as Hex,
                records: [firstState],
                committee: [committeeKeyFor(identityFromWords(words), LABEL)],
                directory: (await store.directoryFilingsOf(ACCOUNT_ID)).slice(0, 1)
              },
              checkedHere
            )
          },
          asked
        );
      return {
        oneOffs: noOneOffsHere(),
        directory,
        people: async () => ({
          people: people.map((person) => ({ person, version: 1, handedOver: true })),
          notBelieved: [],
          notPayable: []
        }),
        state: async (id) => (id === '0' ? firstState : null),
        runs: async () => store.listRuns(ACCOUNT_ID),
        proposals: async () => store.listProposals(ACCOUNT_ID),
        /* The heads of the company's records this device checked: the raiser seals its latest, an approver approves over one of them. */
        checked: async () => {
          await directory();
          return checkedHere.read(ACCOUNT_ID);
        },
        roundsOnChain: watching,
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
              openRounds: [...l.openProposals].map(([id]: [Uint8Array, Uint8Array]) => hex(id)).sort(),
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
            await companyRecords.put(signed);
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
    const raisingOn = (here: ReturnType<typeof recordsHere>): LegRaiseDoors => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({ account: company, blockHash: 'b1'.repeat(32), accountState: '', parameters: '' })
      },
      builder: {
        governedCall: async ({ order, opened }) => {
          if (!raisesARun(order)) throw new Error('this device raises only a run here');
          const { raiseBy } = opened;
          if (raiseBy === undefined) throw new Error('a run is raised only by the time its record names');
          const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
          const staged = {
            ...founder,
            assetId: fromHex(order.half.assetId),
            assetBlinding: fromHex(order.half.assetBlinding),
            changeAmount: BigInt(order.half.changeAmount),
            changeBatchDigest: fromHex(order.half.changeBatchDigest),
            proposalSalt: fromHex(order.half.proposalSalt)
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
                BigInt(raiseBy)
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

    it(
      "A RUN DRAWN AND RAISED ON A SIGNER'S DEVICE AND APPROVED BY THE BAR IS PAID FROM THE VAULT, MERGING FIRST FOR THE PERSON NO TWO NOTES COVER: EVERY PERSON RECORDED PAID, EVERY STEP JOURNALLED, AND PAYING AGAIN PAYS NOBODY",
      { timeout: 90_000 },
      async () => {
        const { vault } = await aFundedVault();
        const doors = {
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
          seatHere: anAdminsSeat,
          filer: signing.publicKey,
          paidYet: async () => null
        };
        /* The vault holds 1,000, 500 and 400: no two of them cover 1,600. */
        for (const value of [500n, 400n])
          await depositIntoCompanyVault(
            { ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
            vault,
            { token: TOKEN, value }
          );
        const people = [aPersonPaidPrivately(1, 'Dana', 1_600n), aPersonPaidPrivately(2, 'Eve', 250n)];
        const here = recordsHere(people);

        /* ---- drawn on the device and filed signed by its seat ---- */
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
          { period: '2026-10' }
        );
        /* ---- raised on the device, and the chain holds it ---- */
        const now = Math.floor(Date.now() / 1000);
        const round = await raiseRunOnDevice(raisingOn(here), {
          runId: drawn.id,
          viewingKey,
          vault,
          opensAt: String(now - 600),
          closesAt: String(now + 3_600)
        });
        expect(round.raisedAt, 'RED WHEN: the raise the device built does not reach the chain').toBeTruthy();
        /* ---- approved by the bar: the founding signer's raise is its approval; the approving device opens it and runs every raise check ---- */
        const proposal = (await store.getProposal(round.id))!;
        await expect(
          openTheRoundHere(
            {
              ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
              sealedProposals: async () => store.listProposals(ACCOUNT_ID)
            },
            ACCOUNT_ID,
            round.id,
            viewingKey,
            false,
            here
          )
        ).resolves.toMatchObject({ vault, chainId: proposal.chainId });

        /* ---- paid from the vault by one function, from what the device made of the records ---- */
        const paidAmong = async (leaves: readonly Hex[]) => {
          const l = accountLedgerOf(chain.held(company));
          return {
            known: true,
            paid: leaves.filter((leaf) => l.movements.member(accountCircuits.paidMovementOf(fromHex(leaf))))
          };
        };
        const leg = {
          records: here,
          accountId: ACCOUNT_ID,
          runId: drawn.id,
          viewingKey,
          deps: {
            detailsOf: vaultDetails,
            runPayload: accountCircuits.runPayload,
            proposalIdOf: accountCircuits.proposalIdOf,
            paidAmong
          }
        };
        const before = chain.applied.length;
        const done = await payAnApprovedLeg(doors, leg);

        /* RED WHEN: the person no two notes cover is refused, or paid before the merge that covers them. */
        expect(done.steps.map((st) => st.kind)).toEqual(['merge', 'payment', 'payment']);
        expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
          [true, ''],
          [true, ''],
          [true, '']
        ]);
        /* RED WHEN: anybody on the run is not recorded paid by the account: each leaf the device made, recorded once. */
        expect([...done.paid].sort()).toEqual([0, 1]);
        const raised = openSealedRun(
          (await store.listRuns(ACCOUNT_ID)).find((r) => r.id === drawn.id)!,
          viewingKey
        );
        const leaves = Object.values(raised.payout ?? {}).flatMap((l) => [...l!.leaves]);
        expect(leaves).toHaveLength(2);
        expect((await paidAmong(leaves as Hex[])).paid).toEqual(leaves);
        /* RED WHEN: a step is sent without being written down first: the merge as a merge, then each person's payment. */
        const journal = await new PaymentJournalInStore(
          records('payment-journal'),
          vault,
          { id: 'ada', wrappingSecret: wrapping.secret },
          signers
        ).open();
        expect(journal.attempts.map((a) => [a.step, a.amount])).toEqual([
          ['merge', 0n],
          ['payment', 1_600n],
          ['payment', 250n]
        ]);
        /* The pool follows the chain: one note left, worth what nobody was paid. */
        const pool = await new SealedNotePool(
          records('pool'),
          { signerId: 'ada', wrappingSecret: wrapping.secret },
          signers
        ).load(vault);
        expect(pool.notes.map((n) => n.value)).toEqual([50n]);

        /* ---- paying again pays nobody ---- */
        const again = await payAnApprovedLeg(doors, leg);
        /* RED WHEN: a person the account records paid is paid, or anything is sent, a second time. */
        expect(again).toMatchObject({ paid: [], sentNotNamed: [], alreadyPaid: [0, 1], steps: [] });
        expect(chain.applied.length).toBe(before + 3);
      }
    );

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
    const governingOn = (here: ReturnType<typeof recordsHere>) => ({
      service: {
        ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
        callState: async () => ({
          account: company,
          blockHash: '00'.repeat(32),
          accountState: base64FromBytes(chain.held(company).serialize()),
          parameters: base64FromBytes(L.LedgerParameters.initialParameters().serialize())
        }),
        sealedProposals: async () => store.listProposals(ACCOUNT_ID)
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
      sleep: async () => undefined,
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
      seatHere: anAdminsSeat,
      paidYet: async () => null,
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
    /** Approved: the founding signer's raise met the bar; the approving device still opens it and runs every raise check. */
    const approved = async (roundId: string, here: CompanyRecordsHere, vault: Hex) => {
      const proposal = (await store.getProposal(roundId))!;
      const opened = await openTheRoundHere(
        {
          ...governedCallServiceThrough(viewOver(api, ACCOUNT_ID)),
          sealedProposals: async () => store.listProposals(ACCOUNT_ID)
        },
        ACCOUNT_ID,
        roundId,
        viewingKey,
        false,
        here
      );
      expect(toHex(accountCircuits.proposalIdOf(fromHex(opened.digest), fromHex(vault), fromHex(opened.salt)))).toBe(
        proposal.chainId.toLowerCase()
      );
      return proposal;
    };

    it(
      "A SPENDING POLICY SET FROM ONE DEVICE: A RUN RAISED AT ITS BAND, APPROVED, CHARGED ON A SECOND DEVICE THAT DID NOT SET IT, AND PAID; A RUN ACROSS THE PERIOD'S END REFUSED AT RAISE, AND A RUN PAST THE PERIOD'S LIMIT REFUSED BEFORE ANY FEE",
      /* Its own time: every step is a proven call on the real ledger, past the suite's default while other files run beside it. */
      { timeout: 90_000 },
      async () => {
        const { vault } = await aFundedVault();
        const now = BigInt(Math.floor(Date.now() / 1000));
        const dana = aPersonPaidPrivately(1, 'Dana', 600n);
        const fay = aPersonPaidPrivately(3, 'Fay', 1_500n);

        /* ---- the policy, set from the founding signer's device: raised, approved and carried out through the routes ---- */
        const set = await setSpendingPolicyOnDevice(governingOn(recordsHere([dana])), {
          viewingKey,
          vault,
          asset: TOKEN,
          terms: policyTermsAt(now)
        });
        /* RED WHEN: a policy cannot be set from a device - nothing in the product would write one. */
        expect(set.state).toBe('done');
        /* The second device reads it from the company's records and the chain, having set nothing. */
        const second = recordsHere([dana, fay]);
        const read = await spendingPolicyHere(
          { records: second, accountId: ACCOUNT_ID, viewingKey },
          { vault, asset: TOKEN }
        );
        /* RED WHEN: the record the setting device filed cannot be opened on another device against what the chain holds. */
        expect(read.state).toBe('set');

        /* ---- a run of 600, raised at its band ---- */
        const first = await drawnAndRaised([dana], '2026-10', vault, now - 600n, now + 3_600n);
        const round = await first.round;
        const raised = openSealedRun(
          (await store.listRuns(ACCOUNT_ID)).find((r) => r.id === first.drawn.id)!,
          viewingKey
        );
        const leg = Object.values(raised.payout ?? {})[0]!;
        /* RED WHEN: a run from a policy vault is raised needing no approvals of its band (the charge then refuses it). */
        expect(leg.required).toBe(1n);
        expect((await store.getProposal(round.id))!.digest).toBe(
          hex(accountCircuits.runPayload(fromHex(leg.root), leg.payees, leg.opensAt, leg.closesAt, 1n))
        );
        await approved(round.id, second, vault);

        /* ---- charged and paid on the second device ---- */
        const device = aSecondDevice();
        const legHere = {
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
        };
        const before = chain.applied.length;
        const done = await payAnApprovedLeg(device, legHere);
        /* RED WHEN: a run from a policy vault is paid without being charged, or charged after its payment. */
        expect(done.steps.map((st) => st.kind)).toEqual(['charge', 'payment']);
        expect(done.steps[0]).toEqual({ kind: 'charge', spentBefore: 0n });
        expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
          [true, ''],
          [true, '']
        ]);
        expect(done.paid).toEqual([0]);
        expect((await paidAmongNow([...leg.leaves] as Hex[])).paid).toEqual([...leg.leaves]);
        /* RED WHEN: the period's total is kept anywhere or not what the chain charged: any device works it out again as 600. */
        if (read.state !== 'set') throw new Error('the policy was not read');
        const period = periodOf(read.policy, { opensAt: leg.opensAt, closesAt: leg.closesAt })!;
        expect(
          await periodTotalHere(
            { ...aSecondDevice(), records: second, accountId: ACCOUNT_ID, viewingKey },
            { vault, asset: TOKEN, period }
          )
        ).toBe(600n);
        /* Paying again charges nothing and pays nobody. */
        const again = await payAnApprovedLeg(aSecondDevice(), legHere);
        /* RED WHEN: paying a run that has paid everybody sends anything - a charge the chain refuses after a fee, or a payment. */
        expect(again).toMatchObject({ paid: [], steps: [] });
        expect(chain.applied.length).toBe(before + 2);

        /* ---- a run whose window crosses the period's end is refused at raise ---- */
        const filed = (await store.listProposals(ACCOUNT_ID)).length;
        const across = await drawnAndRaised([fay], '2026-11', vault, now - 600n, now + 10_000n);
        /* RED WHEN: a run whose window lies in no single period is raised - its approvals and fees are spent on a run no charge can clear. */
        await expect(across.round).rejects.toThrow(/period/u);
        expect((await store.listProposals(ACCOUNT_ID)).length).toBe(filed);
        expect(chain.applied.length).toBe(before + 2);

        /* ---- a run that takes the period past its limit is refused before any fee ---- */
        await depositIntoCompanyVault(
          { ...aSecondDevice(), company: LABEL, pay: wallet, inFlight: inFlightInMemory() },
          vault,
          { token: TOKEN, value: 2_000n }
        );
        const past = await drawnAndRaised([fay], '2026-12', vault, now - 600n, now + 3_600n);
        const pastRound = await past.round;
        await approved(pastRound.id, second, vault);
        const sentBefore = chain.applied.length;
        /* RED WHEN: a run past the period's limit is charged or paid - the chain refuses the charge after a fee, or the vault pays past its limit. */
        await expect(payAnApprovedLeg(aSecondDevice(), { ...legHere, runId: past.drawn.id })).rejects.toThrow(
          /past its limit for the period/u
        );
        expect(chain.applied.length).toBe(sentBefore);
      }
    );

    it("A PAYMENT NO ONE NOTE COVERS DRAWS ON TWO OF THE VAULT'S NOTES, AND THE SERVICE PAYS ITS FEE AS THE VAULT'S OWN COINS", async () => {
      const { vault } = await aFundedVault();
      const doors = {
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
        seatHere: anAdminsSeat
      };
      await depositIntoCompanyVault({ ...doors, company: LABEL, pay: wallet, inFlight: inFlightInMemory() }, vault, {
        token: TOKEN,
        value: 500n
      });
      const run = await anApprovedRun(vault, 1_200n);
      const order = run.order();
      const before = chain.applied.length;
      /* RED WHEN: the fee payer refuses a payment that spends two of the vault's coins, which the contract and the planner allow. */
      await payPrivatelyFromCompanyVault(doors, { order, payment: order.payments[0]! });
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('proven-moving-the-vaults-own-coins');
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      const pool = await new SealedNotePool(
        records('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(pool.notes.map((n) => n.value)).toEqual([300n]);
    });

    it('THE SAME PERSON IS NOT OFFERED TWICE, AND A SECOND PAYMENT BUILT ANYWAY IS REFUSED BY THE ACCOUNT', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 100n);
      const doors = {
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
        seatHere: anAdminsSeat
      };
      const first = run.order();
      await payPrivatelyFromCompanyVault(doors, { order: first, payment: first.payments[0]! });
      /* RED WHEN: `paid` is not read back from the account - the device would be offered the person again. */
      const again = run.order();
      await expect(payPrivatelyFromCompanyVault(doors, { order: again, payment: again.payments[0]! })).rejects.toThrow(
        /already records this person paid/
      );
      /* Built anyway from the stale order: the account's own record refuses it on this device, so nothing reaches the service or chain. */
      const poolBefore = await new SealedNotePool(
        records('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      const applied = chain.applied.length;
      const payoutsSent = arrivals.length;
      await expect(payPrivatelyFromCompanyVault(doors, { order: first, payment: first.payments[0]! })).rejects.toThrow(
        /already been made/
      );
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.length).toBe(payoutsSent);
      const poolAfter = await new SealedNotePool(
        records('pool'),
        { signerId: 'ada', wrappingSecret: wrapping.secret },
        signers
      ).load(vault);
      expect(poolAfter.notes).toEqual(poolBefore.notes);
    });

    it('A PAYMENT FOR SOMEBODY THE SIGNERS DID NOT APPROVE IS BUILT AND REFUSED BY THE ACCOUNT, AND THE SERVICE READS IT AS A PAYMENT OUT', async () => {
      const { vault } = await aFundedVault();
      const run = await anApprovedRun(vault, 100n);
      const order = run.order();
      /* Another amount for the same person: the leaf is no longer the approved one. */
      const forged = { ...order.payments[0]!, amount: '999' };
      const applied = chain.applied.length;
      await expect(
        payPrivatelyFromCompanyVault(
          {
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
            seatHere: anAdminsSeat
          },
          { order, payment: forged }
        )
      ).rejects.toThrow();
      /* The account's own check stops it inside the call, before anything reaches the service. */
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.filter((a) => a === 'proven-moving-the-vaults-own-coins')).toEqual([]);
    });

    it("THE SERVICE'S READER ACCEPTS THE PAYMENT THE DEVICE BUILT, AND ONLY FOR THIS VAULT AND THIS COMPANY", async () => {
      const { vault, note } = await aFundedVault();
      const run = await anApprovedRun(vault, 250n);
      const order = run.order();
      const { payments: _p, ...round } = order;
      const chainNow = await service.payoutState(vault);
      const built = await builder().payout({
        vault,
        account: company,
        order: round,
        payment: order.payments[0]!,
        note: {
          nonce: note.nonce,
          token: note.token,
          value: note.value.toString(),
          createdIn: (
            await new SealedNotePool(
              records('pool'),
              { signerId: 'ada', wrappingSecret: wrapping.secret },
              signers
            ).load(vault)
          ).notes[0]!.createdIn
        },
        events: await builder().eventsOf({
          transactionHash: (
            await new SealedNotePool(
              records('pool'),
              { signerId: 'ada', wrappingSecret: wrapping.secret },
              signers
            ).load(vault)
          ).notes[0]!.createdIn!,
          indexer: {
            indexerUri: 'https://indexer.example/api/v3/graphql',
            indexerWsUri: 'wss://indexer.example/api/v3/graphql/ws'
          }
        }),
        chain: chainNow,
        /* The vault's secret, read back from the company's records and opened on this device, as a payment out opens it. */
        secret: await theSecretReadBack(vault)
      });
      const tx = L.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', Buffer.from(built.tx, 'base64'));
      /* RED WHEN: the reader's shape stops matching what the SDK builds - two calls, one contract-owned input, a payee and a change. */
      expect(refusalForPayout(tx, { vault, account: company })).toBeNull();
      expect(refusalForPayout(tx, { vault, account: 'c1'.repeat(32) })).toMatch(/must call this vault's payout/);
      expect(refusalForPayout(tx, { vault: 'ee'.repeat(32), account: company })).toMatch(
        /must call this vault's payout/
      );
      /* Exactly these two calls. The SDK adds the account's first and the vault's last, and the transaction read back
       * lists them the other way round, which is why the reader compares them as a set. */
      expect([...(tx.intents?.values() ?? [])][0]!.actions.map(calledAt).sort()).toEqual(
        [`${company}/recordPaymentFromVault`, `${vault}/payout`].sort()
      );
      /* One of the vault's coins in; one person's coin and the vault's change out. */
      const offer = (tx.guaranteedOffer ?? [...(tx.fallibleOffer?.values() ?? [])][0])!;
      expect(offer.inputs.map((i) => String(i.contractAddress).toLowerCase())).toEqual([vault]);
      expect(
        offer.outputs
          .map((o) => (o.contractAddress === undefined ? 'person' : String(o.contractAddress).toLowerCase()))
          .sort()
      ).toEqual(['person', vault].sort());
    });

    /* ------------------------------------------------ a public payment out */

    /* Not NIGHT: this chain holds NIGHT's supply fixed, and a vault funded from nothing would break it. */
    const PUBLIC_TOKEN = 'a8'.repeat(32) as Hex;
    /**
     * A vault that already holds public money, put there by its public deposit circuit straight onto this chain, which does not
     * check balance: how the test gets public money in, not how a company does.
     */
    const holdingPublicly = async (vault: Hex, amount: bigint, token: Hex = PUBLIC_TOKEN) => {
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const built = await callsTheProductBuilds().buildCall(
        vaultZk,
        {
          compiledContract: vaultCompiled({
            noteToSpend: () => {
              throw new Error('nothing here spends');
            },
            nonceSecret: () => {
              throw new Error('nothing here spends');
            }
          }),
          circuitId: 'depositUnshielded',
          contractAddress: vault,
          coinPublicKey: keys.coinPublicKey,
          network: NET,
          read: readFrom(asRuntime(chain.held(vault))),
          args: [fromHex(token), amount]
        },
        keys.encryptionPublicKey
      );
      const r = chain.apply(theTransaction(built.private.transaction));
      if (!r.ok) throw new Error(`the chain refused the public deposit: ${r.error}`);
      chain.applied.pop();
    };
    const publicBalance = (vault: Hex, token: Hex = PUBLIC_TOKEN): bigint => {
      let held = 0n;
      for (const [type, value] of chain.held(vault).balance)
        if (String('raw' in type ? type.raw : '') === token) held += value;
      return held;
    };
    const USER = 'c3'.repeat(32);
    const publicDoors = (run: { leaf: Hex }) => ({
      ...pacing,
      service,
      builder: builder(),
      account: readAccountAddress(company)!,
      onChain: walletReads,
      paidYet: async () =>
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
    });

    it("ONE PERSON IS PAID PUBLICLY: THE VAULT'S PUBLIC PAYOUT PAYS THEIR PUBLIC ADDRESS, AND THE ACCOUNT RECORDS IT", async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      expect(publicBalance(vault)).toBe(1_000n);
      const run = await anApprovedRun(vault, 250n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const order = run.order();
      expect(order.payments.map((p) => [p.kind, p.paid])).toEqual([['unshielded', false]]);
      const before = chain.applied.length;
      const notesBefore = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));

      const done = await payPubliclyFromCompanyVault(publicDoors(run), { order, payment: order.payments[0]! });

      /* RED WHEN: the payment does not reach the chain through the public door, or the chain refuses it. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('proven-moving-the-vaults-own-coins');
      expect(done.txRef).toBe(String(chain.applied.at(-1)!.tx.identifiers()[0]));
      const tx = chain.applied.at(-1)!.tx;
      /* RED WHEN: a public payee is paid through anything but the vault's public payout. */
      expect([...(tx.intents?.values() ?? [])][0]!.actions.map(calledAt).sort()).toEqual(
        [`${company}/recordPaymentFromVault`, `${vault}/payoutUnshielded`].sort()
      );
      /* RED WHEN: the money goes anywhere but the payee's public address, or in another amount or token. */
      const outs = [...(tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.type).toLowerCase(), o.value])).toEqual([
        [USER, PUBLIC_TOKEN, 250n]
      ]);
      /* The vault's public money went down by the payment, and its private notes were not touched. */
      expect(publicBalance(vault)).toBe(750n);
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual(notesBefore);
      /* RED WHEN: the account does not record the public payee paid - a second payment would then be offered. */
      expect(
        accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
      ).toBe(true);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
      /* RED WHEN: the service's reader for a public payment stops matching what the SDK builds, or its reader for a
       * private payment would take a public one. */
      expect(refusalForPublicPayout(tx, { vault, account: company })).toBeNull();
      expect(refusalForPayout(tx, { vault, account: company })).toMatch(
        /^this is not a private payment out of this company's vault/
      );
    });

    it('A PUBLIC PAYEE IS NOT PAID TWICE: NOT OFFERED AGAIN, AND A SECOND PAYMENT BUILT ANYWAY IS REFUSED BY THE ACCOUNT', async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      const run = await anApprovedRun(vault, 100n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const first = run.order();
      await payPubliclyFromCompanyVault(publicDoors(run), { order: first, payment: first.payments[0]! });
      const again = run.order();
      /* RED WHEN: `paid` is not read back from the account for a public payee. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(run), { order: again, payment: again.payments[0]! })
      ).rejects.toThrow(/already records this person paid/);
      const applied = chain.applied.length;
      const sentBefore = arrivals.length;
      /* Built anyway from the order read before: the account refuses it while it is built, so nothing is sent. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(run), { order: first, payment: first.payments[0]! })
      ).rejects.toThrow(/already been made/);
      expect(chain.applied.length).toBe(applied);
      expect(arrivals.length).toBe(sentBefore);
      expect(publicBalance(vault)).toBe(900n);
    });

    it('A PRIVATE PAYEE IS NEVER PAID PUBLICLY, AND A PUBLIC PAYEE NEVER PRIVATELY', async () => {
      const { vault } = await aFundedVault();
      await holdingPublicly(vault, 1_000n);
      const privateRun = await anApprovedRun(vault, 100n);
      const priv = privateRun.order();
      const applied = chain.applied.length;
      const sentBefore = arrivals.length;
      /* RED WHEN: the public door takes a payment the leg names private. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), { order: priv, payment: priv.payments[0]! })
      ).rejects.toThrow(/not a public one/);
      /* RED WHEN: the public builder takes a private address because the payment was relabelled public. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), {
          order: priv,
          payment: { ...priv.payments[0]!, kind: 'unshielded' }
        })
      ).rejects.toThrow(/is not a public payee address for undeployed/);
      /* RED WHEN: the account pays a private payee's approved leaf to a public address - the leaf is built by kind. */
      await expect(
        payPubliclyFromCompanyVault(publicDoors(privateRun), {
          order: priv,
          payment: {
            ...priv.payments[0]!,
            kind: 'unshielded',
            payee: unshieldedPayeeFor(USER, NET).bech32,
            token: PUBLIC_TOKEN
          }
        })
      ).rejects.toThrow(/that payee is not in the approved run/);
      /* RED WHEN: the device's public builder takes a payment the leg names private, whatever the page asked. */
      const chainNow = await service.payoutState(vault);
      const { payments: _p, ...round } = priv;
      await expect(
        builder().payoutPublicly({ vault, account: company, order: round, payment: priv.payments[0]!, chain: chainNow })
      ).rejects.toThrow(/^this payment is not a public one, so it is not built as one\. Nothing was built\.$/);
      expect(privateRun.order().payments.map((p) => p.paid)).toEqual([false]);

      const publicRun = await anApprovedRun(vault, 100n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const pub = publicRun.order();
      const privateDoors = {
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
        seatHere: anAdminsSeat
      };
      /* RED WHEN: the device's private builder takes a payment the leg names public, whatever the page asked. */
      const { payments: _q, ...pubRound } = pub;
      await expect(
        builder().payout({
          vault,
          account: company,
          order: pubRound,
          payment: pub.payments[0]!,
          note: { nonce: '01'.repeat(32), token: PUBLIC_TOKEN, value: '1000', createdIn: '02'.repeat(32) },
          events: [],
          chain: chainNow,
          secret: await theSecretReadBack(vault)
        })
      ).rejects.toThrow(/^this payment is not a private one, so it is not built as one\. Nothing was built\.$/);
      /* RED WHEN: the private door takes a payment the leg names public. */
      await expect(
        payPrivatelyFromCompanyVault(privateDoors, { order: pub, payment: pub.payments[0]! })
      ).rejects.toThrow(/not a private one/);
      /* RED WHEN: the private builder takes a public address relabelled private (named in the private token, so the decode refuses). */
      await expect(
        payPrivatelyFromCompanyVault(privateDoors, {
          order: pub,
          payment: { ...pub.payments[0]!, kind: 'shielded', token: TOKEN }
        })
      ).rejects.toThrow(/is not a payee address for undeployed[\s\S]*It must be a shield-addr/);
      expect(publicRun.order().payments.map((p) => p.paid)).toEqual([false]);
      /* Only the public run's raise (propose) was sent since `applied`: the raise is the approval, and every refused payment above sent nothing. */
      expect(chain.applied.length).toBe(applied + 1);
      expect(arrivals.length).toBe(sentBefore);
      expect(publicBalance(vault)).toBe(1_000n);
    });

    /* A company with these people admitted on a signer's device, and one month's run drawn over them as the device draws it. */
    const aPayrollWithBothKinds = async (people: readonly { name: string; amount: bigint; payee: Payee }[]) => {
      const drawnIn = await freshStore();
      const row: Asset = {
        code: TOKEN,
        symbol: 'tPAY',
        name: 'Test Pay',
        decimals: 0,
        ledger: { shielded: TOKEN, unshielded: TOKEN } as Asset['ledger'],
        enabled: true,
        sortOrder: 1
      };
      const registry = new StaticAssetRegistry([row]);
      const ledger = new SimulatedLedger(MidnightCommitments);
      const accounts = new AccountService(drawnIn, ledger, MidnightCommitments);
      const label = drawCompanyLabel();
      const created = await accounts.create(
        'Acme',
        [{ name: 'Ada', role: 'admin', userId: 'usr_founder' }],
        1,
        undefined,
        label
      );
      const here: CompanyHere = {
        accountId: created.account.id,
        viewingKey: created.viewingKey as Hex,
        label,
        registry,
        ...payingStateOf((await ledger.fetch(created.account.id, 0))!.sealedState, created.viewingKey as Hex)
      };
      const roster = people.map(({ name, amount, payee }) =>
        payeeHere(here, {
          name,
          email: `${name.toLowerCase()}@acme.example`,
          asset: TOKEN,
          baseAmount: amount,
          address: payee,
          payslipKey: newWrappingKeypair().publicKey,
          keyFrom: null
        })
      );
      const runId = await aRunDrawnHere(drawnIn, here, '2026-09', roster, null);
      return { run: openSealedRun((await drawnIn.getRun(runId))!, here.viewingKey), roster, here };
    };

    /** What a signer's device raises one leg of `run` from: its people's payments, its identity and the company's paying state. */
    const legInputsHere = (here: CompanyHere, run: PayrollRun, roster: readonly RosterEmployee[], leg: RunLeg) => {
      const paid = legEmployees(run, leg);
      return {
        accountId: here.accountId,
        runId: runIdForLeg(run, leg),
        seeds: here.seeds,
        epoch: currentPayoutSeed(here.seeds).epoch,
        facts: factsOfThePaid(paid, (id) => roster.find((p) => p.id === id), here.registry),
        pay: { key: here.payKey, records: payRecordsOf(run, paid) },
        asset: assetOfLeg(leg),
        form: formOfLeg(leg),
        leg
      };
    };

    /** One leg of the product's run, built by the product's own builder from the payroll service's own material, raised and approved on the account. */
    const aRaisedLeg = async (vault: Hex, inputs: ReturnType<typeof legInputsHere>, changeSeed: number) => {
      const token = inputs.asset as Hex;
      const amounts = inputs.facts.map((f) => f.amount);
      const run = buildRun(
        inputs.seeds,
        {
          accountId: inputs.accountId,
          runId: inputs.runId,
          epoch: inputs.epoch ?? currentPayoutSeed(inputs.seeds).epoch
        },
        inputs.facts,
        vaultDetails,
        inputs.pay,
        token
      );
      const now = BigInt(Math.floor(Date.now() / 1000));
      const window = { from: now - 600n, until: now + 3_600n };
      const c = change(0n, changeSeed);
      const idFrom = (leaves: Hex[], w: { from: bigint; until: bigint }) =>
        toHex(
          accountCircuits.proposalIdOf(
            accountCircuits.runPayload(
              fromHex(rootOfTestLeaves(leaves, amounts, fromHex(token))),
              BigInt(leaves.length),
              w.from,
              w.until,
              0n
            ),
            fromHex(vault),
            c.salt
          )
        );
      const id = idFrom(run.tree.leaves, window);
      const staged = {
        ...founder,
        assetId: c.asset,
        changeAmount: c.amount,
        changeBatchDigest: c.batch,
        proposalSalt: c.salt
      };
      /* The founding signer's raise is its own approval, which meets the vault's bar. */
      await callAccount(
        'propose',
        [
          ZERO_32,
          fromHex(run.tree.root),
          run.tree.payees,
          window.from,
          window.until,
          0n,
          true,
          fromHex(vault),
          now + 86_400n
        ],
        staged
      );
      const paidNow = () =>
        new Set(
          run.tree.leaves.filter((leaf) =>
            accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(leaf)))
          )
        );
      const order = () => {
        const out = assemblePrivatePayments({
          order: {
            asset: token,
            form: inputs.form,
            vault,
            proposal: id,
            salt: toHex(c.salt),
            root: run.tree.root,
            payees: run.tree.payees,
            opensAt: window.from,
            closesAt: window.until
          },
          leaves: run.tree.leaves,
          window,
          idFrom,
          built: run,
          facts: inputs.facts,
          paid: paidNow()
        });
        if ('refusal' in out) throw new Error(out.refusal);
        return out.order;
      };
      return { order, leaves: run.tree.leaves as Hex[], leaf: run.tree.leaves[0]! as Hex };
    };

    /*
     * A payroll with both kinds of payee in one token, raised as two runs side by side by the product's own split, each
     * approved on its own: every person paid exactly once, privately from notes or publicly from the balance.
     */
    it('A PAYROLL WITH BOTH KINDS OF PAYEE IS TWO RUNS, AND EVERY PERSON IS PAID: THE PRIVATE RUN PRIVATELY, THE PUBLIC RUN PUBLICLY', async () => {
      const { vault } = await aFundedVault();
      /* The same token, held publicly too. */
      await holdingPublicly(vault, 1_000n, TOKEN);
      expect(publicBalance(vault, TOKEN)).toBe(1_000n);
      const keys = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
      const privatePayee = payeeAddressFromKeys(
        { coinPublicKey: keys.coinPublicKey as Hex, encryptionPublicKey: keys.encryptionPublicKey as Hex },
        NET
      );
      const publicPayee = unshieldedPayeeFor(USER, NET);
      const mixed = [
        { payee: privatePayee, token: TOKEN, amount: 250n },
        { payee: publicPayee, token: TOKEN, amount: 100n }
      ];
      /* RED WHEN one run is built over both kinds of payee, so one approval covers two kinds of money. */
      expect(() =>
        buildRun(
          [{ epoch: 0, seed: 'ab'.repeat(32) }],
          { accountId: ACCOUNT_ID, runId: 'run_both', epoch: 0 },
          mixed,
          vaultDetails,
          payFor(mixed),
          TOKEN
        )
      ).toThrow(/^This run has both private and public payments/);

      /* ---- the product's split: one month's run, raised as one leg per form ---- */
      /* Robin hands over a public address; Dana and Eve private ones. */
      const aPrivateAddress = () => {
        const k = L.ZswapSecretKeys.fromSeed(new Uint8Array(randomBytes(32)));
        return payeeAddressFromKeys(
          { coinPublicKey: k.coinPublicKey as Hex, encryptionPublicKey: k.encryptionPublicKey as Hex },
          NET
        );
      };
      const { run, roster, here } = await aPayrollWithBothKinds([
        { name: 'Robin', amount: 100n, payee: publicPayee },
        { name: 'Dana', amount: 250n, payee: aPrivateAddress() },
        { name: 'Eve', amount: 150n, payee: aPrivateAddress() }
      ]);
      const privately = runLegOf(TOKEN, 'shielded');
      const publicly = runLegOf(TOKEN, 'unshielded');
      const legs = legsOfRun(run).map((leg) => {
        const people = legEmployees(run, leg);
        return {
          leg,
          form: formOfLeg(leg),
          total: people.reduce((sum, e) => sum + e.amount, 0n),
          people: people.map((e) => e.id)
        };
      });
      /* RED WHEN the device draws a payroll with both kinds of payee as one run, or as anything but one leg per form. */
      expect(
        legs.map((l) => [l.leg, l.form, l.total]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      ).toEqual(
        [
          [privately, 'shielded', 400n],
          [publicly, 'unshielded', 100n]
        ].sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      );
      /* RED WHEN somebody is on both legs, or on neither: paid twice, or never. */
      const onALeg = legs.flatMap((l) => l.people);
      expect(onALeg.slice().sort()).toEqual(run.employees.map((e) => e.id).sort());
      expect(new Set(onALeg).size).toBe(run.employees.length);
      const privateInputs = legInputsHere(here, run, roster, privately);
      const publicInputs = legInputsHere(here, run, roster, publicly);
      expect([privateInputs.facts.map((f) => f.payee.kind), publicInputs.facts.map((f) => f.payee.kind)]).toEqual([
        ['shielded', 'shielded'],
        ['unshielded']
      ]);
      expect(publicInputs.facts[0]!.payee.bech32).toBe(publicPayee.bech32);

      /* ---- each leg raised and approved on its own, and every payment of each paid ---- */
      const privateRun = await aRaisedLeg(vault, privateInputs, 51);
      const publicRun = await aRaisedLeg(vault, publicInputs, 52);
      expect([privateRun.order().payments.map((p) => p.kind), publicRun.order().payments.map((p) => p.kind)]).toEqual([
        ['shielded', 'shielded'],
        ['unshielded']
      ]);

      const before = chain.applied.length;
      const privateDoors = () => ({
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
        seatHere: anAdminsSeat
      });
      for (let i = 0; i < 2; i += 1) {
        const priv = privateRun.order();
        const next = priv.payments.find((p) => !p.paid)!;
        await payPrivatelyFromCompanyVault(privateDoors(), { order: priv, payment: next });
      }
      const pub = publicRun.order();
      await payPubliclyFromCompanyVault(publicDoors(publicRun), { order: pub, payment: pub.payments[0]! });

      /* RED WHEN any payment of either run does not reach the chain, or the chain refuses it: three people, three payments. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([
        [true, ''],
        [true, ''],
        [true, '']
      ]);
      /* RED WHEN anybody on the payroll is not recorded paid: every person is paid, each by their own run's leaf. */
      const account = accountLedgerOf(chain.held(company));
      expect(
        [...privateRun.leaves, ...publicRun.leaves].map((leaf) =>
          account.movements.member(accountCircuits.paidMovementOf(fromHex(leaf)))
        )
      ).toEqual([true, true, true]);
      expect([...privateRun.order().payments, ...publicRun.order().payments].map((p) => p.paid)).toEqual([
        true,
        true,
        true
      ]);
      /* The public run moved the vault's public balance of the token; the private run spent notes of it. */
      expect(publicBalance(vault, TOKEN)).toBe(900n);
      expect(vaultLedgerOf(chain.held(vault)).payments).toBe(3n);
      /* RED WHEN a person already paid can be paid again: the account refuses a second payment of the same leaf, and nothing lands. */
      const again = privateRun.order();
      await expect(
        payPrivatelyFromCompanyVault(privateDoors(), { order: again, payment: again.payments[0]! })
      ).rejects.toThrow();
      expect(chain.applied.length).toBe(before + 3);
    });

    /* ------------------------------------------- a public deposit from the page */

    /** A public token the page can offer, in a registry of its own: `PUBLIC_TOKEN` has no private form. */
    const PUBLIC_ASSET: Asset = {
      code: PUBLIC_TOKEN,
      symbol: 'PUBT',
      name: 'A public token',
      decimals: 0,
      ledger: { shielded: null, unshielded: PUBLIC_TOKEN } as Asset['ledger'],
      enabled: true,
      sortOrder: 1
    };
    const PUBLIC_REGISTRY = new StaticAssetRegistry([PUBLIC_ASSET]);
    /** The depositor's wallet, paying publicly: it reads the page's ask as the product wallet does, balances through the SDK and checks what it added. */
    const aPublicWallet = async (values: readonly bigint[]) => {
      const w = await aWalletThatPaysPublicly(NET);
      const seededAt = chain.apply(theTransaction(w.seedTransaction(PUBLIC_TOKEN, values)));
      if (!seededAt.ok) throw new Error(`the depositor's public coins were not seeded: ${seededAt.error}`);
      chain.applied.pop();
      w.holdWhatTheChainSays(chain.state.utxo.utxos);
      const asProven = {
        Transaction: {
          deserialize: (_s: string, _p: string, b: 'pre-binding', raw: Uint8Array) =>
            L.Transaction.deserialize('signature', 'pre-proof', b, raw)
        }
      };
      const asked: { pays: string; leaves: unknown }[] = [];
      const pay = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
        const read = readWhatThePageAsks(asProven, ask.transaction, ask.vault);
        asked.push({ pays: read.pays, leaves: read.leaves });
        const paid = await w.payFor(read.tx);
        const why = whyThePublicBalancingIsNotWhatWasApproved({ baseTransaction: paid }, read.leaves[0]!, w.address);
        if (why !== null) throw new Error(why);
        return { transaction: base64FromBytes(theTransaction(paid).bind().serialize()), leaves: read.leaves };
      };
      return { wallet: w, pay, asked };
    };

    it("A COMPANY PUTS A PUBLIC TOKEN INTO ITS VAULT FROM THE PAGE: ONE PUBLIC DEPOSIT, OF THIS AMOUNT, INTO THIS VAULT, PAID FROM THE WALLET'S OWN PUBLIC COINS", async () => {
      const { vault } = await aFundedVault();
      const { wallet: itsWallet, pay, asked } = await aPublicWallet([600n, 700n]);
      expect(publicBalance(vault)).toBe(0n);
      const before = chain.applied.length;
      const notesBefore = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };

      const done = await depositFromSource(doors, vault, publicTokenFromTheWallet(pay, PUBLIC_REGISTRY), {
        code: PUBLIC_TOKEN,
        value: 900n
      });

      /* RED WHEN: the deposit does not reach the chain through the public deposit route, or the chain refuses it. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      expect(arrivals.at(-1)).toBe('finished-by-the-depositor');
      /* RED WHEN: the service is told the deposit's token and amount beside the transaction that carries them. */
      expect(sent.some((b) => b.includes('"amount"') || b.includes(`"token":"${PUBLIC_TOKEN}"`))).toBe(false);
      expect(done.txRef).toBe(String(chain.applied.at(-1)!.tx.identifiers()[0]));
      /* RED WHEN: the wallet is asked as for a private deposit, or is shown another token or amount. */
      expect(asked).toEqual([{ pays: 'public', leaves: [{ token: PUBLIC_TOKEN, amount: '900', kind: 'unshielded' }] }]);
      const tx = chain.applied.at(-1)!.tx;
      /* RED WHEN: a public deposit is anything but the vault's public deposit. */
      expect([...(tx.intents?.values() ?? [])].flatMap((i) => i.actions.map(calledAt))).toEqual([
        `${vault}/depositUnshielded`
      ]);
      /* RED WHEN: the vault receives another amount, or the page's deposit is paid in the wrong section and never balances. */
      expect(publicBalance(vault)).toBe(900n);
      /* The wallet spent both coins and took 400 back as change; nobody else was paid. */
      const outs = [...(tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.value)])).toEqual([
        [itsWallet.address.toLowerCase(), '400']
      ]);
      /* No private coin moved and the vault's notes were not touched: nothing is recorded on the device for public money. */
      expect(tx.guaranteedOffer).toBeUndefined();
      expect([...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c))).toEqual(notesBefore);
      /* RED WHEN: the service's reader stops matching what the page and the wallet build, or takes it for another vault. */
      const addressOf = L.addressFromKey as (o: unknown) => string;
      expect(refusalForPublicDeposit(tx, { vault, addressOf })).toBeNull();
      expect(refusalForPublicDeposit(tx, { vault: 'ee'.repeat(32), addressOf })).toMatch(
        /must call this vault's public deposit/
      );
      /* And the private deposit's reader never takes it. */
      expect(refusalForDeposit(tx, { vault })).not.toBeNull();
    });

    it('A VAULT FUNDED BY A PUBLIC DEPOSIT FROM THE PAGE PAYS A PUBLIC PAYEE FROM THE PAGE', async () => {
      const { vault } = await aFundedVault();
      const { pay } = await aPublicWallet([1_000n]);
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };
      await depositFromSource(doors, vault, publicTokenFromTheWallet(pay, PUBLIC_REGISTRY), {
        code: PUBLIC_TOKEN,
        value: 1_000n
      });
      expect(publicBalance(vault)).toBe(1_000n);
      const run = await anApprovedRun(vault, 250n, { payee: unshieldedPayeeFor(USER, NET), token: PUBLIC_TOKEN });
      const order = run.order();
      const before = chain.applied.length;

      await payPubliclyFromCompanyVault(publicDoors(run), { order, payment: order.payments[0]! });

      /* RED WHEN: money a company put in publicly from the page cannot be paid out publicly from the page. */
      expect(chain.applied.slice(before).map((a) => [a.ok, a.error])).toEqual([[true, '']]);
      const outs = [...(chain.applied.at(-1)!.tx.intents?.values() ?? [])].flatMap((i) => [
        ...(i.guaranteedUnshieldedOffer?.outputs ?? []),
        ...(i.fallibleUnshieldedOffer?.outputs ?? [])
      ]);
      expect(outs.map((o) => [String(o.owner).toLowerCase(), String(o.type).toLowerCase(), o.value])).toEqual([
        [USER, PUBLIC_TOKEN, 250n]
      ]);
      expect(publicBalance(vault)).toBe(750n);
      expect(run.order().payments.map((p) => p.paid)).toEqual([true]);
    });

    it('THE SERVICE SENDS NO PUBLIC DEPOSIT IT IS TOLD MORE THAN THE TRANSACTION OF, OR THAT NOBODY PAID FOR, AND NO MONEY MOVES', async () => {
      const { vault } = await aFundedVault();
      /* One coin for each deposit the wallet pays for below, since it forgets a coin once it has paid with it. */
      const { pay } = await aPublicWallet([1_000n, 1_000n, 1_000n, 1_000n]);
      const doors = {
        ...pacing,
        service,
        me,
        myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
        signers,
        records,
        onChain: walletReads,
        company: LABEL,
        account: readAccountAddress(company)!,
        builder: builder(),
        inFlight: inFlightInMemory()
      };
      const applied = chain.applied.length;
      const refusedBy = async (svc: VaultService) => {
        const e = await depositFromSource(
          { ...doors, service: svc },
          vault,
          publicTokenFromTheWallet(pay, PUBLIC_REGISTRY),
          { code: PUBLIC_TOKEN, value: 300n }
        ).then(
          () => null,
          (err: Error) => err.message
        );
        return e;
      };
      /* RED WHEN: the service takes a public deposit from a page that names its token and amount beside the transaction. */
      const toldMore: VaultService['depositPublicly'] = (v, tx) =>
        http(`${at}/vaults/${v}/public-deposit`, { method: 'POST', body: { tx, token: PUBLIC_TOKEN, amount: '300' } });
      expect(await refusedBy({ ...service, depositPublicly: toldMore })).toMatch(
        /^the public deposit was not sent, so no money has moved yet\.[\s\S]*The service said: this request does not carry the public deposit's transaction and nothing else/
      );
      /* RED WHEN: the service sends a deposit nobody's public money paid for: the page's own, unbalanced. */
      const theWalletPaidNothing = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
        const t = L.Transaction.deserialize(
          'signature',
          'pre-proof',
          'pre-binding',
          Buffer.from(ask.transaction, 'base64')
        );
        return {
          transaction: base64FromBytes(t.bind().serialize()),
          leaves: [{ token: PUBLIC_TOKEN, amount: '300', kind: 'unshielded' }]
        };
      };
      await expect(
        depositFromSource(doors, vault, publicTokenFromTheWallet(theWalletPaidNothing, PUBLIC_REGISTRY), {
          code: PUBLIC_TOKEN,
          value: 300n
        })
      ).rejects.toThrow(/nobody's public money pays for it/);
      /* RED WHEN: the service sends a private deposit's route a public one. */
      const intoThePrivateRoute = await refusedBy({ ...service, depositPublicly: (v, tx) => service.deposit(v, tx) });
      expect(intoThePrivateRoute).toMatch(
        /^the public deposit was not sent, so no money has moved yet\.[\s\S]*The service said: this deposit moves public money as well/
      );
      expect(chain.applied.length).toBe(applied);
      expect(publicBalance(vault)).toBe(0n);
    });
  }
);
