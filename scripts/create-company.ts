/**
 * Creates a company on the chain through the product's own wiring and account service, paying one network fee
 * from this machine's funded wallet, after refusing everything knowable before it spends.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { StaticProofServerContainer } from '@midnight-ntwrk/testkit-js';
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import type { Sql } from 'postgres';

import { AccountService } from '../src/core/account.js';
import { PostgresStore } from '../src/db/postgres-store.js';
import { contractOf } from '../src/db/system-views.js';
import { feeCeilingFrom } from '../src/midnight/fee-ceiling.js';
import { ENDPOINTS, isNetworkName, theNetwork } from '../src/midnight/network.js';
import { publicDataProviderAt } from '../src/midnight/providers.js';
import { fileFeeSink } from '../src/midnight/sponsored-fees.js';
import { ContractBook } from '../src/wiring/account-contract.js';
import { localDatabaseDir, storeDir } from '../src/wiring/deployment.js';
import { startProduct } from '../src/wiring/product.js';
import { deploymentWriteCapability } from '../src/wiring/write-capability-for-deployment.js';
import {
  CREATED,
  type CreatePreconditions,
  endingAfterAFailure,
  type Reached,
  refuseIncompleteSetup,
  refuseUnprovenCompany,
  refuseUnseatableCompany
} from './create-company-rules.js';
import { standDownWhenMissing, thisRun, whatIsMissing } from './end-to-end-waits.js';
import { fundedPartiesOver, paidFeeFrom } from './funded-wallets.js';
import { withTheLocalDatabase } from './local-database.js';
import { startEnvironment, testEnvironmentFor } from './test-environment.js';
import { bringUpWallet } from './wallet-bringup.js';

/* Without the network named and the fee payer's funded seed on this machine, nothing below runs. */
standDownWhenMissing(
  'Creating a company on the chain',
  whatIsMissing(
    thisRun(),
    {
      fundedSeedFor: (n) => {
        if (!isNetworkName(n)) throw new Error(`${n} is not a network this product names, so it has no seed folder.`);
        return join(storeDir(join(import.meta.dirname, '..'), n), 'wallet.seed');
      }
    },
    join(import.meta.dirname, '..')
  )
);

const ROOT = join(import.meta.dirname, '..');
const NETWORK = theNetwork();
const STATE_DIR = storeDir(ROOT, NETWORK);
const PROVER_PORT = Number(process.env.MIDNIGHT_PROVER_PORT ?? 6301);
const SPONSOR_SEED_FILE = join(STATE_DIR, 'wallet.seed');
const COMPANY_SEED_FILE = join(STATE_DIR, `${NETWORK}-company.seed`);
const ARTIFACTS = join(ROOT, 'contracts', 'managed');
const FEE_RECORD = join(STATE_DIR, 'sponsored-fees.jsonl');
/* The store RUN-WEB serves from, so the company made here is the one the application opens. */
const DATABASE_DIR = localDatabaseDir(NETWORK);

const COMPANY_NAME = process.env.COMPANY_NAME ?? 'The First Company';

/** Who the company starts with and its bar, in one place, so the guard and the create ask about the same thing. */
/* Optional: a first seat naming no person leaves a company with no members, which nobody can open. */
const OWNER_USER_ID = process.env.COMPANY_OWNER_USER_ID?.trim() || null;
const FOUNDING_SIGNERS = [{ name: 'Founder', role: 'admin' as const, userId: OWNER_USER_ID }];
const THRESHOLD = 1;

/* Module scope, because the failure handler, outside `main`, is where the run says how far it got. */
let reached: Reached = { at: 'nothing-asked' };

const line = (s = '') => console.log(s);
const step = (n: number, of: number, what: string) => line(`\n  [${n}/${of}] ${what}`);
const good = (s: string) => line(`      ${s}`);

