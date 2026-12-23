/** The setup and steps of one company's run on the signers' devices, shared by the cases that drive it. */
import { createHash, randomBytes } from 'node:crypto';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { holdersInAccountState, seatsInAccountState } from 'midnight-identity/profile/account-state';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import { readAccountAddress, readVaultAddress } from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { newStateBlinding, openAccount, sealAccount, sealState } from 'vaults-core/core/account.js';
import { type Asset, StaticAssetRegistry } from 'vaults-core/core/assets.js';
import {
  fromHex,
  type Hex,
  type newSigningKeypair,
  newWrappingKeypair,
  signingPublicKeyOf,
  toHex
} from 'vaults-core/core/crypto.js';
import { signedFoundingState } from 'vaults-core/core/founding-state.js';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import type { LedgerStatus } from 'vaults-core/core/ledger.js';
import { newProposalId } from 'vaults-core/core/proposal-filing.js';
import { openSealedRun } from 'vaults-core/core/run-legs.js';
import type { SeatOpening } from 'vaults-core/core/seat-opening.js';
import type { PayrollRun, RosterEmployee, SealedProposal } from 'vaults-core/core/types.js';
import { approverRosterFrom, EVERY_RIGHT } from 'vaults-core/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys } from 'vaults-core/core/vault-keys.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';
import { recordsKeypairFrom } from 'vaults-core/midnight/company-nonce-secret.js';
import { DEPLOYED_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from 'vaults-core/midnight/note-index.js';
import { buildRetryRun, buildRun, rootOfPayments } from 'vaults-core/midnight/payout-tree.js';
import { companyRecordEntry } from 'vaults-core/midnight/record-manifest.js';
import {
  type SealedCompanyRecord,
  signCompanyFiling,
  type WireRecord
} from 'vaults-core/midnight/sealed-record-wire.js';
import { startingLedgerFrom } from 'vaults-core/midnight/vault-circuits.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { MemorySealedPoolStore } from 'vaults-core/midnight/vault-pool.js';
import { aLedgerUnderneath } from 'vaults-core/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { type ASeat, readerOf } from 'vaults-core/testing/a-seat-that-opens-its-own-copy.js';
import { accountAddressFrom } from 'vaults-core/testing/branded-ids.js';
import { payeeAddressFromKeys } from 'vaults-core/testing/payees.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { servedBytes } from 'vaults-core/testing/served-state.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { keptInMemory } from 'vaults-core/testing/vault-records-kept-in-memory.js';
import { readProvenTransaction } from 'vaults-core/wiring/proven-submission.js';
import { base64FromBytes, readWhatThePageAsks } from 'vaults-wallet/chain/balance-for-page';
import { rolesInAccountState, vaultInState } from 'vaults-wallet/chain/company-label-on-chain';
import { FOUNDING_SEAT } from 'vaults-wallet/keyring/founding-seat';
import { type DeviceSigner } from 'vaults-web-shared/deposit-on-device.js';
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
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { payAnApprovedLeg } from 'vaults-web-shared/leg-paid-here.js';
import type { LegRaiseDoors } from 'vaults-web-shared/leg-raise-doors.js';
import { raiseRunOnDevice } from 'vaults-web-shared/payroll-run-on-device.js';
import { approveOnDevice } from 'vaults-web-shared/proposal-approved-on-device.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { manifestServiceOf, serviceSource } from 'vaults-web-shared/records-source.js';
import { type ChargeInFlight } from 'vaults-web-shared/run-charged-here.js';
import { drawRunHere } from 'vaults-web-shared/run-drawn-here.js';
import type { CompanyRecordsHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { chainReadThroughTheWallet, setSpendingPolicyOnDevice } from 'vaults-web-shared/spending-policy-here.js';
import { leavesOfTheContract, noRetirementOnChain } from 'vaults-web-shared/testing/directory-seats.js';
import { noOneOffsHere } from 'vaults-web-shared/testing/no-one-offs.js';
import {
  anchoredOver,
  headsCheckedHere,
  onChainOf,
  roundsOnATestChain
} from 'vaults-web-shared/testing/record-tree-double.js';
import { storeReachOver, viewOver } from 'vaults-web-shared/testing/writes-over-a-send.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import { attestedIn, directoryHere, directoryJudge } from 'vaults-web-shared/vault-page-doors.js';
import { openCompanyVaultPool } from 'vaults-web-shared/vault-pool-opened.js';
import { depositIntoCompanyVault } from 'vaults-web-shared/vault-private-deposit.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach } from 'vitest';

import type { PostgresStore } from '../../src/db/postgres-store.js';
import type { PostgresCompanyRecords } from '../../src/db/vault-records.js';
import { companyRecordsRoutes } from '../../src/server/company-records-route.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { companyCheck } from '../../src/server/readers-route.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { runRoutes } from '../../src/server/run-routes.js';
import {
  type DirectoryChainRead,
  type DirectoryOf,
  directoryOf,
  seatDirectoryRoutes
} from '../../src/server/seat-directory-route.js';
import {
  companyVaultAt,
  mountVaultRecords,
  vaultAccountFromTheIndexer
} from '../../src/server/vault-records-authority.js';
import { aServedDatabase } from '../../src/testing/fresh-store.js';
import { keptNowIn } from '../../src/testing/kept-now.js';
import { theMembersScope } from '../../src/testing/scopes-through-their-checks.js';
import { signedInByTheTestHeader } from '../../src/testing/signed-in-here.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { readsUnproven } from './a-ledger-reading-unproven-transactions.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
import { anAccountBornHeld } from './an-account-born-held.js';
import { keysFoldedIntoTheRoster } from './keys-folded-into-the-roster.js';
import {
  FIRST_PAY_KEY_COMMITMENT,
  leafOfDevice,
  PAY_RECORD_KEY,
  privateStateFor,
  raiseHeadOf,
  ZERO_32
} from './simulator.js';
import { callsTheProductBuilds, readFrom } from './the-calls-the-product-builds.js';
import {
  directoryChainOver,
  directoryHereOver,
  fileOwnEntry,
  madeForTheWallet,
  mayFileUnderOver
} from './the-chain-as-a-wallet-reads-it.js';
import {
  ACCOUNT_ID,
  accountCircuits,
  accountKeys,
  accountLedgerOf,
  asRuntime,
  aTransaction,
  Chain,
  type ChainTransaction,
  COMPILED,
  detailsOf,
  hex,
  inFlightInMemory,
  LABEL,
  nameOf,
  NET,
  paymentsInFlight,
  paymentsReadOn,
  RECORDS,
  releasedCompanyKey,
  TOKEN,
  vaultLedgerOf
} from './the-ledger-the-signers-devices-run-on.test-support.js';
import { sealingKeysPublished, theWalletsSeat } from './the-seats-sealing-keys-on-the-chain.js';

/** Every reach for who holds the contracts, made on the signers' side while the run goes from raise to payment. */
let committeeReads: string[] = [];
/** Whether the run is under way: before it, the vault is created and handed to the committee, which is the super admins' work. */
let underWay = false;
/** Every name a read here gives who holds a contract by: the committee, its threshold and deploy committee, and the maintenance authority. */
const WHO_HOLDS = new Set(['committee', 'threshold', 'foundingCommittee', 'maintenanceAuthority']);
/** The door the service reads a contract's state through, as `committeeReads` names it. */
export const THE_SERVICES_STATE_READ = "the service's read of a contract";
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

/** One company's run on the signers' devices: call inside a describe; it registers the setup and hands back what the cases read. */
export const aRunOnTheSignersDevices = () => {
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
  /* The founding seat as its wallet holds it, its sealing key on the account. */
  let founderSeat: ASeat;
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
        companyLabel: LABEL,
        payKeyCommitment: toHex(FIRST_PAY_KEY_COMMITMENT)
      })
    );
    await keptNow.at(ACCOUNT_ID).write((ops) =>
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
      startingLedgerOf: (s) => startingLedgerFrom(vaultLedgerOf(stateIn(s))),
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
        compiled: COMPILED,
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
              openProposals: [...l.proposals].map(([id, record]) => ({
                id: hex(id) as Hex,
                change: hex(record.change) as Hex,
                approvals: Number(l.approvalCounts.lookup(id).read()) + (underWay ? 1 : 0)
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
      (state) => seatsInAccountState(state, accountLedgerOf(runtime.ContractState.deserialize(state)))
    );
  /** Who holds the company, its seats and the vaults it adopted, as the signer's own wallet reads them off the chain for each step. */
  const holdersRead = () => {
    const deploy = deployRead();
    if (deploy === null)
      throw new Error("the account's history does not open with its deploy, so its founding seat cannot be said");
    return {
      ...holdersInAccountState(
        chain.held(company).serialize(),
        accountLedgerOf(chain.held(company)),
        hex(accountCircuits.policyBarKey())
      ),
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
        leaves: leavesOfTheContract,
        retiredOnChain: noRetirementOnChain
      })
    );
  const walletReads = async () => ({ holders: withoutWhoHolds("the wallet's read of the account", holdersRead()) });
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
      me: as.me,
      myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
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
                ...seatsInAccountState(chain.held(company).serialize(), accountLedgerOf(chain.held(company))),
                vault: await vaultInState(vaultAddress, chain.held(v).serialize())
              };
            },
            roster: async () =>
              rosterVaultKeys(
                openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)
              )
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
      async () => {
        /* nothing is told the page here */
      },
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
    return [...l.proposals].map(([id]) => ({
      id: hex(id),
      approvals: Number(l.approvalCounts.lookup(id).read()),
      approvedBy: l.approvals.lookup(id).member(markerOfTheSeat(id)) ? [signing.secret] : []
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
      sealState(
        { entries: [] },
        newStateBlinding(MidnightCommitments.assetBlindingOf, toHex(PAY_RECORD_KEY)),
        viewingKey,
        0
      ),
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
              attestedIn(openAccount((await keptNow.at(ACCOUNT_ID).read((reads) => reads.getAccount()))!, viewingKey)),
            leaves: leavesOfTheContract,
            retiredOnChain: noRetirementOnChain,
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
        payKeyCircuits: accountCircuits,
        paidOnceOf: accountCircuits.paidOnceOf,
        paidMovementOf: accountCircuits.paidMovementOf,
        read: async (entries) => paymentsReadOn(chain, company)(entries)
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
          roles: rolesInAccountState(accountLedgerOf(chain.held(company)), asked)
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
              BigInt(opened.raiseBy),
              raiseHeadOf(chain.held(company))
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
    myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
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
      const approval = await approveOnDevice(approvingOn(second), { round: shown, viewingKey }).catch((e: Error) => e);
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

  return {
    PAY_ROW,
    aFundedVault,
    accountCompiled,
    accountZk,
    api,
    get base() {
      return base;
    },
    builder,
    get chain() {
      return chain;
    },
    get company() {
      return company;
    },
    get companyRecords() {
      return companyRecords;
    },
    deployRead,
    get firstStateKept() {
      return firstStateKept;
    },
    get founder() {
      return founder;
    },
    get founderSeat() {
      return founderSeat;
    },
    governingOn,
    holdersRead,
    keptNow,
    get me() {
      return me;
    },
    policyTermsAt,
    raisedApprovedChargedAndPaid,
    recordsHere,
    get sent() {
      return sent;
    },
    set sent(v: typeof sent) {
      sent = v;
    },
    get served() {
      return served;
    },
    get signing() {
      return signing;
    },
    get viewingKey() {
      return viewingKey;
    },
    wire,
    get wrapping() {
      return wrapping;
    }
  };
};
