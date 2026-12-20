/**
 * A company's vault created from its signer's device, held by the committee from its first transaction, its pool
 * opened and money put in, every step through the routes the page calls; no proof is made and no network is reached.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import { CompiledContract } from '@midnightntwrk/compact-js';
import * as L from '@midnightntwrk/ledger-v9';
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type CompanyLabel,
  drawCompanyLabel,
  readAccountAddress,
  readVaultAddress
} from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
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
import { believedFilerHere } from 'vaults-web-shared/round-opened-here.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import { kindAsked, listedHere } from 'vaults-web-shared/vault-page-doors.js';
import { openCompanyVaultPool } from 'vaults-web-shared/vault-pool-opened.js';
import {
  type DepositInFlight,
  depositIntoCompanyVault,
  type DepositsInFlight
} from 'vaults-web-shared/vault-private-deposit.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { base64FromBytes, bytesFromBase64, readWhatThePageAsks } from '../../apps/wallet/src/chain/balance-for-page.js';
import {
  accountFieldsIn,
  seatsInAccountState,
  vaultInState
} from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { FOUNDING_SEAT } from '../../apps/wallet/src/keyring/founding-seat.js';
import { ownCopyOpenerFor } from '../../apps/wallet/src/keyring/own-copy-opener.js';
import { manifestServiceOf, serviceSource } from '../../packages/web-shared/src/records-source.js';
import { openAccount, sealAccount } from '../../src/core/account.js';
import {
  type Hex,
  newSigningKeypair,
  newWrappingKeypair,
  parseCanonical,
  toHex,
  unseal
} from '../../src/core/crypto.js';
import { openRecord } from '../../src/core/sealed-records.js';
import type { SeatOpening } from '../../src/core/seat-opening.js';
import { approverRosterFrom, EVERY_RIGHT } from '../../src/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys } from '../../src/core/vault-keys.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from '../../src/core/wallet-unlock.js';
import type { PostgresStore } from '../../src/db/postgres-store.js';
import type { PostgresCompanyRecords } from '../../src/db/vault-records.js';
import { MidnightCommitments } from '../../src/midnight/commitments.js';
import { openNonceSecrets, recordsKeypairFrom } from '../../src/midnight/company-nonce-secret.js';
import { DEPLOYED_CIRCUITS } from '../../src/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from '../../src/midnight/note-index.js';
import type { WireRecord } from '../../src/midnight/sealed-record-wire.js';
import { copyOnTheChain } from '../../src/midnight/secret-copies-on-the-chain.js';
import { startingLedgerFrom } from '../../src/midnight/vault-circuits.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from '../../src/midnight/vault-contract.js';
import { MemorySealedPoolStore, SealedNotePool } from '../../src/midnight/vault-pool.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { companyCheck } from '../../src/server/readers-route.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { directoryOf, seatDirectoryRoutes } from '../../src/server/seat-directory-route.js';
import { accountVerifierKeysIn } from '../../src/server/vault-chain.js';
import {
  companyVaultAt,
  mountVaultRecords,
  vaultAccountFromTheIndexer
} from '../../src/server/vault-records-authority.js';
import { keptInMemory } from '../../src/server/vault-records-kept-in-memory.test-support.js';
import { aLedgerUnderneath } from '../../src/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { type ASeat, readerOf } from '../../src/testing/a-seat-that-opens-its-own-copy.js';
import { theCompiledAccount } from '../../src/testing/account-providers-a-test-hands.js';
import { accountAddressFrom } from '../../src/testing/branded-ids.js';
import { aServedDatabase } from '../../src/testing/fresh-store.js';
import { keptNowIn } from '../../src/testing/kept-now.js';
import { portOf } from '../../src/testing/port-of.js';
import { theMembersScope } from '../../src/testing/scopes-through-their-checks.js';
import { servedBytes } from '../../src/testing/served-state.js';
import { signedInByTheTestHeader } from '../../src/testing/signed-in-here.js';
import { storeReachOver, viewOver } from '../../src/testing/writes-over-a-send.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import {
  readProvenTransaction,
  refusalForProven,
  refusalUnlessOnlyACallTo
} from '../../src/wiring/proven-submission.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { readsUnproven } from './a-ledger-reading-unproven-transactions.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
import { anAccountBornHeld } from './an-account-born-held.js';
import { keysFoldedIntoTheRoster } from './keys-folded-into-the-roster.js';
import { keysOnDisk, provingKeysHere } from './keys-on-disk.js';
import { FIRST_PAY_KEY_COMMITMENT, leafOfDevice, privateStateFor } from './simulator.js';
import { callsTheProductBuilds } from './the-calls-the-product-builds.js';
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

/** Deposits or payments on their way, kept for the length of one test, sealed as the page keeps them. */
const keptOnThisDevice = <T>(kind: 'deposit' | 'payment'): KeptOnThisDevice<T> =>
  sealedOnThisDevice<T>(
    inFlightRecordsInMemory(),
    { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
    kind
  );
const inFlightInMemory = (): DepositsInFlight => keptOnThisDevice<DepositInFlight>('deposit');

const NET = 'undeployed';
const RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];
const ACCOUNT_ID = 'acc_vaulted';
const TOKEN_HEX = 'a7'.repeat(32);
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