/** Reaches the proof server and says whether it answered. Nothing is proved. */
async function proofServerAnswers(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(4000)
    });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  line('  ------------------------------------------------------------');
  line(`  Creating a company on ${NETWORK}, through the product`);
  line('  ------------------------------------------------------------');

  const ceiling = await checkWhatThisMachineHas();
  /* Opened as RUN-WEB opens it, before any wallet: refused while another holder has the folder or its store is another network's. */
  const done = await withTheLocalDatabase(NETWORK, 'CREATE-COMPANY', good, async (sql) => {
    const store = await PostgresStore.open(sql);
    refuseAnUnseatableCompany();
    const wallets = await bringUpTheWallets();
    const { book, capability } = await assembleTheDeployment(wallets, sql, ceiling);
    const { startup, ledger } = startTheProduct(book, capability);
    const created = await createTheCompany(store, ledger, startup);
    await readItBack(store, created);
    await shutDown(wallets);
  });
  if (done.notStopped !== null) line(`  ${done.notStopped}`);
}

/** Step 1: refuses everything this machine lacks, before anything is spent; answers the fee ceiling. */
async function checkWhatThisMachineHas() {
  step(1, 6, 'Checking what this machine has, before anything is spent');

  const present: CreatePreconditions = {
    fundedSeed: existsSync(SPONSOR_SEED_FILE),
    companySeed: existsSync(COMPANY_SEED_FILE),
    maintenanceAuthority: existsSync(join(STATE_DIR, 'maintenance-authority.json')),
    compiledContract: existsSync(join(ARTIFACTS, 'keys')),
    proofServer: await proofServerAnswers(PROVER_PORT)
  };
  const incomplete = refuseIncompleteSetup(present);
  if (incomplete) throw new Error(incomplete);
  /* Read before any wallet is brought up, so a missing ceiling stops this here. */
  const ceiling = feeCeilingFrom(process.env);
  good('the authority is recorded, the contract is compiled, the prover answers,');
  good('and both wallets have a seed on this machine');
  return ceiling;
}

/** The guard reads the same two constants the create is given. */
function refuseAnUnseatableCompany(): void {
  /*
   * The guard reads the same two constants the create is given: it refuses a contract seating fewer signers than the
   * record names, which would be reported as a success.
   */
  const unseatable = refuseUnseatableCompany(FOUNDING_SIGNERS.length, THRESHOLD);
  if (unseatable) throw new Error(unseatable);
}

/** Step 2: the wallet that pays and the company's own wallet. */
async function bringUpTheWallets() {
  step(2, 6, 'Bringing up the two wallets');

  const logger = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    trace: () => undefined,
    fatal: () => undefined,
    silent: () => undefined,
    level: 'silent',
    child() {
      return this;
    }
  };
  const { env, how } = testEnvironmentFor(NETWORK, logger);
  good(how);
  const cfg = await startEnvironment(env, new StaticProofServerContainer(PROVER_PORT), (s) => good(s));

  const payerLive = await bringUpWallet(logger, cfg, readFileSync(SPONSOR_SEED_FILE, 'utf8').trim(), NETWORK, ROOT, {
    withDust: true,
    requireDust: true,
    onNote: (m) => good(m)
  });
  good(`the wallet that pays holds ${payerLive.night()} NIGHT and ${payerLive.dust()} DUST`);

  const companyLive = await bringUpWallet(logger, cfg, readFileSync(COMPANY_SEED_FILE, 'utf8').trim(), NETWORK, ROOT, {
    withDust: false,
    onNote: (m) => good(m)
  });
  good("the company's own wallet is up, and it holds nothing, which is the point");
  return { env, cfg, payerLive, companyLive };
}

/** Step 3: the fee payer, the contract book and the write capability. */
async function assembleTheDeployment(
  { payerLive, companyLive }: Awaited<ReturnType<typeof bringUpTheWallets>>,
  sql: Sql,
  ceiling: ReturnType<typeof feeCeilingFrom>
) {
  step(3, 6, 'Assembling what a deployment holds before it can write');

  const E = ENDPOINTS[NETWORK]!;
  const publicData = await publicDataProviderAt(E);

  mkdirSync(STATE_DIR, { recursive: true });
  /* The stagenet launcher's own construction: a fee payer that balances dust and nothing else, recording each fee. */
  const { sponsor, customer } = fundedPartiesOver(
    {
      provider: payerLive.wallet,
      facade: payerLive.wallet.wallet,
      dust: () => payerLive.dust(),
      night: () => payerLive.night()
    },
    {
      provider: companyLive.wallet,
      facade: companyLive.wallet.wallet,
      dust: () => companyLive.dust(),
      night: () => companyLive.night()
    },
    paidFeeFrom(publicData),
    fileFeeSink(FEE_RECORD, (p, l) => appendFileSync(p, l)),
    ({ fee, remaining }) =>
      good(
        `paid ${fee ?? 'an amount that was not read back'}; ` +
          `${remaining} DUST reported after (it lags, and is not a capacity reading)`
      ),
    ceiling
  );

  const book = new ContractBook((company) => contractOf(sql, company), 'chain');

  const capability = await deploymentWriteCapability(ROOT, process.env, { customer, sponsor });
  if (!capability) {
    throw new Error(
      'the two wallets are up and no capability came back, which cannot happen unless the ' +
        'supplier stopped assembling one from a pair it was handed. Nothing was spent.'
    );
  }
  good('all five pieces are in hand: the recorded authority, the compiled contract,');
  good("the company's wallet, the wallet that pays, and the private state key");
  return { book, capability };
}

