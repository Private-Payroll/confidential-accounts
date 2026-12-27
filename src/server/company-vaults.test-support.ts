/** What the company-vault tests share: wallet keys, the vault's circuits and the real fee lane over a scripted wallet. */

import { ContractMaintenanceAuthority, ContractState } from '@midnightntwrk/ledger-v9';
import { schnorr } from '@noble/curves/secp256k1.js';
import express from 'express';
import { companyLabelOf } from 'midnight-identity/profile/company-label';
import type { Sql } from 'postgres';
import type { SealedAccount } from 'vaults-core/core/types.js';
import type { VaultKey } from 'vaults-core/core/vault-keys.js';
import type { SubmittedTransaction } from 'vaults-core/midnight/account-deploy.js';
import { sponsorWalletStandIn } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { type FeePayer, MidnightLedger } from 'vaults-core/midnight/ledger.js';
import { type SponsorWallet } from 'vaults-core/midnight/sponsor.js';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import { callsIn, noIntent, type Unproven } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { keyFileAround, operationHolding } from 'vaults-core/testing/an-operation-holding.js';
import { portOf } from 'vaults-core/testing/port-of.js';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';

import { PostgresStore } from '../db/postgres-store.js';
import { freshDatabase } from '../testing/fresh-store.js';
import { keptNowIn } from '../testing/kept-now.js';
import { signedInByTheTestHeader } from '../testing/signed-in-here.js';
import { ChainLedger } from '../wiring/chain.js';
import { type CompanyVaultDeps, companyVaultRoutes } from './company-vaults.js';
import { companyCheck } from './readers-route.js';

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
export const A_DEPLOYMENT = {
  network: 'stagenet',
  contractAddress: null,
  indexerUrl: 'x',
  indexerWsUrl: 'x',
  sealedStateRoot: 'x'
} as const;

/** The real lane over a stand-in chain, writing through the given fee payer; with none, a deployment that cannot write. */
export const aLaneThrough = (payer: FeePayer | undefined): ChainLedger =>
  new ChainLedger(
    Object.create(MidnightLedger.prototype),
    A_DEPLOYMENT,
    payer === undefined
      ? undefined
      : {
          sponsor: payer
        }
  );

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
  /* Adds only the fee and hands the call back; absent for a deployment that pays no fees. */
  feeAddedTo!: CompanyVaultDeps['ledger']['feeAddedTo'];
  /* The verifying keys the chain shows for the vault; a test changes one to stand for a vault whose proofs were swapped. */
  circuitKeys!: (c: string) => Uint8Array;
  /* The account the vault's ledger names on the chain now. */
  pinnedNow!: string;
  /* The vaults the company's account lists on the chain now, adopted or retired. */
  listedNow!: string[];
  /* The transactions the chain holds, by identifier; null when it cannot be asked. */
  landedNow!: Set<string> | null;
  /* Whether each contract runs circuits this product has published. */
  published!: (contract: 'account' | 'vault') => boolean;
  /* The time the routes go by, moved by a wait between two looks at the chain. */
  at!: number;
  creation!: CompanyVaultDeps['creation'];
  /* What the chain holds at an address no other stand-in answers for. */
  otherStates!: Map<string, unknown>;
  /* The vaults the account has retired and the proposals open on it. */
  retiredNow!: string[];
  openNow!: string[];
  accountAuthority!: unknown;
  accountKeys!: (c: string) => Uint8Array;
  accountUnreachable!: boolean;
  /** The account is read, and which vaults it lists is not. */
  listUnread!: boolean;
  /* How many times the vault's state has been read in this test, and which of those reads the indexer does not answer. */
  vaultReads!: number;
  vaultReadFails!: (n: number) => boolean;
  acc1Threshold!: number;
  /** How many seats the chain holds on the first company's account. */
  acc1Seats!: number | null;
  acc1VaultThresholds!: { vault: string; threshold: number }[];
  /* What a step of a vault's start reads as, and the vault's secret and start as its ledger shows them. */
  startShape!: Unproven;
  secretNow!: string;
  startedNow!: boolean;
  accountCallState!: CompanyVaultDeps['chain']['accountCallState'];
  asked!: string[];
  assembleDep!: CompanyVaultDeps['committeeChange'];
  /* What a transaction its depositor finished reads as; one carrying no intent unless a test sets it. */
  finishedShape!: SubmittedTransaction;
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
  w.listUnread = false;
  w.vaultReads = 0;
  w.vaultReadFails = () => false;
  w.acc1Threshold = 2;
  w.acc1Seats = 2;
  w.acc1VaultThresholds = [];
  w.startShape = noIntent();
  w.secretNow = '00'.repeat(32);
  w.startedNow = true;
  w.asked = [];
  w.accountCallState = async (address) => {
    w.asked.push(`call state of ${address.slice(0, 2)}`);
    return { blockHash: 'B', accountState: 'YQ==', parameters: 'cA==' };
  };
  w.pinnedNow = hex(0xc0);
  w.listedNow = [VAULT];
  w.retiredNow = [];
  w.landedNow = new Set();
  w.published = () => true;
  w.at = Date.now();
  w.creation = undefined;
  w.otherStates = new Map();
  w.openNow = [];
  w.assembleDep = undefined;
  w.finishedShape = noIntent();
  w.feeAddedTo = async (_a, what) => {
    w.sent.push(`fee for ${what}`);
    return { tx: new Uint8Array([7, 7]), submitBy: w.at + 4 * 60_000 };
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
                  vaultThresholds: w.acc1VaultThresholds,
                  retiredVaults: w.retiredNow,
                  openProposals: w.openNow
                }
              : {
                  address: hex(0xc1),
                  threshold: 1,
                  seats: 1,
                  vaultThresholds: [],
                  retiredVaults: [],
                  openProposals: []
                },
        ledger: {
          get feeAddedTo() {
            return w.feeAddedTo;
          }
        },
        chain: {
          contractState: async (address) => {
            if (w.otherStates.has(address)) return w.otherStates.get(address);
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
              operation: (c: string) => operationHolding(w.circuitKeys(c))
            };
          },
          accountVaults: async (address) => {
            if (w.accountUnreachable || w.listUnread) throw new Error('the indexer did not answer');
            return address === hex(0xc0) ? w.listedNow : [];
          },
          startingLedgerOf: () => {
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
          landed: async (identifiers) => {
            if (w.landedNow === null) throw new Error('the indexer did not answer');
            return identifiers.some((id) => w.landedNow?.has(id));
          },
          get accountCallState() {
            return w.accountCallState;
          }
        },
        now: () => new Date(w.at),
        pause: async (ms) => {
          w.at += ms;
        },
        releasedKeys: (_state, contract) =>
          w.published(contract)
            ? { released: true, version: 0, why: '' }
            : { released: false, why: 'its keys are its own' },
        get creation() {
          return w.creation;
        },
        verifierKeys: async () => new Map(CIRCUITS.map((c) => [c, vkOf(c)])),
        account: {
          circuits: ACCOUNT_CIRCUITS,
          verifierKeys: async () => new Map(ACCOUNT_CIRCUITS.map((c) => [c, vkOf(c)]))
        },
        readers: {
          proven: async (b) => (b[0] === 0xcc ? w.startShape : noIntent()),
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