const asRuntime = (state: { serialize(): Uint8Array }) => runtime.ContractState.deserialize(state.serialize());
const vaultLedgerOf = (state: { serialize(): Uint8Array }) => vaultModule.ledger(asRuntime(state).data);

const releasedCompanyKey = (words: string, company: CompanyLabel, account: string): Uint8Array => {
  const ask = parseAsk(
    unlockAsk({
      name: 'Confidential Accounts',
      rdns: 'social.lemonade.confidential-accounts',
      purpose: UNLOCK_PURPOSE,
      nonce: 'derivation-has-no-conversation',
      expiresAt: UNLOCK_WINDOW_MS,
      company,
      account: readAccountAddress(account)
    }),
    'https://payroll.example',
    0
  );
  if (ask.kind !== 'unlock') throw new Error('not an unlock');
  return unlockKeyFor(identityFromWords(words), ask);
};

/* ------------------------------------------------------------------ the chain */

/** Any transaction the chain takes: proven or not, bound or not. */
type ChainTransaction = L.Transaction<L.Signaturish, L.Proofish, L.Bindingish>;

/** A transaction a helper hands over untyped, read as the ledger's own. */
const aTransaction = (tx: unknown): ChainTransaction => {
  if (!(tx instanceof L.Transaction)) throw new Error('not a ledger transaction');
  return tx;
};