/** Step 4: the product started with them. */
function startTheProduct(
  book: ContractBook,
  capability: NonNullable<Awaited<ReturnType<typeof deploymentWriteCapability>>>
) {
  step(4, 6, 'Starting the product with them');

  const startup = startProduct(book, ROOT, process.env, capability);
  if (startup.started !== true) throw new Error(startup.refusal);
  const ledger = startup.wiring.createLedger();
  good(ledger.describe());
  return { startup, ledger };
}

/** Step 5: the company created through the product's own service. */
async function createTheCompany(
  store: PostgresStore,
  ledger: ReturnType<typeof startTheProduct>['ledger'],
  startup: ReturnType<typeof startTheProduct>['startup']
) {
  step(5, 6, "Creating the company through the product's own service");
  line('      two transactions, each spending a fee: the deploy, then one update that');
  line('      adds the circuits that pay. The company is not finished until both land.');

  const accounts = new AccountService(store, ledger, startup.wiring.commitments);
  const began = Date.now();
  /* Drawn as the founding signer's wallet draws it: every signer's wallet derives the company's keys from this label. */
  reached = { at: 'create-asked' };
  const created = await accounts.create(COMPANY_NAME, FOUNDING_SIGNERS, THRESHOLD, undefined, drawCompanyLabel());
  reached = { at: 'created', accountId: created.account.id };
  good(`created in ${((Date.now() - began) / 1000).toFixed(1)}s`);
  return created;
}

/** Step 6: the company read back out of the product, and what to keep. */
async function readItBack(store: PostgresStore, created: Awaited<ReturnType<typeof createTheCompany>>) {
  step(6, 6, 'Reading it back out of the product');

  const record = await store.at(created.scope).read((rows) => rows.getAccount());
  const unproven = refuseUnprovenCompany({
    accountId: created.account.id,
    recordedAddress: record?.contractAddress ?? null,
    addressSource: record?.addressSource ?? null,
    wiring: record?.wiring ?? null
  });
  if (unproven) throw new Error(unproven);

  good(`company     ${created.account.id}  "${created.account.name}"`);
  good(`contract    ${record!.contractAddress}`);
  good(`recorded by ${record!.wiring}, from ${record!.addressSource}`);
  good(`signers     ${created.account.signers.length}`);
  line();
  line(`  ${CREATED}`);
  line();
  line(`  what it cost, and who it was for:  ${FEE_RECORD}`);
  line(`  the company's record:              the local database in ${DATABASE_DIR}`);
  line();
  line('  KEEP BOTH. The contract address exists nowhere else, and the founding');
  line("  signer's signing material is in the record and is not recoverable.");
}

/** The wallets shut down. */
async function shutDown({ env, payerLive, companyLive }: Awaited<ReturnType<typeof bringUpTheWallets>>) {
  /* Outside the part that reports a failure: a wallet that will not shut down cleanly does not undo a company made. */
  try {
    payerLive.stop();
    companyLive.stop();
    await env.shutdown(false);
  } catch {
    /* the company exists; how this process ends is not about that */
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    line();
    for (const said of endingAfterAFailure(reached, { feeRecord: FEE_RECORD, databaseDir: DATABASE_DIR }))
      line(`  ${said}`);
    line();
    line(`  ${e instanceof Error ? e.message : String(e)}`);
    line();
    process.exit(1);
  }
);
