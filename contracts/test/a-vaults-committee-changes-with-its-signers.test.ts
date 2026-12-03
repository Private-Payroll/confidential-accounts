/**
 * A company's signers change and no contract's committee changes with them: the committee is the super admins', and a super
 * admin's device signs no change to a committee made from the signers. On the ledger's own state machine.
 */
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { CompiledContract } from '@midnight-ntwrk/compact-js';
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider';
import * as L from '@midnightntwrk/ledger-v9';
import express from 'express';
import { identityFromWords, newWords } from 'midnight-identity';
import { committeeKeyFor, committeeSigningKeyFor } from 'midnight-identity/profile/committee-key';
import {
  type ChainRead,
  committeeSignaturesFor,
  contractsToRead,
  readCommitteeSignatures
} from 'midnight-identity/profile/committee-sign';
import { companyLabelOf, readAccountAddress, readVaultAddress } from 'midnight-identity/profile/company-label';
import { signRecordsKey } from 'midnight-identity/profile/records-key';
import { parseAsk } from 'midnight-identity/profile/request';
import { unlockKeyFor } from 'midnight-identity/profile/unlock';
import { type CommitteeChangeView, signCommitteeChangeOnDevice } from 'vaults-web-shared/committee-change-on-device.js';
import { type DeviceSigner, recordsReaderOf } from 'vaults-web-shared/deposit-on-device.js';
import { governedCallServiceThrough } from 'vaults-web-shared/governed-call-through-the-view.js';
import { HttpSealedPoolStore } from 'vaults-web-shared/http-sealed-pool-store.js';
import {
  inFlightInMemory as inFlightRecordsInMemory,
  type KeptOnThisDevice,
  sealedOnThisDevice
} from 'vaults-web-shared/in-flight-on-this-device.js';
import type { InvitationSend as WireSend } from 'vaults-web-shared/invitation-on-device.js';
import { recordsEnteredFor } from 'vaults-web-shared/record-entered-here.js';
import { readTransaction } from 'vaults-web-shared/vault-builder.js';
import { createCompanyVault } from 'vaults-web-shared/vault-created-and-started.js';
import { payPrivatelyFromCompanyVault } from 'vaults-web-shared/vault-pay-privately-and-merge.js';
import { type PaymentInFlight } from 'vaults-web-shared/vault-payment-in-flight.js';
import { openCompanyVaultPool } from 'vaults-web-shared/vault-pool-opened.js';
import {
  type DepositInFlight,
  depositIntoCompanyVault,
  type DepositsInFlight
} from 'vaults-web-shared/vault-private-deposit.js';
import type { Provable } from 'vaults-web-shared/vault-proof-workers.js';
import { type VaultService } from 'vaults-web-shared/vault-service.js';
import { checkedAccountKeys } from 'vaults-web-shared/vault-worker-entry.js';
import { committeeAsk } from 'vaults-web-shared/wallet-committee.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { base64FromBytes, readWhatThePageAsks } from '../../apps/wallet/src/chain/balance-for-page.js';
import { seatsInAccountState, vaultInState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { manifestServiceOf, serviceSource } from '../../packages/web-shared/src/records-source.js';
import { sealAccount } from '../../src/core/account.js';
import { openAccount } from '../../src/core/account.js';
import { fromHex, type Hex, newSigningKeypair, newWrappingKeypair, toHex } from '../../src/core/crypto.js';
import type { SeatOpening } from '../../src/core/seat-opening.js';
import { approverRosterFrom, EVERY_RIGHT } from '../../src/core/vault-approvers.js';
import { rosterVaultKeys, signVaultKeys, vaultKeyIndexOf } from '../../src/core/vault-keys.js';
import { UNLOCK_PURPOSE, UNLOCK_WINDOW_MS, unlockAsk } from '../../src/core/wallet-unlock.js';
import type { PostgresStore } from '../../src/db/postgres-store.js';
import type { PostgresCompanyRecords } from '../../src/db/vault-records.js';
import { MidnightCommitments } from '../../src/midnight/commitments.js';
import { DEPLOYED_CIRCUITS } from '../../src/midnight/deferral.js';
import { type CreatingTransaction, NoteIndexUnreadable } from '../../src/midnight/note-index.js';
import type { Payee } from '../../src/midnight/payee-address.js';
import { buildRun } from '../../src/midnight/payout-tree.js';
import { assemblePrivatePayments } from '../../src/midnight/private-payment-wire.js';
import type { WireRecord } from '../../src/midnight/sealed-record-wire.js';
import { ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE, VAULT_CIRCUITS } from '../../src/midnight/vault-contract.js';
import { type witnessesOver } from '../../src/midnight/vault-notes.js';
import { MemorySealedPoolStore } from '../../src/midnight/vault-pool.js';
import { companyVaultRoutes, type VaultChain } from '../../src/server/company-vaults.js';
import { proposalRelayRoutes } from '../../src/server/proposal-relays.js';
import { filedAsIn, recordManifestRoutes } from '../../src/server/record-manifest-route.js';
import { directoryOf, seatDirectoryRoutes } from '../../src/server/seat-directory-route.js';
import { accountVerifierKeysIn, committeeChangeWith } from '../../src/server/vault-chain.js';
import { mountVaultRecords, vaultAccountFromTheIndexer } from '../../src/server/vault-records-authority.js';
import { readEachOf } from '../../src/server/vault-records-kept-in-memory.test-support.js';
import { aLedgerUnderneath } from '../../src/testing/a-ledger-underneath-answering-only-what-a-test-hands-it.js';
import { accountAddressFrom } from '../../src/testing/branded-ids.js';
import { aServedDatabase } from '../../src/testing/fresh-store.js';
import { keptNowIn } from '../../src/testing/kept-now.js';
import { payeeAddressFromKeys, payFor } from '../../src/testing/payees.js';
import { portOf } from '../../src/testing/port-of.js';
import { servedBytes } from '../../src/testing/served-state.js';
import { vaultDetails } from '../../src/testing/vault-details.js';
import { storeReachOver, viewOver } from '../../src/testing/writes-over-a-send.js';
import { ChainLedger } from '../../src/wiring/chain.js';
import {
  readProvenTransaction,
  refusalForProven,
  refusalUnlessOnlyACallTo
} from '../../src/wiring/proven-submission.js';
import { startingLedgerFrom } from '../../src/wiring/vault-submission.js';
import * as accountModule from '../managed/contract/index.js';
import * as vaultModule from '../managed-vault/contract/index.js';
import { type AccountPrivateState, witnesses } from '../src/witnesses.js';
import { aWorkerInThisProcess } from './a-vault-worker-in-this-process.js';
import { type AWalletThatPaysPrivately, aWalletThatPaysPrivately } from './a-wallet-that-pays-privately.js';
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
const keptOnThisDevice = <T>(kind: 'deposit' | 'payment'): KeptOnThisDevice<T> =>
  sealedOnThisDevice<T>(
    inFlightRecordsInMemory(),
    { signerId: 'ada', wrappingSecret: newWrappingKeypair().secret },
    kind
  );
const inFlightInMemory = (): DepositsInFlight => keptOnThisDevice<DepositInFlight>('deposit');

const NET = 'undeployed';
const RECORDS: readonly WireRecord[] = ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'];
const ACCOUNT_ID = 'acc_changing';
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
  /** Every state each contract was left in, oldest first, as the indexer serves a contract's actions. */
  history = new Map<string, { kind: 'deploy' | 'call' | 'update'; transaction: string; state: L.ContractState }[]>();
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
      for (const intent of tx.intents?.values?.() ?? []) {
        for (const action of intent.actions ?? []) {
          const address = String(action.address).toLowerCase();
          const kind = 'initialState' in action ? 'deploy' : 'entryPoint' in action ? 'call' : 'update';
          const left = this.state.index(address);
          if (left === undefined) throw new Error(`the chain holds no contract at ${address}`);
          const after = L.ContractState.deserialize(left.serialize());
          this.history.set(address, [...(this.history.get(address) ?? []), { kind, transaction: name, state: after }]);
        }
      }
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
    `  NOT CHECKED HERE: the vault's committee was not shown to stay the super admins' when the company's signers change, because ${KEYS.why}`
  );
}