/** The ledger's own state machine, one transaction per block, signatures checked. */
class Chain {
  state: L.LedgerState = L.LedgerState.blank(NET);
  everCreated = new Map<string, Set<string>>();
  /* The state each deploy left at its address, as an indexer answers for the deploy of a contract. */
  deploys = new Map<string, L.ContractState>();
  /* Every applied transaction's events, under the name an indexer would give it: its hash, or for an unproven one a hash of its identifier. */
  events = new Map<string, L.Event[]>();
  applied: { hash: string; ok: boolean; error: string }[] = [];
  private strictness() {
    const s = new L.WellFormedStrictness();
    s.enforceBalancing = false;
    s.verifyNativeProofs = false;
    s.verifyContractProofs = false;
    s.enforceLimits = false;
    s.verifySignatures = true;
    return s;
  }
  apply(tx: ChainTransaction): { ok: boolean; error: string } {
    const now = new Date();
    const t = BigInt(Math.floor(now.getTime() / 1000));
    const [next, result] = this.state.apply(
      tx.wellFormed(this.state, this.strictness(), now),
      new L.TransactionContext(this.state, {
        secondsSinceEpoch: t,
        secondsSinceEpochErr: 30,
        parentBlockHash: '00'.repeat(32),
        lastBlockTime: t - 6n
      })
    );
    const ok = result.type === 'success';
    if (ok) {
      for (const intent of tx.intents?.values() ?? []) {
        for (const action of intent.actions ?? []) {
          if ('initialState' in action && action.address !== undefined)
            this.deploys.set(String(action.address).toLowerCase(), action.initialState);
        }
      }
      this.state = next;
      let named: string;
      try {
        named = String(tx.transactionHash());
      } catch {
        named = createHash('sha256').update(String(tx.identifiers()[0])).digest('hex');
      }
      this.events.set(named, [...result.events]);
      for (const out of tx.guaranteedOffer?.outputs ?? []) {
        if (out.contractAddress === undefined) continue;
        const k = String(out.contractAddress).toLowerCase();
        this.everCreated.set(k, (this.everCreated.get(k) ?? new Set()).add(String(out.commitment).toLowerCase()));
      }
    }
    const error = String(result.error ?? '');
    let hash: string;
    /* An unproven transaction has no hash, only identifiers; the one here that is unproven is a deposit. */
    try {
      hash = String(tx.transactionHash());
    } catch {
      hash = `unproven:${String(tx.identifiers()[0])}`;
    }
    this.applied.push({ hash, ok, error });
    return { ok, error };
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
  /** What was on the chain before the watch began: applied, and not counted among what the watch sent. */
  seed(tx: ChainTransaction): { ok: boolean; error: string } {
    const r = this.apply(tx);
    this.applied.pop();
    /* The block ends here, so the commitment tree's root after it is one a later spend may prove against. */
    if (r.ok) this.state = this.state.postBlockUpdate(new Date());
    return r;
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

/* The deploy, the handover and the deposit are built from the vault's verifier keys, which only a full vault compile
 * makes, so the general checks skip this file and the job that builds the keys runs it. */
/* Every circuit of the account and of the vault has its verifier key on disk, and each is the key this build compiled. */
const KEYS = keysOnDisk();
const KEYS_ON_DISK = provingKeysHere();
if (!KEYS_ON_DISK) {
  console.log(
    `  NOT CHECKED HERE: a company vault was not created, handed over, pooled and funded through the routes the page calls, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  "A COMPANY VAULT, FROM THE SIGNER'S DEVICE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    let chain: Chain;
    let depositor: AWalletThatPaysPrivately;
    let server: ReturnType<express.Express['listen']>;
    let base: string;
    let store: PostgresStore;
    let served: Awaited<ReturnType<typeof aServedDatabase>>;
    let companyRecords: PostgresCompanyRecords;
    const keptNow = keptNowIn(() => store);
    let viewingKey: Hex;
    let company: Hex;
    /* The account as its deploy left it: what the signer's wallet reads its founding seat from. */
    let deployed: { serialize(): Uint8Array };
    /* The label the company's keys are derived from, drawn once as the founding signer's wallet draws it. */
    let label: CompanyLabel;
    let words: string;
    let me: DeviceSigner;
    /* The founding seat as its wallet holds it, its sealing key on the account. */
    let founderSeat: ASeat;
    let signing: ReturnType<typeof newSigningKeypair>;
    let wrapping: ReturnType<typeof newWrappingKeypair>;
    let sent: string[];
    let serverStores: Map<WireRecord, MemorySealedPoolStore>;
    let companyThreshold: number;
    /* The founding signer's own three, as their keyring holds them: what the account's rounds are proved with. */
    let founder: AccountPrivateState;
    let founderOpening: SeatOpening;

    const zk = new NodeZkConfigProvider(new URL('../managed-vault', import.meta.url).pathname);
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
    const accountCompiled = CompiledContract.make('ConfidentialAccount', accountModule.Contract).pipe(
      CompiledContract.withWitnesses(witnesses)
    );
    const compiled = CompiledContract.make('Vault', vaultModule.Contract).pipe(
      CompiledContract.withWitnesses({
        noteToSpend: () => {
          throw new Error('nothing here spends');
        },
        nonceSecret: () => {
          throw new Error('nothing here spends');
        }
      })
    );
    /* No proof is made: a deploy and a handover are proved by a prover never asked anything; a deposit's circuits
     * cannot be proved that way, so a deposit reaches the service unproven. */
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
    /** The worker's own handler, reached through the page's own client, with no Worker. */
    const builder = (proves = true) => {
      const deps = async () => ({
        ledger: L,
        vault: vaultModule,
        runtimeState: runtime.ContractState,
        contracts: callsTheProductBuilds(),
        /* The indexer the wallet names, over this chain: the worker reads the vault, what a step is built on and what it
         * is judged by from these and nothing else. */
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
        compiled,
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
          async (c) => zk.getVerifierKey(c),
          vaultModule.expectedVk,
          (b) => new Uint8Array(createHash('sha256').update(b).digest()),
          'the vault'
        ),
        prove: async (unproven: Provable, circuit?: string) => {
          if (!proves || circuit !== undefined) return unproven;
          if (!(unproven instanceof L.Transaction)) throw new Error('only a ledger transaction is proved here');
          return unproven.prove(neverAsked, L.CostModel.initialCostModel());
        }
      });
      return aWorkerInThisProcess(deps, NET);
    };
    /* The service's own reader for a deploy and a handover; a call that arrives unproven is read as itself, and written
     * down by its entry points, so a test can say which calls arrived unproven. */
    let readAsUnproven: string[] = [];
    const entryPointsOf = (tx: ChainTransaction): string =>
      [...(tx.intents?.values() ?? [])]
        .flatMap((i) =>
          i.actions.map((a) =>
            !('entryPoint' in a)
              ? 'no call'
              : a.entryPoint instanceof Uint8Array
                ? new TextDecoder().decode(a.entryPoint)
                : String(a.entryPoint)
          )
        )
        .join('+');
    const readers = {
      proven: async (b: Uint8Array) => {
        try {
          return await readProvenTransaction(b);
        } catch (refused) {
          let unproven: L.Transaction<L.SignatureEnabled, L.PreProof, L.PreBinding>;
          try {
            unproven = L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.PreBinding>(
              'signature',
              'pre-proof',
              'pre-binding',
              b
            );
          } catch {
            throw refused;
          }
          readAsUnproven.push(entryPointsOf(unproven));
          return unproven;
        }
      },
      finished: async (b: Uint8Array) =>
        L.Transaction.deserialize<L.SignatureEnabled, L.PreProof, L.Binding>('signature', 'pre-proof', 'binding', b)
    };

    beforeEach(async () => {
      readAsUnproven = [];
      chain = new Chain();
      /* The depositor's wallet holds its own private coins before anything else is on the chain. */
      depositor = aWalletThatPaysPrivately(NET);
      chain.seed(aTransaction(depositor.seedTransaction(TOKEN_HEX, [100_000n, 100_000n, 100_000n, 100_000n])));
      served = await aServedDatabase();
      ({ store, records: companyRecords } = served);
      label = drawCompanyLabel();
      words = newWords().join(' ');
      /* The founding seat as the founding signer's device makes it: its leaf commits to their wallet's key for the company. */
      ({ device: founder, opening: founderOpening } = madeForTheWallet(
        privateStateFor(1),
        identityFromWords(words),
        label
      ));
      /* The company account, created as its founding signer's browser creates one and recorded as the account-creation
       * route records it, before the watch begins. */
      const made = await anAccountBornHeld({
        network: NET,
        founder: identityFromWords(words),
        label,
        foundingLeaf: hex(leafOfDevice(founder))
      });
      for (const step of [made.deploy.proven, ...made.inserts.map((i) => i.proven)]) {
        const seeded = chain.seed(
          L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
            'signature',
            'proof',
            'pre-binding',
            step
          ).bind()
        );
        if (!seeded.ok) throw new Error(`the company account was not created: ${seeded.error}`);
        if (step === made.deploy.proven) deployed = chain.held(made.deploy.address.toLowerCase());
      }
      company = made.deploy.address.toLowerCase() as Hex;
      companyThreshold = 1;
      signing = newSigningKeypair();
      wrapping = newWrappingKeypair();
      founderSeat = theWalletsSeat(identityFromWords(words), label, FOUNDING_SEAT, hex(leafOfDevice(founder)) as Hex);
      sealingKeysPublished(chain, company, [readerOf(founderSeat)]);
      me = {
        signerId: founderSeat.seat,
        wrappingSecret: wrapping.secret,
        companyKey: releasedCompanyKey(words, label, company),
        ownCopy: founderSeat.open
      };
      sent = [];
      /* A company of one, with its roster sealed under a viewing key the page holds, as the product keeps it. */
      viewingKey = toHex(new Uint8Array(32).fill(0x5e));
      await keptNow.account(
        sealAccount(
          {
            id: ACCOUNT_ID,
            createdAt: new Date().toISOString(),
            name: 'Northwind',
            companyLabel: label,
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
          companyLabel: label,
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
        contractState: async (v) => chain.contract(v),
        serialize: (s) => stateIn(s).serialize(),
        notesOf: (s) => [...vaultLedgerOf(stateIn(s)).notes].map((c: Uint8Array) => hex(c) as Hex),
        startingLedgerOf: (s) => startingLedgerFrom(vaultLedgerOf(stateIn(s))),
        everCreated: async (v) => chain.everCreated.get(v.toLowerCase()) ?? new Set(),
        /* One moment of this chain; a deposit reads the ledger parameters from it. */
        payoutState: async (v, account) => {
          const vs = chain.contract(v);
          const as = chain.contract(account);
          if (vs === null || as === null) return null;
          const b64 = (x: { serialize(): Uint8Array }) => base64FromBytes(x.serialize());
          return {
            blockHash: 'b1'.repeat(32),
            vaultState: b64(vs),
            zswapState: b64(chain.state.zswap),
            parameters: b64(chain.state.parameters),
            accountState: b64(as)
          };
        },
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
            const wire = events.map((e) => servedOnTheWire(name, e));
            if (
              wire.some(
                (e) =>
                  e.details.tag === 'zswapOutput' &&
                  e.details.commitment?.toLowerCase() === commitment.toLowerCase() &&
                  e.details.contract?.toLowerCase() === v.toLowerCase()
              )
            )
              return { transactionHash: name as Hex, events: wire };
          }
          return null;
        }
      };
      /* A fee payer that adds no fee, and whose submission is the chain applying the transaction. */
      const payer = {
        addFeeAndFinalise: async (tx: unknown) => tx,
        submit: async (finalised: unknown) => {
          const tx = aTransaction(finalised);
          const r = chain.apply(tx);
          if (!r.ok) throw new Error(`the chain refused it: ${r.error}`);
          return { ref: String(tx.identifiers()[0]), at: new Date().toISOString() };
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
      app.use(
        seatDirectoryRoutes({ signedIn, member, store, chain: directoryChainOver(() => chain.contract(company)) })
      );
      /*
       * The company's proposals: a vault's adoption and first secret run are written down here and their raise relayed
       * with them, through the same sending the service's ledger does for a vault's start, read by the same reader.
       */
      app.get('/api/accounts/:id/proposals', signedIn, member, async (req, res) => {
        res.json(await keptNow.at(String(req.params.id)).read((r) => r.listProposals()));
      });
      app.use(
        proposalRelayRoutes({
          signedIn,
          member,
          store,
          refuseSigningSecret: (_q, _r, next) => next(),
          directoryOf: (scope) =>
            directoryOf(
              store,
              directoryChainOver(() => chain.contract(company)),
              scope
            ),
          wiring: () => 'simulated',
          ledger: {
            wiring: 'simulated',
            status: async () => {
              throw new Error('this watch reads the chain on the device');
            },
            submitProvenCall: (accountId, bytes, circuit) =>
              ledger.sendVault(
                accountId,
                `relaying ${circuit}`,
                'proven-moving-nothing',
                bytes,
                (tx) => refusalForProven(tx, company) ?? refusalUnlessOnlyACallTo(tx, circuit),
                readers.proven
              )
          },
          recordRefusal: () => undefined,
          proposalIdOf: (h, salt, v) => MidnightCommitments.proposalId(h as Hex, salt as Hex, v as Hex | undefined)
        })
      );
      app.use(
        companyVaultRoutes({
          signedIn,
          member,
          store,
          company: async () => ({
            address: company,
            threshold: companyThreshold,
            vaultThresholds: [],
            seats: Number(accountModule.ledger(asRuntime(chain.held(company)).data).signerLeaves.size())
          }),
          ledger,
          chain: vaultChain,
          verifierKeys: async () =>
            new Map(await Promise.all([...VAULT_CIRCUITS].map(async (c) => [c, await zk.getVerifierKey(c)] as const))),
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
          directoryOf: (scope) =>
            directoryOf(
              store,
              directoryChainOver(() => chain.contract(company)),
              scope
            ),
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
    let shown: unknown[] = [];
    /* Every body the service answered with, so what it holds can be looked for in what it said. */
    const answered: string[] = [];
    const http = async (path: string, init: { method: string; body?: unknown } = { method: 'GET' }, as = 'ada') => {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      if (body !== undefined) sent.push(body);
      const r = await fetch(base + path, {
        method: init.method,
        ...(body === undefined ? {} : { body }),
        headers: { 'content-type': 'application/json', 'x-test-person': as }
      });
      const json = await r.json().catch(() => ({}));
      answered.push(JSON.stringify(json));
      if (!r.ok)
        throw Object.assign(new Error(json.error ?? `status ${r.status}`), {
          status: r.status,
          nothingWasSent: json.nothingWasSent
        });
      return json;
    };
    const service = (as = 'ada'): VaultService => ({
      deploy: (tx) => http(`/api/accounts/${ACCOUNT_ID}/vaults`, { method: 'POST', body: { tx } }, as),
      handover: (vault, tx) =>
        http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/handover`, { method: 'POST', body: { tx } }, as),
      chain: (vault) => http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/chain`, undefined, as),
      deposit: (vault, tx) =>
        http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/deposit`, { method: 'POST', body: { tx } }, as),
      /* A payment out is watched in `a-private-payment-from-the-page.test.ts`; a deposit reads the chain's parameters here. */
      payoutState: (vault) => http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/payout-state`, undefined, as),
      payout: () => {
        throw new Error('this watch makes no payment out');
      },
      merge: () => {
        throw new Error('this watch merges no notes');
      },
      payoutPublicly: () => {
        throw new Error('this watch makes no payment out');
      },
      startAccountCall: (vault, body) =>
        http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/start/account`, { method: 'POST', body }, as),
      startSecret: (vault, tx) =>
        http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/start/secret`, { method: 'POST', body: { tx } }, as),
      startCopy: (vault, tx, place) =>
        http(`/api/accounts/${ACCOUNT_ID}/vaults/${vault}/start/copy`, { method: 'POST', body: { tx, place } }, as)
    });
    /* The pacing every operation takes, and the company as a device counts it for the vault check: a stand-in of three
     * seats with every right and one approval needed, so no vault here is left short. */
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
    const wireAs =
      (person: string): WireSend =>
      async (path, init) => {
        if (init.body !== undefined) sent.push(init.body);
        const r = await fetch(base + path, {
          method: init.method,
          ...(init.body === undefined ? {} : { body: init.body }),
          headers: { 'content-type': 'application/json', 'x-test-person': person }
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      };
    /* The page's own requests, as `api` makes them. */
    const apiAs =
      (as = 'ada') =>
      async (path: string, init?: RequestInit) =>
        http(
          path,
          {
            method: String(init?.method ?? 'GET'),
            ...(init?.body === undefined ? {} : { body: JSON.parse(String(init.body)) })
          },
          as
        );
    /* Who filed each version, judged afresh for every read: the directory read again and the account read off the chain. */
    const judge = () =>
      judgeOver({
        viewingKey,
        api: apiAs(),
        accountId: ACCOUNT_ID,
        label,
        account: company,
        accountState: () => chain.contract(company),
        deployed: () => deployed,
        roster: async () => openAccount((await keptNow.at(ACCOUNT_ID).read((r) => r.getAccount()))!, viewingKey)
      });
    const records =
      (secret = signing.secret) =>
      (record: WireRecord) =>
        new HttpSealedPoolStore(record, storeReachOver(wireAs('ada'), ACCOUNT_ID), secret, judge());
    /* The founding signer's own directory entry, signed by their wallet and filed from their device once the account is the committee's. */
    const fileEntry = () =>
      fileOwnEntry({
        viewingKey,
        signingSecret: signing.secret,
        api: apiAs(),
        accountId: ACCOUNT_ID,
        person: 'ada',
        identity: identityFromWords(words),
        label,
        account: company,
        companyKey: me.companyKey,
        signingKey: signing.publicKey,
        seat: hex(leafOfDevice(founder)),
        opening: founderOpening,
        founding: hex(leafOfDevice(founder))
      });
    const signers = async () => [{ id: me.signerId, wrappingPublicKey: wrapping.publicKey }];
    /** The founding signer's three, as their keyring hands them to the page. */
    const material = () => ({
      signingSecret: hex(founder.secretKey),
      blinding: hex(founder.blinding),
      scope: hex(founder.scope)
    });
    /** The company's directory as the founding signer's device believes it, read afresh for each read. */
    const directoryHereNow = () =>
      directoryHereOver({
        viewingKey,
        api: apiAs(),
        accountId: ACCOUNT_ID,
        label,
        account: company,
        accountState: () => chain.contract(company),
        deployed: () => deployed,
        roster: async () => openAccount((await keptNow.at(ACCOUNT_ID).read((r) => r.getAccount()))!, viewingKey)
      });
    /* Who holds the company and which vaults it adopted, as the signer's own wallet reads them off the chain for each step. */
    const walletReads = walletReadsOver(() => chain.contract(company), { state: () => deployed, label: () => label });
    /** Everything the page hands the press that creates a vault. */
    const createDoors = () => ({
      ...pacing,
      account: readAccountAddress(company)!,
      service: service(),
      builder: builder(),
      me,
      myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
      signers,
      records: records(),
      material: material(),
      onChain: walletReads,
      /* Where the vault's adoption and first secret run are written down, by the founding seat under its own filing key. */
      proposals: (({ callState, send, file, sealedProposals }) => ({
        accountId: ACCOUNT_ID,
        directory: directoryHereNow(),
        companyKeys: viewingKey,
        signingSecret: signing.secret,
        entered: recordsEnteredFor(manifestServiceOf(serviceSource(apiAs(), ACCOUNT_ID)), ACCOUNT_ID, signing.secret),
        service: { callState, send, file: file!, sealedProposals: sealedProposals! }
      }))(governedCallServiceThrough(viewOver(apiAs(), ACCOUNT_ID))),
      /* What the founding signer's wallet gave, and reads off the chain afresh for each check: who holds the account and the vault. */
      secretReaders: {
        company: label,
        read: async (v: Hex) => {
          const vaultAddress = readVaultAddress(v);
          if (vaultAddress === null) throw new Error(`not a vault's address: ${v}`);
          return {
            ...seatsInAccountState(
              chain.held(company).serialize(),
              await accountFieldsIn(chain.held(company).serialize())
            ),
            vault: await vaultInState(vaultAddress, chain.held(v).serialize())
          };
        },
        roster: async () =>
          rosterVaultKeys(openAccount((await keptNow.at(ACCOUNT_ID).read((r) => r.getAccount()))!, viewingKey))
      }
    });
    const giveKeys = async () =>
      keysFoldedIntoTheRoster(
        store,
        await theMembersScope(served.sql, 'ada', ACCOUNT_ID),
        viewingKey,
        label,
        company,
        'ada',
        signVaultKeys(
          ACCOUNT_ID,
          'ada',
          {
            committeeKey: committeeKeyFor(identityFromWords(words), label),
            recordsKey: recordsKeypairFrom(me.companyKey).publicKey,
            ...((st) => ({ recordsKeyStatement: st.signature as Hex, recordsKeySeat: st.seat as Hex }))(
              signRecordsKey(
                identityFromWords(words),
                label,
                accountAddressFrom(company),
                me.companyKey,
                hex(leafOfDevice(founder))
              )
            )
          },
          signing.secret
        )
      );
    /** The person's wallet: its own reader decides what is shown, and it binds what it was given. */
    const wallet = async (ask: { company: Hex; vault: Hex; transaction: string }) => {
      const asProven = {
        Transaction: {
          deserialize: (_s: string, _p: string, b: 'pre-binding', raw: Uint8Array) =>
            L.Transaction.deserialize('signature', 'pre-proof', b, raw)
        }
      };
      const read = readWhatThePageAsks(asProven, ask.transaction, ask.vault, company);
      shown.push(read.leaves);
      /* What the wallet's coins and proofs would be is not run here: it is bound, and nothing is added. */
      /* Paid for with the stand-in wallet's own private coin, as a wallet does, then bound. */
      return {
        transaction: base64FromBytes(aTransaction(depositor.payFor(read.tx)).bind().serialize()),
        leaves: read.leaves
      };
    };

    it('A SEAT WHOSE OWN WALLET HAS NOT ATTESTED ITS RECORDS KEY BUILDS NO VAULT, SINCE NO DEVICE WOULD BELIEVE THE PROPOSALS IT RAISES', async () => {
      const doors = createDoors();
      /* The founding seat's own entry is filed; its wallet has not yet given the records key that entry names. */
      expect(await fileEntry()).toBe('filed');
      const appliedBefore = chain.applied.length;
      const unprovenBefore = readAsUnproven.length;
      const stopped = await createCompanyVault(doors).catch((e: unknown) => e);
      /* RED WHEN: a seat every device would refuse the records of deploys a vault, or raises a proposal for one. */
      expect(stopped).toBeInstanceOf(Error);
      expect(stopped instanceof Error ? stopped.message : String(stopped)).toMatch(
        /^No vault was built: your seat is not one this device believes: its own wallet has not attested the records key/
      );
      expect(chain.applied.length).toBe(appliedBefore);
      expect(readAsUnproven.length).toBe(unprovenBefore);
    });

    it('CREATED BORN HELD, STARTED, POOLED AND FUNDED - AND NOTHING IS REPORTED DONE UNTIL THE CHAIN SAYS SO', async () => {
      await giveKeys();
      const committee = committeeKeyFor(identityFromWords(words), label);
      const doors = createDoors();
      expect(await fileEntry()).toBe('filed');

      /* RED WHEN: the press ends before the chain shows the vault adopted, its secret set and every copy written. */
      const created = await createCompanyVault(doors);
      expect(created.state).toBe('started');
      const vault = created.vault;
      /* The deploy, the adoption raised and carried out, the first secret run raised, the secret set and the founding
       * signer's sealed copy written: six, every one applied, and no hand-over among them. */
      expect(chain.applied.map((a) => a.ok)).toEqual(Array(6).fill(true));
      const startedAt = chain.applied.length;
      /* RED WHEN the deploy reaches the service unproven, or a call of the start is read as something else. */
      /* RED WHEN: the founding signer approves its own raise again: the build is refused and an approve is never sent. */
      expect(readAsUnproven).toEqual([
        'propose',
        'adopt',
        'propose',
        'setNonceSecret+approveVaultChange',
        'writeSecretCopy'
      ]);
      /*
       * RED WHEN: any key but the company's committee ever holds the vault: it is held by that committee at its
       * threshold, never changed, and no key was kept on this device or sent to the service.
       */
      const held = chain.held(vault).maintenanceAuthority;
      expect(held.committee.map((k: { value: string }) => k.value)).toEqual([committee.value]);
      expect(held.threshold).toBe(1);
      expect(held.counter).toBe(0n);
      expect(await keptNow.at(ACCOUNT_ID).read((r) => r.getCompanyVault(vault))).toMatchObject({
        bornHeld: true,
        intended: { committee: [committee], threshold: 1 }
      });
      /* RED WHEN: the press ends without the company's account adopting the vault. */
      expect(accountModule.ledger(asRuntime(chain.held(company)).data).vaults.member(Buffer.from(vault, 'hex'))).toBe(
        true
      );
      const startedLedger = vaultLedgerOf(chain.held(vault));
      /* RED WHEN: the press ends with a vault that does not take money: no secret, or a sealed copy missing. */
      expect(startingLedgerFrom(startedLedger).started).toBe(true);
      /* RED WHEN: the secret set is not the one the company's records hold, or the founding signer's copy does not open from their words. */
      const filed = openNonceSecrets((await serverStores.get('nonce-secret')!.get(vault))!, vault, founderSeat);
      expect(hex(startedLedger.nonceCommitment)).toBe(
        hex(
          vaultModule.pureCircuits.secretCommitmentOf(Buffer.from(vault, 'hex'), Buffer.from(filed.secrets[0]!, 'hex'))
        )
      );
      /* The founding seat's copy, found by its leaf and opened with the key its own words derive for it. */
      const onChainCopy = copyOnTheChain(startedLedger, vaultModule.pureCircuits, {
        commitment: hex(startedLedger.nonceCommitment) as Hex,
        reader: me.signerId as Hex
      });
      const fromWords = ownCopyOpenerFor(identityFromWords(words), label, FOUNDING_SEAT, me.signerId as Hex)!;
      expect(fromWords(vault as Hex, onChainCopy!)).toBe(filed.secrets[0]);
      /* RED WHEN: either of the vault's two proposals is on the chain with no record behind it, or a record is not one
       * the proposals reader believes from the founding seat. */
      const listed = listedHere(
        await directoryHereNow()(kindAsked('proposal')),
        'proposal',
        await keptNow.at(ACCOUNT_ID).read((r) => r.listProposals()),
        'proposal'
      );
      const kinds = listed.map((p) => {
        const envelope = openRecord<{ kind: string; vault: string; sealedPayload: never }>(
          'proposals',
          ACCOUNT_ID,
          p.sealed,
          viewingKey
        );
        return {
          kind: envelope.kind,
          body: parseCanonical<Record<string, unknown>>(unseal(envelope.sealedPayload, viewingKey))
        };
      });
      expect(kinds.map((k) => k.kind)).toEqual(['adopt-vault', 'vault-secret']);
      expect(kinds.map((k) => k.body.vault)).toEqual([vault, vault]);
      /* Each record is the proposal the chain holds: its identity made again from what it carries and its salt. */
      const [adoptionRec, secretRec] = listed;
      const [adoptionBody, secretBody] = kinds.map((k) => k.body);
      /* A text the record's body carries; a record without it is refused here. */
      const textOf = (body: Record<string, unknown>, field: string): string => {
        const v = body[field];
        if (typeof v !== 'string') throw new Error(`the proposal's ${field} is not a text`);
        return v;
      };
      const saltOf = (body: Record<string, unknown>): string => {
        const c = body.__change;
        if (typeof c !== 'object' || c === null || !('salt' in c) || typeof c.salt !== 'string')
          throw new Error("the proposal's change names no salt");
        return c.salt;
      };
      expect(MidnightCommitments.proposalId(adoptionRec!.digest as Hex, saltOf(adoptionBody!))).toBe(
        adoptionRec!.chainId.toLowerCase()
      );
      const runPayload = MidnightCommitments.runPayload(
        textOf(secretBody!, 'root'),
        BigInt(textOf(secretBody!, 'payees')),
        BigInt(textOf(secretBody!, 'opensAt')),
        BigInt(textOf(secretBody!, 'closesAt'))
      );
      expect(runPayload).toBe(secretRec!.digest.toLowerCase());
      expect(MidnightCommitments.proposalId(runPayload, saltOf(secretBody!), vault as Hex)).toBe(
        secretRec!.chainId.toLowerCase()
      );
      expect(JSON.stringify(kinds, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(
        filed.secrets[0]!.slice(0, 16)
      );
      for (const p of listed)
        expect(await believedFilerHere({ directory: directoryHereNow() }, ACCOUNT_ID, p)).toBe(
          signing.publicKey.toLowerCase()
        );
      /* RED WHEN: a press for a vault already started sends anything at all. */
      await expect(createCompanyVault(doors, vault)).resolves.toEqual({ vault, state: 'started' });
      expect(chain.applied).toHaveLength(startedAt);
      /* The committee holds the vault and the account it pays out on. */
      expect((await http(`/api/accounts/${ACCOUNT_ID}/vaults`)).rows).toEqual([
        expect.objectContaining({ vault, state: 'held-by-committee', why: null })
      ]);
      const poolDoors = {
        ...pacing,
        service: service(),
        builder: builder(),
        account: readAccountAddress(company)!,
        onChain: walletReads,
        me,
        myRecordsKey: recordsKeypairFrom(me.companyKey).publicKey,
        signers,
        records: records()
      };

      /* ---- the pool and the nonce secret, filed signed through the mounted route ---- */
      await openCompanyVaultPool(
        poolDoors,
        vault,
        async () => {
          /* nothing is told the page here */
        },
        async () => [readerOf(founderSeat)]
      );
      expect(await serverStores.get('pool')!.get(vault)).not.toBeNull();
      expect(await serverStores.get('nonce-secret')!.get(vault)).not.toBeNull();
      await openCompanyVaultPool(
        poolDoors,
        vault,
        async () => {
          /* nothing is told the page here */
        },
        async () => [readerOf(founderSeat)]
      );
      expect((await serverStores.get('pool')!.versions(vault)).length).toBe(1);
      /* A filing signed with a key its filer did not give is refused, whoever sends it. */
      const stranger = newSigningKeypair();
      await expect(
        new SealedNotePool(
          records(stranger.secret)('pool'),
          { signerId: me.signerId, wrappingSecret: wrapping.secret },
          signers
        ).save(vault, { notes: [] }, { vault, version: 1 })
      ).rejects.toThrow(/403|not filed|could not be/);
      expect((await serverStores.get('pool')!.versions(vault)).length).toBe(1);

      /* ---- the deposit ---- */
      shown = [];
      const deposited = await depositIntoCompanyVault(
        {
          ...poolDoors,
          company: label,
          account: readAccountAddress(company)!,
          builder: { ...builder(), ...readsUnproven },
          pay: wallet,
          inFlight: inFlightInMemory()
        },
        vault,
        { token: TOKEN_HEX, value: 1_000n }
      );
      expect(chain.applied.map((a) => a.ok)).toEqual(Array(startedAt + 1).fill(true));
      const depositAt = startedAt;
      /* The deposit arrives finished by the wallet, through the other reader. RED WHEN anything after the start is read as unproven. */
      expect(readAsUnproven).toEqual([
        'propose',
        'adopt',
        'propose',
        'setNonceSecret+approveVaultChange',
        'writeSecretCopy'
      ]);

      expect(shown).toEqual([[{ token: TOKEN_HEX, amount: '1000', kind: 'shielded' }]]);
      const notes = [...vaultLedgerOf(chain.held(vault)).notes].map((c: Uint8Array) => hex(c));
      expect(notes).toHaveLength(1);
      /* An unproven transaction has no hash, so the service names none; the note is recorded under the transaction the
       * vault's history holds its output in, found through the service's own route by the output's commitment. */
      expect(chain.applied[depositAt]!.hash).toMatch(/^unproven:/);
      expect(deposited.transactionHash).toBeNull();
      /* RED WHEN: the page does not look the deposit up by its output - the note is then recorded without its transaction. */
      expect(deposited.note.createdIn, 'the deposit is recorded without its creating transaction').toBe(
        createHash('sha256').update(chain.applied[depositAt]!.hash.slice('unproven:'.length)).digest('hex')
      );
      expect(deposited.notYetSpendable).toBeUndefined();
      const pool = new SealedNotePool(
        records()('pool'),
        { signerId: me.signerId, wrappingSecret: wrapping.secret },
        signers
      );
      const loaded = await pool.load(vault);
      expect(loaded.notes).toEqual([deposited.note]);
      expect(notes[0]).toBe(
        (await builder().commitments({ vault, coin: { nonce: deposited.note.nonce, token: TOKEN_HEX, value: '1000' } }))
          .held
      );
      expect(loaded.notes[0]!.value).toBe(1_000n);

      /* ---- nothing the service received carried a key a wallet or this device keeps ---- */
      for (const secret of [
        hex(me.companyKey),
        wrapping.secret,
        signing.secret,
        identityFromWords(words).words.join(' ')
      ]) {
        expect(sent.some((b) => b.includes(secret))).toBe(false);
      }
    });

    it("THE LEDGER'S OWN RULE THIS RESTS ON: the vault, born held, takes no deposit until its account approves a secret", async () => {
      const committee = { committee: [committeeKeyFor(identityFromWords(words), label)], threshold: 1 };
      const built = await builder().bornHeldVault!({ account: company, holders: committee });
      expect(
        chain.apply(
          L.Transaction.deserialize<L.SignatureEnabled, L.Proof, L.PreBinding>(
            'signature',
            'proof',
            'pre-binding',
            bytesFromBase64(built.tx)
          ).bind()
        ).ok
      ).toBe(true);
      /* A vault refuses a deposit until its account has adopted it and approved its first secret.
       * RED WHEN a vault fresh from its deploy takes money. */
      await expect(
        builder().deposit({
          vault: built.vault,
          account: company,
          coin: { nonce: 'd2'.repeat(32), token: TOKEN_HEX, value: '7' },
          sender: '1',
          reference: '',
          chain: {
            blockHash: 'b1'.repeat(32),
            vaultState: base64FromBytes(chain.held(built.vault).serialize()),
            zswapState: base64FromBytes(chain.state.zswap.serialize()),
            parameters: base64FromBytes(chain.state.parameters.serialize()),
            accountState: base64FromBytes(chain.held(company).serialize())
          }
        })
      ).rejects.toThrow(/takes no money yet/);
      expect([...vaultLedgerOf(chain.held(built.vault)).notes]).toHaveLength(0);
    });
  }
);
