/** What the company-vault tests share: wallet keys, the vault's circuits and the real fee lane over a scripted wallet. */

import { ContractDeploy, ContractMaintenanceAuthority, ContractState } from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import express from 'express';
import { companyLabelOf } from 'midnight-identity/profile/company-label';
import type { Sql } from 'postgres';
import { NothingWasSent } from 'vaults-core/core/jobs.js';
import type { SealedAccount } from 'vaults-core/core/types.js';
import type { VaultKey } from 'vaults-core/core/vault-keys.js';
import { refusedAtTheDoor, sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { type FeeSponsor, MidnightLedger } from 'vaults-core/midnight/ledger.js';
import { type SponsorWallet, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { callsIn, noIntent, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { theCompiledAccount } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { keyFileAround, operationHolding } from 'vaults-core/testing/an-operation-holding.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { ChainLedger } from '../wiring/chain.js';
import type { WriteCapability } from '../wiring/write-capability.js';
import { type CompanyVaultDeps, companyVaultRoutes } from './company-vaults.js';
import { companyCheck } from './readers-route.js';
import { servedStateBytes } from './vault-chain.js';

const COMPILED = await theCompiledAccount();

/** The wallet the fee payer drives, stood in: its balance and its hand-in are the test's, every other step is a plain answer. */
export const aWalletTheFeePayerDrives = ({
  balance: balancing,
  handIn,
  finalize,
  revert
}: {
  balance: (tx: unknown) => Promise<unknown>;
  handIn: () => Promise<unknown>;
  finalize?: () => Promise<unknown>;
  revert?: () => Promise<void>;
}): SponsorWallet => {
  const wallet = {
    handleOf: (tx: unknown) => tx,
    ledgerTransactionOf: (tx: unknown) => tx,
    balanceFinalizedTransaction: balancing,
    finalizeRecipe: finalize ?? (async () => ({ intents: new Map(), transactionHash: () => 'h1' })),
    submitTransaction: handIn,
    revert: revert ?? (async () => undefined),
    estimateFee: async () => 1n,
    paidFee: async () => null,
    balances: async () => ({ dust: 1n, night: 1n }),
    lifecycle: async () => []
  };
  return sponsorWalletStandIn(wallet);
};
const A_DEPLOYMENT = {
  network: 'stagenet',
  contractAddress: null,
  indexerUrl: 'x',
  indexerWsUrl: 'x',
  nodeUrl: 'x',
  proverUrl: 'x',
  sealedStateRoot: 'x',
  privateStateId: 'x',
  zkConfigPath: 'x',
  vaultZkConfigPath: 'x'
} as const;

const OWN_LEGS: WriteCapability['customer'] = {
  coinPublicKey: () => '',
  encryptionPublicKey: () => '',
  release: async () => undefined,
  balanceOwnLegs: async (tx) => tx
};

/** The real lane over a stand-in chain, writing through the given fee payer; with none, a deployment that cannot write. */
export const aLaneThrough = (payer: FeeSponsor | undefined, customer = OWN_LEGS): ChainLedger =>
  new ChainLedger(
    Object.create(MidnightLedger.prototype),
    A_DEPLOYMENT,
    payer === undefined
      ? undefined
      : {
          maintenanceAuthority: { kind: 'unmaintainable' },
          compiled: COMPILED,
          customer,
          sponsor: payer,
          storagePassword: async () => 'x'
        }
  );

/**
 * The real lane and fee payer over a wallet whose first hand-in the node refuses for its spend proof and whose second
 * balance cannot be made, as `sendVault` for a route; each read transaction is taken as finished.
 */
export const aRefusedSpendProofThatCannotBePaidAgain = (): CompanyVaultDeps['ledger']['sendVault'] => {
  let balanced = 0;
  const payer = new WalletFeeSponsor(
    aWalletTheFeePayerDrives({
      balance: async (tx) => {
        balanced += 1;
        if (balanced > 1) throw new Error('could not balance dust');
        return { tx };
      },
      handIn: async () => {
        throw await refusedAtTheDoor(1010, 'Custom error: 170');
      }
    }),
    { perTransaction: 1_000n }
  );
  const ledger = aLaneThrough(payer);
  return (accountId, what, _arrival, bytes, check, read) =>
    ledger.sendVault(accountId, what, 'finished-by-the-depositor', bytes, check, read);
};
/** The real lane and fee payer with its two steps counted: the route's check runs before the fee, so a refusal leaves both at nothing. */
export const aFeePayerThatCountsWhatItIsAskedFor = (): {
  sendVault: CompanyVaultDeps['ledger']['sendVault'];
  asked: string[];
} => {
  const asked: string[] = [];
  const payer = new WalletFeeSponsor(
    aWalletTheFeePayerDrives({ balance: async (tx) => ({ tx }), handIn: async () => 'h1' }),
    { perTransaction: 1_000n }
  );
  const addFee = payer.addFeeAndFinalise.bind(payer);
  const submit = payer.submit.bind(payer);
  payer.addFeeAndFinalise = async (tx, ttl) => {
    asked.push('addFeeAndFinalise');
    return addFee(tx, ttl);
  };
  payer.submit = async (tx) => {
    asked.push('submit');
    return submit(tx);
  };
  const ledger = aLaneThrough(payer);
  return {
    sendVault: (accountId, what, arrival, bytes, check, read) =>
      ledger.sendVault(accountId, what, arrival, bytes, check, read),
    asked
  };
};
/** Wallet key `n`: the x-only public key of a secret made of one repeated byte, a key the chain builds a committee with. */
export const key = (n: number) => ({
  tag: 'schnorr' as const,
  value: Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(n))).toString('hex')
});
export const hex = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
export const VAULT = hex(0xab);
export const CIRCUITS: readonly string[] = VAULT_CIRCUITS;
/* The company account: its own circuits, its own authority, and its own verifying keys, apart from the vault's. */
export const ACCOUNT_CIRCUITS = ['approve', 'propose', 'recordPaymentFromVault'];
export const ACCOUNTS = new Set([hex(0xc0), hex(0xc1)]);
export const vkOf = (c: string) => keyFileAround(`vk:${c}`);
/** A vault's deploy as a device builds it: born held by the company's committee, at its threshold, running each circuit. */
const aDeploy = (): Unproven => {
  const state = new ContractState();
  state.maintenanceAuthority = new ContractMaintenanceAuthority([key(1), key(2)], 2, 0n);
  for (const c of CIRCUITS) state.setOperation(c, operationHolding(vkOf(c)));
  return callsIn([], { deploys: [state] });
};
export const A_DEPLOY = aDeploy();
/** The vault `A_DEPLOY` makes, at the address the ledger derives from it. */
export const DEPLOYED_VAULT = ((): string => {
  const deploy = [...(A_DEPLOY.intents?.values() ?? [])][0]?.actions[0];
  if (!(deploy instanceof ContractDeploy)) throw new Error('the deploy built carries no deploy');
  return deploy.address;
})();
/** The company's label, which its signers' wallets derive their committee keys from. */
export const LABEL = companyLabelOf(new Uint8Array(32).fill(0xc1));
/** The second company's label: a label is one company's alone. */
export const OTHER_LABEL = companyLabelOf(new Uint8Array(32).fill(0xc2));
export const account = (over: Partial<SealedAccount> = {}): SealedAccount => ({
  id: 'acc_1',
  createdAt: '',
  keyEpoch: 0,
  signerCount: 2,
  memberUserIds: ['ada', 'bo'],
  companyLabel: LABEL,
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: '',
  sealedPolicy: { iv: '', tag: '', body: '' },
  ...over
});

/** Every stand-in a vault-route test sets and reads, the store the routes are mounted over, and the server: set again before each test. */
/** A request to the routes served at `base`, sent as `as`, or signed out. */
const answerAt = async (base: string, path: string, as: string | null, method: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(as === null ? {} : { 'x-test-person': as }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

export class VaultRoutes {
  #store: PostgresStore | null = null;
  #sql: Sql | null = null;
  #deps: CompanyVaultDeps | null = null;
  #server: ReturnType<express.Express['listen']> | null = null;
  /** The store's writes as a test sets a case up, over the version kept now. */
  readonly keep = keptNowIn(() => this.store);
  base!: string;
  /** Whether the first company's account was created here from its founding signer's browser, so it is born held. */
  accountBornHeld = true;
  sent!: string[];
  authority!: unknown;
  sendVault!: CompanyVaultDeps['ledger']['sendVault'];
  /* Adds only the fee and hands the call back; absent for a deployment that pays no fees. */
  feeAddedTo!: CompanyVaultDeps['ledger']['feeAddedTo'];
  /* What a call to the company's own account reads as. */
  accountCallShape!: Unproven;
  deployShape!: boolean;
  /* The verifying keys the chain shows for the vault; a test changes one to stand for a vault whose proofs were swapped. */
  circuitKeys!: (c: string) => Uint8Array;
  /* The account the vault's ledger names on the chain now. */
  pinnedNow!: string;
  /* The vaults the company's account lists on the chain now, adopted or retired. */
  listedNow!: string[];
  /* Whether the vault's state on the chain fails to read as a vault's at all. */
  startingLedgerUnreadable!: boolean;
  accountAuthority!: unknown;
  accountKeys!: (c: string) => Uint8Array;
  accountUnreachable!: boolean;
  /* How many times the vault's state has been read in this test, and which of those reads the indexer does not answer. */
  vaultReads!: number;
  vaultReadFails!: (n: number) => boolean;
  serviceKey!: { tag: string; value: string } | undefined;
  acc1Threshold!: number;
  /** How many seats the chain holds on the first company's account. */
  acc1Seats!: number | null;
  acc1VaultThresholds!: { vault: string; threshold: number }[];
  payoutShape!: Unproven;
  /* What a step of a vault's start reads as, and the vault's secret and start as its ledger shows them. */
  startShape!: Unproven;
  secretNow!: string;
  startedNow!: boolean;
  payoutState!: CompanyVaultDeps['chain']['payoutState'];
  eventsOf!: CompanyVaultDeps['chain']['eventsOf'];
  createdBy!: CompanyVaultDeps['chain']['createdBy'];
  accountCallState!: CompanyVaultDeps['chain']['accountCallState'];
  asked!: string[];
  /* Whether the vault's ledger is this build's shape, as the chain reader answers it; `undefined` for a reader with no such check. */
  ledgerIsThisBuilds!: CompanyVaultDeps['chain']['ledgerIsThisBuilds'];
  assembleDep!: CompanyVaultDeps['committeeChange'];
  /* The vault's public balance as its state carries it; absent unless a test sets it. */
  vaultBalance!: unknown;
  /* What a transaction its depositor finished reads as; one carrying no intent unless a test sets it. */
  finishedShape!: Unproven;
  /* The roster, stood in: what each member's entry carries and the sorted, nameless index a seat's device files with it. */
  roster!: Map<string, { committeeKey: VaultKey; recordsKey: string }>;

  /** The test's own store, on its own database. */
  get store(): PostgresStore {
    if (this.#store === null) throw new Error('the store is opened before each test, and read only inside one.');
    return this.#store;
  }

  /** The test's own database, which the sign-in reads its person from. */
  get sql(): Sql {
    if (this.#sql === null) throw new Error('the database is opened before each test, and read only inside one.');
    return this.#sql;
  }

  /** The routes' own dependencies, so a test can start a second process of the same service over the same store. */
  get routeDeps(): CompanyVaultDeps {
    if (this.#deps === null) throw new Error('the routes are mounted before each test, and read only inside one.');
    return this.#deps;
  }

  /** Opens the test's store on a database of its own, dropped when the test ends. */
  async open(): Promise<void> {
    const { sql } = await freshDatabase();
    this.#sql = sql;
    this.#store = await PostgresStore.open(sql);
  }

  /** Keeps the routes' dependencies as they are mounted. */
  mountedWith(deps: CompanyVaultDeps): CompanyVaultDeps {
    this.#deps = deps;
    return deps;
  }

  /** Serves `app` on a port of its own. */
  async listen(app: express.Express): Promise<void> {
    const server = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    this.#server = server;
    this.base = `http://127.0.0.1:${portOf(server)}`;
  }

  /** Closes the server the test's routes were served on. */
  close(): Promise<void> {
    const server = this.#server;
    return server === null ? Promise.resolve() : new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** A request to the routes, sent as `as`, or signed out. */
  call(path: string, as: string | null, method = 'GET', body?: unknown) {
    return answerAt(this.base, path, as, method, body);
  }

  /** One request to a second process of the same service, over the same store, closed once it has answered. */
  async callASecondProcess(path: string, as: string, method = 'GET', body?: unknown) {
    const other = express().use(companyVaultRoutes(this.routeDeps));
    const server = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
      const s = other.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      return await answerAt(`http://127.0.0.1:${portOf(server)}`, path, as, method, body);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  /** A member's vault keys, folded into the roster as a seat's device folds them, and the index filed with it: records keys only. */
  async give(as: string, n: number): Promise<void> {
    this.roster.set(`acc_1:${as}`, { committeeKey: key(n), recordsKey: hex(n + 0x10) });
    const mine = [...this.roster.values()];
    const company = await this.keep.at('acc_1').read((reads) => reads.getAccount());
    if (company === null) throw new Error('the first company is set up before each test');
    await this.keep.vaultKeyIndex({
      accountId: 'acc_1',
      signerCount: company.signerCount,
      readers: mine.map((k) => k.recordsKey).sort(),
      filers: []
    });
  }
}

const mounted = async (w: VaultRoutes): Promise<void> => {
  await w.open();
  w.roster = new Map();
  await w.keep.account(account());
  await w.keep.account(account({ id: 'acc_2', memberUserIds: ['carol'], companyLabel: OTHER_LABEL }));
  if (w.accountBornHeld) {
    await w.keep.at('acc_1').write((ops) =>
      ops.recordAccountDeploy({
        accountId: 'acc_1',
        address: hex(0xc0),
        foundingKey: key(1),
        deploy: 'ZA==',
        inserts: ['aQ=='],
        recordedAt: 'then'
      })
    );
  }
  w.sent = [];
  w.authority = { committee: [key(9)], threshold: 1, counter: 0n };
  w.circuitKeys = w.accountKeys = vkOf;
  /* By default the account is already the committee's, so a test about a vault is about the vault. */
  w.accountAuthority = { committee: [key(1), key(2)], threshold: 2, counter: 1n };
  w.accountUnreachable = false;
  w.vaultReads = 0;
  w.vaultReadFails = () => false;
  w.serviceKey = undefined;
  w.acc1Threshold = 2;
  w.acc1Seats = 2;
  w.acc1VaultThresholds = [];
  w.payoutShape = noIntent();
  w.startShape = noIntent();
  w.secretNow = '00'.repeat(32);
  w.startedNow = true;
  w.asked = [];
  w.payoutState = async (vault, address) => {
    w.asked.push(`state of ${vault.slice(0, 2)} and ${address.slice(0, 2)}`);
    return { blockHash: 'B', vaultState: 'dg==', zswapState: 'eg==', parameters: 'cA==', accountState: 'YQ==' };
  };
  w.eventsOf = async (tx) => {
    w.asked.push(`events of ${tx.slice(0, 2)}`);
    return [{ transactionHash: tx, details: { tag: 'zswapOutput', mtIndex: '7' } }];
  };
  w.createdBy = async (vault, commitment) => {
    w.asked.push(`created ${commitment.slice(0, 2)} in ${vault.slice(0, 2)}`);
    return commitment === hex(0x0c)
      ? {
          transactionHash: hex(0x0e),
          events: [
            { transactionHash: hex(0x0e), details: { tag: 'zswapOutput', commitment, contract: vault, mtIndex: '7' } }
          ]
        }
      : null;
  };
  w.accountCallState = async (address) => {
    w.asked.push(`call state of ${address.slice(0, 2)}`);
    return { blockHash: 'B', accountState: 'YQ==', parameters: 'cA==' };
  };
  w.pinnedNow = hex(0xc0);
  w.listedNow = [VAULT];
  w.startingLedgerUnreadable = false;
  w.ledgerIsThisBuilds = async () => undefined;
  w.assembleDep = undefined;
  w.vaultBalance = undefined;
  w.finishedShape = noIntent();
  w.sendVault = async (_a, what) => {
    w.sent.push(what);
    return { ref: 'r', at: 'now', transactionHash: 'h' };
  };
  w.accountCallShape = noIntent();
  w.deployShape = false;
  w.feeAddedTo = async (_a, what, _arrival, bytes, check, read) => {
    const refused = await check(await read(bytes));
    if (refused !== null) throw new NothingWasSent(refused);
    w.sent.push(`fee for ${what}`);
    return { tx: new Uint8Array([7, 7]), transactionHash: 'h7' };
  };
  const app = express();
  app.use(
    companyVaultRoutes(
      w.mountedWith({
        signedIn: signedInByTheTestHeader(() => w.sql),
        member: companyCheck,
        store: w.store,
        company: async (id) =>
          id === 'acc_1' && w.acc1Seats === null
            ? null
            : id === 'acc_1'
              ? {
                  address: hex(0xc0),
                  threshold: w.acc1Threshold,
                  seats: w.acc1Seats!,
                  vaultThresholds: w.acc1VaultThresholds
                }
              : { address: hex(0xc1), threshold: 1, seats: 1, vaultThresholds: [] },
        ledger: {
          get sendVault() {
            return w.sendVault;
          },
          get feeAddedTo() {
            return w.feeAddedTo;
          }
        },
        chain: {
          contractState: async (address) => {
            if (ACCOUNTS.has(address)) {
              if (w.accountUnreachable) throw new Error('the indexer did not answer');
              return {
                maintenanceAuthority: w.accountAuthority,
                serialize: () => new Uint8Array([8]),
                operations: () => ACCOUNT_CIRCUITS,
                operation: (c: string) => operationHolding(w.accountKeys(c))
              };
            }
            w.vaultReads += 1;
            if (w.vaultReadFails(w.vaultReads)) throw new Error('the indexer did not answer');
            return {
              maintenanceAuthority: w.authority,
              serialize: () => new Uint8Array([7]),
              operations: () => CIRCUITS,
              operation: (c: string) => operationHolding(w.circuitKeys(c)),
              ...(w.vaultBalance === undefined ? {} : { balance: w.vaultBalance })
            };
          },
          serialize: (s) => servedStateBytes(s),
          accountVaults: async (address) => {
            if (w.accountUnreachable) throw new Error('the indexer did not answer');
            return address === hex(0xc0) ? w.listedNow : [];
          },
          notesOf: () => [hex(0x5a)],
          get ledgerIsThisBuilds() {
            return w.ledgerIsThisBuilds;
          },
          startingLedgerOf: () => {
            if (w.startingLedgerUnreadable) throw new Error('this state has no vault ledger in it');
            return {
              account: w.pinnedNow,
              notes: 0n,
              payments: 0n,
              nonceCommitment: w.secretNow,
              copiesWritten: w.startedNow ? w.secretNow : '00'.repeat(32),
              splitJournal: 0n,
              secretCopies: 0n,
              deposits: 0n,
              reserved: 0n,
              retired: false,
              converterSet: false,
              started: w.startedNow
            };
          },
          everCreated: async () => new Set(),
          get payoutState() {
            return w.payoutState;
          },
          get eventsOf() {
            return w.eventsOf;
          },
          get createdBy() {
            return w.createdBy;
          },
          get accountCallState() {
            return w.accountCallState;
          }
        },
        verifierKeys: async () => new Map(CIRCUITS.map((c) => [c, vkOf(c)])),
        account: {
          circuits: ACCOUNT_CIRCUITS,
          verifierKeys: async () => new Map(ACCOUNT_CIRCUITS.map((c) => [c, vkOf(c)])),
          get temporaryKey() {
            return w.serviceKey;
          }
        },
        readers: {
          proven: async (b) =>
            b[0] === 0xdd
              ? w.payoutShape
              : b[0] === 0xcc
                ? w.startShape
                : b[0] === 0xee
                  ? w.accountCallShape
                  : w.deployShape
                    ? A_DEPLOY
                    : noIntent(),
          finished: async () => w.finishedShape
        },
        get committeeChange() {
          return w.assembleDep;
        }
      })
    )
  );
  await w.listen(app);
};

/** The vault routes mounted over a store of each test's own, with every stand-in set back before each test. */
export const theVaultRoutes = (): VaultRoutes => {
  const w = new VaultRoutes();
  beforeEach(() => mounted(w));
  afterEach(() => w.close());
  return w;
};

/** For each test of the describe it is called in: the first company's account was created under this service's temporary key, so it is not born held. */
export const anAccountNotBornHeld = (w: VaultRoutes): void => {
  beforeAll(() => {
    w.accountBornHeld = false;
  });
  afterAll(() => {
    w.accountBornHeld = true;
  });
};