describe.skipIf(!KEYS_ON_DISK)(
  "A VAULT'S COMMITTEE STAYS THE SUPER ADMINS' WHEN THE COMPANY'S SIGNERS CHANGE [needs contracts/managed-vault/keys and contracts/managed/keys; `npm run compact` then `npm run compact:vault -- --full` build them]",
  () => {
    let chain: Chain;
    let depositor: AWalletThatPaysPrivately;
    let server: ReturnType<express.Express['listen']>;
    let base: string;
    let store: PostgresStore;
    let companyRecords: PostgresCompanyRecords;
    const keptNow = keptNowIn(() => store);
    let viewingKey: Hex;
    let company: Hex;
    /* The account as its deploy left it: what the signer's wallet reads its founding seat from. */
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
    let companyThreshold: number;
    let people: Map<
      string,
      { words: string; signing: ReturnType<typeof newSigningKeypair>; wrapping: ReturnType<typeof newWrappingKeypair> }
    >;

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
    /** The worker's own handler, reached through the page's own client, with no Worker and no prover. */
    const builder = () => {
      const deps = async () => ({
        ledger: L,
        vault: vaultModule,
        runtimeState: runtime.ContractState,
        contracts: callsTheProductBuilds(),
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
        compiledWith: (w: ReturnType<typeof witnessesOver>) => vaultCompiled(w),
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
      const r = chain.apply(aTransaction(built.private.transaction));
      if (!r.ok) throw new Error(`the chain refused ${circuitId}: ${r.error}`);
    };

    beforeEach(async () => {
      chain = new Chain();
      /* The depositor's wallet holds its own private coins before anything else is on the chain. */
      depositor = aWalletThatPaysPrivately(NET);
      chain.apply(aTransaction(depositor.seedTransaction(TOKEN, [100_000n, 100_000n, 100_000n, 100_000n])));
      chain.applied.pop();
      ({ store, records: companyRecords } = await aServedDatabase());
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
      signing = newSigningKeypair();
      wrapping = newWrappingKeypair();
      companyThreshold = 1;
      people = new Map([['ada', { words, signing, wrapping }]]);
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
      app.use(
        seatDirectoryRoutes({ signedIn, member, store, chain: directoryChainOver(() => chain.contract(company)) })
      );
      /* The company's proposals as the service lists them, where a vault's start finds its own. */
      app.get('/api/accounts/:id/proposals', signedIn, member, async (req, res) => {
        res.json(await store.listProposals(String(req.params.id)));
      });
      /* A vault's adoption and first secret run, written down here and their raise relayed with them, as the service's ledger sends a vault's start. */
      app.use(
        proposalRelayRoutes({
          signedIn,
          member,
          store,
          refuseSigningSecret: (_q, _r, next) => next(),
          ownsProposal: async (req, res, next) =>
            (await store.getProposal(String(req.params.id))) === null
              ? res.status(404).json({ error: 'not found' })
              : next(),
          directoryOf: (id) =>
            directoryOf(
              store,
              directoryChainOver(() => chain.contract(company)),
              id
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
          readers,
          committeeChange: committeeChangeWith(NET)
        })
      );
      serverStores = new Map(RECORDS.map((r) => [r, new MemorySealedPoolStore()]));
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
          directoryOf: (id) =>
            directoryOf(
              store,
              directoryChainOver(() => chain.contract(company)),
              id
            ),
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
    const http = async (path: string, init: { method: string; body?: unknown } = { method: 'GET' }, as = 'ada') => {
      const body = init.body === undefined ? undefined : JSON.stringify(init.body);
      if (body !== undefined) sent.push(body);
      const r = await fetch(base + path, {
        method: init.method,
        ...(body === undefined ? {} : { body }),
        headers: { 'content-type': 'application/json', 'x-test-person': as }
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
      payoutState: (vault) => http(`${at}/vaults/${vault}/payout-state`),
      payout: (vault, tx) => http(`${at}/vaults/${vault}/payout`, { method: 'POST', body: { tx } }),
      merge: () => {
        throw new Error('this watch merges no notes');
      },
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
        transaction: base64FromBytes(aTransaction(depositor.payFor(read.tx)).bind().serialize()),
        leaves: read.leaves
      };
    };

    /** A vault the committee holds, its pool open, the account handed over, and 1,000 in it: the existing path, run to its end. */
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
              read: async (v: Hex) => {
                const vaultAddress = readVaultAddress(v);
                if (vaultAddress === null) throw new Error(`not a vault's address: ${v}`);
                return {
                  ...seatsInAccountState(chain.held(company).serialize()),
                  vault: vaultInState(vaultAddress, chain.held(v).serialize())
                };
              },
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
      /* Deployed born held, read as it was born, adopted and started by one press. */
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

    /** A one-person run of `amount`, raised and approved on the account by its founder, and what the service would hand the device for it. */
    const anApprovedRun = async (vault: Hex, amount: bigint, paying?: { payee: Payee; token: Hex }) => {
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
        { accountId: ACCOUNT_ID, runId: 'run_1', epoch: 0 },
        facts,
        vaultDetails,
        /* A different person on every run, so the account records each as its own payment. */
        payFor(facts, { people: [`person-${toHex(new Uint8Array(randomBytes(8)))}`] }),
        token
      );
      const now = BigInt(Math.floor(Date.now() / 1000));
      const window = { from: now - 600n, until: now + 3_600n };
      const c = change(0n, 41);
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
      /* No approvals beyond the vault's bar: `required` is nothing. The founding signer's raise is their approval. */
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

    /* ------------------------------------------------ the signers change */

    const ORIGIN = 'https://payroll.example';
    /** Every committee change a wallet was asked to sign, as its own parser read the ask. */
    let asked: unknown[] = [];

    /** Somebody seated on the company's roster, as the existing seat path leaves them, who then gives their vault keys. */
    const seat = async (id: string) => {
      const p = { words: newWords().join(' '), signing: newSigningKeypair(), wrapping: newWrappingKeypair() };
      people.set(id, p);
      const acc = openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey);
      await keptNow.account(
        sealAccount(
          {
            ...acc,
            signers: [
              ...acc.signers,
              {
                id,
                userId: id,
                name: id,
                status: 'active',
                role: 'admin',
                leafCommitment: null,
                signingPublicKey: p.signing.publicKey,
                wrappingPublicKey: p.wrapping.publicKey
              }
            ]
          },
          viewingKey,
          []
        )
      );
      await keysFoldedIntoTheRoster(
        store,
        ACCOUNT_ID,
        viewingKey,
        LABEL,
        company,
        id,
        signVaultKeys(
          ACCOUNT_ID,
          id,
          {
            committeeKey: committeeKeyFor(identityFromWords(p.words), LABEL),
            recordsKey: recordsReaderOf(releasedCompanyKey(p.words, company)).publicKey
          },
          p.signing.secret
        )
      );
    };

    /** Somebody taken off the company's roster, and the index the service keeps made again from what is left. */
    const unseat = async (id: string) => {
      const acc = openAccount((await store.getAccount(ACCOUNT_ID))!, viewingKey);
      const next = { ...acc, signers: acc.signers.filter((s) => s.id !== id) };
      await keptNow.account(sealAccount(next, viewingKey, []));
      await keptNow.vaultKeyIndex(vaultKeyIndexOf(next));
    };

    /** The threshold changed, as the service reads it for the company. */
    const thresholdBecomes = async (n: number) => {
      companyThreshold = n;
    };

    const committeeKeyOf = (id: string) => committeeKeyFor(identityFromWords(people.get(id)!.words), LABEL);
    const signingKeyOf = (id: string) => committeeSigningKeyFor(identityFromWords(people.get(id)!.words), LABEL);
    const sortedKeys = (...ids: string[]) => ids.map((i) => committeeKeyOf(i).value).sort();

    /** Who holds a contract's rules on the chain now. */
    const onChain = (address: Hex) => {
      const a = chain.held(address).maintenanceAuthority;
      return { keys: [...a.committee].map((k) => String(k.value)), threshold: a.threshold, counter: a.counter };
    };

    /** One signer's device signs the change in their own wallet: the page's flow, the wallet's parser and signer, the page's reader. */
    const signAs = async (id: string) => {
      const identity = identityFromWords(people.get(id)!.words);
      return signCommitteeChangeOnDevice({
        view: async (): Promise<CommitteeChangeView> => http(`${at}/committee-change`, undefined, id),
        walletKey: async () => committeeKeyFor(identity, LABEL),
        /* The committee holding the account on the chain is the only target; no change of the super admins is in progress. */
        target: async () => {
          const held = onChain(company);
          return {
            account: { committee: held.keys.map((value) => ({ tag: 'schnorr', value })), threshold: held.threshold },
            inProgress: null
          };
        },
        askWallet: async (ask) => {
          const nonce = toHex(new Uint8Array(randomBytes(16)));
          const onTheWire = JSON.parse(
            JSON.stringify(
              committeeAsk({
                name: 'Confidential Accounts',
                rdns: 'social.lemonade.confidential-accounts',
                purpose: 'change the committee',
                nonce,
                expiresAt: Date.now() + 600_000,
                ...ask
              })
            )
          );
          const parsed = parseAsk(onTheWire, ORIGIN, Date.now());
          if (parsed.kind !== 'committee' || parsed.press === 'request') throw new Error('not a committee change');
          asked.push(parsed);
          /* The wallet reads who holds each contract on the chain itself; every vault here is pinned to the company's account. */
          const seen: ChainRead = new Map(
            contractsToRead(parsed).map((address) => {
              const m = chain.held(address).maintenanceAuthority;
              return [
                address,
                {
                  of: 'read' as const,
                  committee: [...m.committee].map((k) => ({
                    tag: String(k.tag),
                    value: String(k.value).toLowerCase()
                  })),
                  threshold: m.threshold,
                  counter: m.counter,
                  pinnedTo: address === company ? null : company
                }
              ];
            })
          );
          const answer = JSON.parse(JSON.stringify(committeeSignaturesFor(L, identity, parsed, seen, Date.now())));
          const read = readCommitteeSignatures(answer, {
            atOrigin: ORIGIN,
            expectingNonce: nonce,
            company: ask.company,
            account: ask.account,
            to: parsed.to,
            contracts: ask.contracts
          });
          if (read.ok === false) throw new Error(read.says);
          return read;
        },
        send: async (body) => await http(`${at}/committee-change/signatures`, { method: 'POST', body }, id),
        sendNow: async (update) => await http(`${at}/committee-change/send`, { method: 'POST', body: update }, id)
      });
    };

    /* One browser's place for a payment on its way, kept across every payment the test makes from it. */
    const paying = keptOnThisDevice<PaymentInFlight>('payment');
    const payDoors = () => ({
      ...pacing,
      service,
      me,
      myRecordsKey: recordsReaderOf(me.companyKey).publicKey,
      signers,
      records,
      account: readAccountAddress(company)!,
      onChain: walletReads,
      builder: builder(),
      inFlight: paying,
      seatHere: async () => ({ role: 'admin' as const, retired: null })
    });
    /** One person paid out of the vault, by the page's own payment path. */
    const pay = async (vault: Hex, amount: bigint) => {
      const run = await anApprovedRun(vault, amount);
      const order = run.order();
      return payPrivatelyFromCompanyVault(payDoors(), { order, payment: order.payments[0]! });
    };

    it("A SIGNER JOINS: NO SUPER ADMIN'S WALLET IS ASKED TO SIGN A COMMITTEE MADE FROM THE SIGNERS, AND EVERY CONTRACT KEEPS THE SUPER ADMINS' COMMITTEE", async () => {
      asked = [];
      const { vault } = await aFundedVault();
      await pay(vault, 100n);
      /* Born held and never changed: the vault at counter 0, the account at 1 after the second step of its creation. */
      expect(onChain(vault)).toEqual({ keys: sortedKeys('ada'), threshold: 1, counter: 0n });
      expect(onChain(company)).toEqual({ keys: sortedKeys('ada'), threshold: 1, counter: 1n });

      await seat('bo');
      await thresholdBecomes(2);
      /* RED WHEN: the service makes the committee it offers from the signers again, rather than reading the account's on the chain. */
      const named: CommitteeChangeView = await http(`${at}/committee-change`);
      expect(named.to).toEqual({
        committee: sortedKeys('ada').map((value) => ({ tag: 'schnorr', value })),
        threshold: 1
      });
      expect(named.contracts).toEqual([]);
      /* RED WHEN: a signer's seating, or the signers' threshold, moves the committee a super admin's device signs. */
      const before = chain.applied.length;
      await expect(signAs('ada')).rejects.toThrow(/already held by its committee/);
      expect(asked).toEqual([]);
      expect(chain.applied.length).toBe(before);
      for (const c of [vault, company]) expect(onChain(c).keys).toEqual(sortedKeys('ada'));
    });

    it('A SIGNER WITHOUT THE ROLE WHO LEAVES HELD NO SEAT ON ANY CONTRACT, AND CAN SIGN NOTHING FOR EITHER', async () => {
      const { vault } = await aFundedVault();
      await seat('bo');
      await seat('cy');
      await unseat('cy');
      /* RED WHEN: seating or unseating a signer without the role leaves any key but the super admins' on a contract. */
      for (const c of [vault, company]) expect(onChain(c).keys).toEqual(sortedKeys('ada'));
      for (const c of [vault, company]) {
        let u = new L.MaintenanceUpdate(
          c,
          [
            new L.ReplaceAuthority(
              new L.ContractMaintenanceAuthority([committeeKeyOf('cy')], 1, onChain(c).counter + 1n)
            )
          ],
          onChain(c).counter
        );
        u = u.addSignature(0n, L.signData(signingKeyOf('cy'), u.dataToSign));
        /* RED WHEN: the chain accepts a change signed by a key that is not on the contract's committee. */
        expect(() =>
          chain.apply(
            L.Transaction.fromParts(
              NET,
              undefined,
              undefined,
              L.Intent.new(new Date(Date.now() + 600_000)).addMaintenanceUpdate(u)
            )
          )
        ).toThrow(/signature for key id \d+ invalid/);
      }
    });
  }
);
