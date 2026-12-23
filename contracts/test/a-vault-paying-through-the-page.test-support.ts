/** A company of one whose vault is paid out of from its founding signer's device, through the routes the page calls, on
 * the ledger's own state machine: registered in the caller's describe, fresh for each test. */
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { companyLabelOf, readAccountAddress } from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { openAccount, sealAccount } from 'vaults-core/core/account.js';
import {
  fromHex,
  type Hex,
  type newSigningKeypair,
  newWrappingKeypair,
  signingPublicKeyOf,
  toHex
} from 'vaults-core/core/crypto.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import type { SeatOpening } from 'vaults-core/core/seat-opening.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys } from 'vaults-core/core/vault-keys.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from 'vaults-core/core/wallet-unlock.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { openNonceSecrets, recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { DEPLOYED_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from 'vaults-core/midnight/note-index.js';
import type { Payee } from 'vaults-core/midnight/payee-address.js';
import { buildRun } from 'vaults-core/midnight/payout-tree.js';
import { assemblePrivatePayments } from 'vaults-core/midnight/private-payment-wire.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import { startingLedgerFrom } from 'vaults-core/midnight/vault-circuits.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { accountVerifierKeysIn } from 'vaults-core/midnight/verifier-keys.js';
import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { type ASeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { accountAddressFrom, vaultAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { payeeAddressFromKeys, payFor } from 'vaults-core/testing/payees.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { servedBytes } from 'vaults-core/testing/served-state.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { base64FromBytes, readWhatThePageAsks } from 'vaults-wallet/chain/balance-for-page';
import { accountFieldsIn, seatsInAccountState, vaultInState } from 'vaults-wallet/chain/company-label-on-chain';
import { FOUNDING_SEAT } from 'vaults-wallet/keyring/founding-seat';
import { type DeviceSigner } from 'vaults-web-shared/deposit-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { manifestServiceOf, serviceSource } from 'vaults-web-shared/records-source.js';
import { storeReachOver, viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { readTransaction } from 'vaults-web-shared/vault-builder.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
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
import { afterEach, beforeEach } from 'vitest';

import type { CompanyWritesAt } from '../../src/db/company-at.js';
import type { PostgresStore } from '../../src/db/postgres-store.js';
import type { CompanyWriteScopeOf } from '../../src/db/scopes.js';
import {
  NOTHING_IS_KEPT_ELSEWHERE,
  openVaultRecords,
  type PostgresCompanyRecords
} from '../../src/db/vault-records.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { companyCheck } from '../../src/server/readers-route.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { runRoutes } from '../../src/server/run-routes.js';
import { type DirectoryOf, directoryOf, seatDirectoryRoutes } from '../../src/server/seat-directory-route.js';
import {
  companyVaultAt,
  mountVaultRecords,
  vaultAccountFromTheIndexer
} from '../../src/server/vault-records-authority.js';
import { aServedDatabase } from '../../src/testing/fresh-store.js';
import { aCompanyMade, theMembersScope } from '../../src/testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../../src/testing/signed-in-here.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { type AnyTransaction, Chain } from './a-chain-of-one-transaction-a-block.js';
import { ledgerReading } from './a-ledger-reading-unproven-transactions.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
import { anAccountBornHeld } from './an-account-born-held.js';
import { keysFoldedIntoTheRoster } from './keys-folded-into-the-roster.js';
import {
  change,
  COMPANY_LABEL,
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  privateStateFor,
  raiseHeadOf,
  rootOfTestLeaves,
  ZERO_32
} from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';
import {
  directoryChainOver,
  directoryHereOver,
  fileOwnEntry,
  judgeOver,
  madeForTheWallet,
  mayFileUnderOver,
  walletReadsOver
} from './the-chain-as-a-wallet-reads-it.js';
import { sealingKeysPublished, theWalletsSeat } from './the-seats-sealing-keys-on-the-chain.js';

const COMPILED = await theCompiledAccount();

/** The paying signer's seat as their device believes it: an admin's, which may file the vault's records. */
export const anAdminsSeat = async () => ({ role: 'admin' as const, retired: null });
/** Deposits or payments on their way, kept for the length of one test, sealed as the page keeps them. */
const keptOnThisDevice = <T>(kind: 'deposit' | 'payment'): KeptOnThisDevice<T> =>
  sealedOnThisDevice<T>(
    inFlightRecordsInMemory(),
    { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
    kind
  );
export const inFlightInMemory = (): DepositsInFlight => keptOnThisDevice<DepositInFlight>('deposit');
export const paymentsInFlight = (): PaymentsInFlight => keptOnThisDevice<PaymentInFlight>('payment');

export const NET = 'undeployed';
export const ACCOUNT_ID = 'acc_paying';
export const TOKEN = 'a7'.repeat(32) as Hex;
export const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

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
export const readsUnproven = {
  readTransaction: async ({ transaction }: { transaction: string }) =>
    readTransaction(
      {
        ledger: ledgerReading(([s, , b], raw) =>
          L.Transaction.deserialize(signatureMarker(s ?? ''), 'pre-proof', bindingMarker(b ?? ''), raw)
        )
      },
      Buffer.from(transaction, 'base64')
    )
};
export const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
export const vaultLedgerOf = (state: { serialize(): Uint8Array }) => vaultModule.ledger(asRuntime(state).data);
export const accountLedgerOf = (state: { serialize(): Uint8Array }) => accountModule.ledger(asRuntime(state).data);
export const accountCircuits = accountModule.pureCircuits;

/** The label the account below carries, as its founding signer's wallet drew it. */
export const LABEL = companyLabelOf(COMPANY_LABEL);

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

/** What a builder hands back as a transaction, read as the ledger's own; anything else is refused. */
export const theTransaction = (built: unknown): AnyTransaction => {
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
export const isOutput = (c: L.EventDetails): c is OutputEvent => c.tag === 'zswapOutput';

/** A contract action as `address/entry point`; a deploy or an update, which enters at no circuit, as `address/`. */
export const calledAt = (a: L.ContractAction<L.Proofish>): string => {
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
const unprovenWhereProven = ledgerReading(([s, p, b], raw) => {
  try {
    return L.Transaction.deserialize(signatureMarker(s ?? ''), proofMarker(p ?? ''), bindingMarker(b ?? ''), raw);
  } catch {
    const read = proofMarker(p ?? '');
    return L.Transaction.deserialize(
      signatureMarker(s ?? ''),
      read === 'proof' ? 'pre-proof' : read,
      bindingMarker(b ?? ''),
      raw
    );
  }
});

/** The ledger's own state machine, one transaction per block, every block's events and deploys kept as an indexer keeps them. */
class ChainAsAnIndexerServesIt extends Chain {
  everCreated = new Map<string, Set<string>>();
  /* The state each deploy left at its address, as an indexer answers for the deploy of a contract. */
  deploys = new Map<string, L.ContractState>();
  events = new Map<string, L.Event[]>();
  applied: { name: string; ok: boolean; error: string; tx: AnyTransaction }[] = [];
  override apply(tx: AnyTransaction): { ok: boolean; error: string } {
    const { next, result, now } = this.nextBlock(tx);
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
    return this.contract(address);
  }
  /** The contract at `address`, or null where the chain holds none. */
  found(address: string): L.ContractState | null {
    try {
      return this.state.index(address) ?? null;
    } catch {
      return null; // the ledger throws only on an address that is not hex, which names no contract either
    }
  }
}

const accountKeys = accountVerifierKeysIn(fileURLToPath(new URL('../..', import.meta.url)));

/* Not NIGHT: this chain holds NIGHT's supply fixed, and a vault funded from nothing would break it. */
export const PUBLIC_TOKEN = 'a8'.repeat(32) as Hex;
/** A public payee's address. */
export const USER = 'c3'.repeat(32);

/** Registers in the caller's describe a company of one on a fresh chain, its records and the routes the page calls, and
 * hands back the page's doors and an accessor for what this test made. */
export const aVaultPayingThroughThePage = () => {
  let chain: ChainAsAnIndexerServesIt;
  let depositor: AWalletThatPaysPrivately;
  let server: ReturnType<express.Express['listen']>;
  let base: string;
  let store: PostgresStore;
  let companyAt: CompanyWritesAt;
  let companyScope: CompanyWriteScopeOf;
  let database: Awaited<ReturnType<typeof aServedDatabase>>;
  let viewingKey: Hex;
  let company: Hex;
  /* The account as its deploy left it: what the signer's wallet reads its founding seat from. */
  let deployed: L.ContractState;
  let words: string;
  let me: DeviceSigner;
  /* The founding seat as its wallet holds it, its sealing key on the account. */
  let founderSeat: ASeat;
  let founder: AccountPrivateState;
  let founderOpening: SeatOpening;
  let signing: ReturnType<typeof newSigningKeypair>;
  let wrapping: ReturnType<typeof newWrappingKeypair>;
  let sent: string[];
  let arrivals: string[];
  /* Each transaction the service's own reader read from what it was sent, in the order sent. */
  let readByTheService: SubmittedTransaction[];
  /* The company's records the service keeps, as the product's records mount keeps them: what an entry is checked against. */
  let companyRecords: PostgresCompanyRecords;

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
        contractState: async (v: string) => chain.found(v),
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
          const v = chain.found(vault);
          const a = chain.found(account);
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
        return L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
          'signature',
          'pre-proof',
          'pre-binding',
          b
        );
      }
    },
    finished: async (b: Uint8Array) =>
      L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.Binding>('signature', 'pre-proof', 'binding', b)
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
    chain = new ChainAsAnIndexerServesIt(NET);
    /* The depositor's wallet holds its own private coins before anything else is on the chain. */
    depositor = aWalletThatPaysPrivately(NET);
    chain.apply(theTransaction(depositor.seedTransaction(TOKEN, [100_000n, 100_000n, 100_000n, 100_000n])));
    chain.applied.pop();
    database = await aServedDatabase();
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
    for (const step of [made.deploy.proven, ...made.inserts.map((i) => i.proven)]) {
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
    founderSeat = theWalletsSeat(identityFromWords(words), LABEL, FOUNDING_SEAT, hex(leafOfDevice(founder)) as Hex);
    sealingKeysPublished(chain, company, [readerOf(founderSeat)]);
    me = {
      signerId: founderSeat.seat,
      wrappingSecret: wrapping.secret,
      companyKey: releasedCompanyKey(words, company),
      ownCopy: founderSeat.open
    };
    sent = [];
    arrivals = [];
    readByTheService = [];
    /* A company of one, with its roster sealed under a viewing key the page holds, as the product keeps it. */
    viewingKey = toHex(new Uint8Array(32).fill(0x5e));
    companyScope = await aCompanyMade(
      store,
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
    companyAt = store.at(companyScope);
    await companyAt.write((ops) =>
      ops.recordAccountOpening({
        accountId: ACCOUNT_ID,
        foundingKey: made.foundingKey,
        foundingLeaf: hex(leafOfDevice(founder)),
        companyLabel: LABEL,
        payKeyCommitment: toHex(FIRST_PAY_KEY_COMMITMENT)
      })
    );
    await companyAt.write((ops) =>
      ops.recordAccountDeploy({
        accountId: ACCOUNT_ID,
        address: company,
        foundingKey: made.foundingKey,
        recordedAt: new Date().toISOString(),
        deploy: base64FromBytes(made.deploy.proven),
        inserts: made.inserts.map((i) => base64FromBytes(i.proven))
      })
    );
    const app = express();
    const signedIn = signedInByTheTestHeader(() => database.sql);
    const member = companyCheck;
    const vaultChain: VaultChain = {
      contractState: async (v) => chain.found(v),
      serialize: (s) => theState(s).serialize(),
      notesOf: (s) => [...vaultLedgerOf(theState(s)).notes].map((c: Uint8Array) => hex(c) as Hex),
      startingLedgerOf: (s) => startingLedgerFrom(vaultLedgerOf(theState(s))),
      everCreated: async (v) => chain.everCreated.get(v.toLowerCase()) ?? new Set(),
      /* One moment of this chain: both contracts and the commitment tree as it stands. */
      payoutState: async (vault, account) => {
        const v = chain.found(vault);
        const a = chain.found(account);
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
        const as = chain.found(account);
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
        compiled: COMPILED,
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
        const [accountId, what, arrival, bytes, check, read, sending] = args;
        arrivals.push(arrival);
        const readHere = async (b: Uint8Array) => {
          const tx = await read(b);
          readByTheService.push(tx);
          return tx;
        };
        return ledger.sendVault(accountId, what, arrival, bytes, check, readHere, sending);
      }
    };
    app.use(seatDirectoryRoutes({ signedIn, member, store, chain: directoryChainOver(() => chain.found(company)) }));
    /* The routes a run drawn and raised on a device is filed and relayed through, over this chain. */
    const directoryNow: DirectoryOf = (scope, also) =>
      directoryOf(
        store,
        directoryChainOver(() => chain.found(company)),
        scope,
        also
      );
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
              openProposals: [...l.proposals].map(([id, record]) => ({
                id: hex(id) as Hex,
                change: hex(record.change) as Hex,
                approvals: Number(l.approvalCounts.lookup(id).read())
              })),
              movementCount: Number(l.movements.size()),
              retiredVaults: [...l.retiredAt].map(([vault]) => hex(vault) as Hex).sort((a, b) => a.localeCompare(b))
            };
          },
          submitProvenCall: async (_accountId: string, bytes: Uint8Array) => {
            const tx = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
              'signature',
              'pre-proof',
              'pre-binding',
              bytes
            );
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
      res.json(await companyAt.read((r) => r.listProposals()));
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
    mountVaultRecords(app, {
      signedIn,
      member,
      records: vaultRecords,
      accountOf: vaultAccountFromTheIndexer({
        queryContractState: async (a) => {
          const c = chain.found(a);
          return c === null ? null : servedBytes(c.serialize());
        }
      }),
      vaultOf: companyVaultAt(store),
      mayFileUnder: mayFileUnderOver(
        store,
        directoryChainOver(() => chain.found(company))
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
          vault: vaultRecords,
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
        accountState: () => chain.found(company),
        deployed: () => deployed,
        roster: async () => openAccount((await companyAt.read((r) => r.getAccount()))!, viewingKey)
      })
    );
  /* Who holds the company and which vaults it adopted, as the signer's own wallet reads them off the chain for each step. */
  const walletReads = walletReadsOver(() => chain.found(company), { state: () => deployed, label: () => LABEL });
  const signers = async () => [{ id: me.signerId, wrappingPublicKey: wrapping.publicKey }];
  const wallet = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
    const asProven = {
      Transaction: {
        deserialize: (_s: string, _p: string, b: 'pre-binding', raw: Uint8Array) =>
          L.Transaction.deserialize('signature', 'pre-proof', b, raw)
      }
    };
    const read = readWhatThePageAsks(asProven, ask.transaction, ask.vault, company);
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
      await theMembersScope(database.sql, 'ada', ACCOUNT_ID),
      viewingKey,
      LABEL,
      company,
      'ada',
      signVaultKeys(
        ACCOUNT_ID,
        'ada',
        {
          committeeKey: committeeKeyFor(identityFromWords(words), LABEL),
          recordsKey: recordsKeypairFrom(me.companyKey).publicKey,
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
      myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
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
              accountState: () => chain.found(company),
              deployed: () => deployed,
              roster: async () => openAccount((await companyAt.read((r) => r.getAccount()))!, viewingKey)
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
              ...seatsInAccountState(
                chain.held(company).serialize(),
                await accountFieldsIn(chain.held(company).serialize())
              ),
              vault: await vaultInState(vaultAddressFrom(v), chain.held(v).serialize())
            }),
            roster: async () => rosterVaultKeys(openAccount((await companyAt.read((r) => r.getAccount()))!, viewingKey))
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
    await openCompanyVaultPool(
      poolDoors,
      vault,
      async () => undefined,
      async () => [readerOf(founderSeat)]
    );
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

  /** The vault's current secret, read back from the company's records and opened by this signer's own seat, as a payment out opens it. */
  const theSecretReadBack = async (vault: Hex): Promise<Hex> => {
    const opened = openNonceSecrets((await records('nonce-secret').get(vault))!, vault, founderSeat);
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
      { accountId: ACCOUNT_ID, runId: asRun?.runId ?? 'run_1', payKeyEpoch: 0 },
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
        now + 86_400n,
        raiseHeadOf(chain.held(company))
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
  const publicBalance = (vault: Hex, token: Hex = PUBLIC_TOKEN): bigint => {
    let held = 0n;
    for (const [type, value] of chain.held(vault).balance)
      if (String('raw' in type ? type.raw : '') === token) held += value;
    return held;
  };
  const publicDoors = (run: { leaf: Hex }) => ({
    ...pacing,
    service,
    builder: builder(),
    account: readAccountAddress(company)!,
    onChain: walletReads,
    paidYet: async () =>
      accountLedgerOf(chain.held(company)).movements.member(accountCircuits.paidMovementOf(fromHex(run.leaf)))
  });
  /** What the hooks made for the test running now. */
  const thisTest = () => ({
    chain,
    companyAt,
    companyScope,
    companyRecords,
    viewingKey,
    company,
    words,
    me,
    founder,
    signing,
    wrapping,
    sent,
    arrivals,
    readByTheService
  });
  return {
    thisTest,
    builder,
    callAccount,
    accountZk,
    accountCompiled,
    vaultZk,
    vaultCompiled,
    http,
    at,
    service,
    pacing,
    api,
    enteredThrough,
    records,
    walletReads,
    signers,
    wallet,
    aFundedVault,
    theSecretReadBack,
    anApprovedRun,
    publicBalance,
    publicDoors
  };
};

/** What the hooks made for one test. */
export type ThisTest = ReturnType<ReturnType<typeof aVaultPayingThroughThePage>['thisTest']>;
