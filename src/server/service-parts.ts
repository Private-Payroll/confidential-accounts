/**
 * The parts the server's routes are built from, made from the settings once when this module loads; it refuses to
 * start, naming everything missing, when the deployment cannot be told.
 */
import postgres from 'postgres';
import { refuseSelectionOverHistory } from 'vaults-core/core/provenance.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { AccountService } from '../core/account-service.js';
import { MemoryChallengeStore } from '../core/challenges.js';
import { IdentityService } from '../core/identity.js';
import { PayrollService } from '../core/payroll.js';
import { PostgresRateLimiter } from '../core/rate-limit.js';
import { WalletIdentityService, walletSignInOrigin } from '../core/wallet-identity.js';
import { describeDb, loadEnvFile } from '../db/connect.js';
import { refuseWhileMigrationsPending } from '../db/migrate.js';
import { PostgresSessionStore } from '../db/postgres-sessions.js';
import { PostgresStore } from '../db/postgres-store.js';
import { refuseAStoreOfAnotherNetwork, stampedFor, writtenBy } from '../db/store-network.js';
import { contractOf } from '../db/system-views.js';
import { openCompanyRecords } from '../db/vault-records.js';
import { theNetwork } from '../network-setting.js';
import { requiredSettingsMissing, type Settings, settingsFrom } from '../settings.js';
import { ContractBook } from '../wiring/account-contract.js';
import { handedInWiring } from '../wiring/handed-in.js';
import { handedInFundedParties } from '../wiring/handed-in-wallets.js';
import { startProduct } from '../wiring/product.js';
import { wiring } from '../wiring/selection.js';
import type { WriteCapability } from '../wiring/write-capability.js';
import { deploymentWriteCapability } from '../wiring/write-capability-for-deployment.js';
import { cookieScopeFor } from './session-cookie.js';

/**
 * `.env` is read here and fills only names left unset, so the environment still wins. Called here, not inside an import:
 * a setting read at the top of anything imported above this line is read before the file is.
 */
function theSettings(): Settings {
  try {
    loadEnvFile();
    return settingsFrom();
  } catch (e) {
    return refuseToStart(messageOf(e));
  }
}

/** The settings every part below is made from, read once. */
export const settings = theSettings();

/**
 * The network this deployment's money is on: the wallet's, so every payee address is refused at onboarding if it is for
 * another network; a `MIDNIGHT_NETWORK_ID` naming a different one stops the server.
 */
export const NETWORK = theNetwork(settings);

/** Stops the process before anything is served, saying why. */
export function refuseToStart(why: string): never {
  console.error(`\n  ${why}\n`);
  process.exit(1);
}

const { DATABASE_URL } = settings;
const missing = requiredSettingsMissing();
/* A test builds the service without listening and without a chain, so only the database is needed then. */
if (DATABASE_URL === undefined || (settings.SERVE && missing !== '')) refuseToStart(missing);

/** The one pool every part below reads and writes through. */
export const recordsSql = postgres(DATABASE_URL, { onnotice: () => undefined });

/** Where the data is kept, without its user or password: for the start-up line. */
export const DATABASE = describeDb(DATABASE_URL);

const outOfDate = await refuseWhileMigrationsPending(recordsSql);
if (outOfDate) refuseToStart(outOfDate);
/* Opening the store checks that commits are durable, before the first write below. */
export const store = await PostgresStore.open(recordsSql);
/* The database holds one network's store: an empty one is stamped with this network on its first start; any other stamp, or records with no stamp, is refused. */
const anotherNetwork = refuseAStoreOfAnotherNetwork(await stampedFor(recordsSql, NETWORK), NETWORK);
if (anotherNetwork) refuseToStart(anotherNetwork);

/*
 * Ledger, proof system and commitment scheme come from one selection, so the leaves computed match what the contract reads.
 * A refusal does not stop this module loading: routes get a ledger that answers nothing and says why, and nothing listens.
 */
export const book = new ContractBook((company) => contractOf(recordsSql, company), wiring().name);
/*
 * What this process can write with. The fee payer and the company's funded side are handed in or absent, never acquired
 * here: a web process that brought up a funded wallet on boot could spend. Without both, every write refuses by name.
 */
export const writeCapability: WriteCapability | undefined = await deploymentWriteCapability(
  process.cwd(),
  settings,
  handedInFundedParties()
);
export const startup = startProduct(book, process.cwd(), settings, writeCapability);
/* A wiring a test handed in before importing this file; `handInWiring` is refused in every shipped file, so this is null in production. */
export const handed = handedInWiring();
export const chosen = handed ?? startup.wiring;
/* What has written this store is checked before anything is served: an unrecorded record cannot be shown beside a chain's. */
const overHistory = refuseSelectionOverHistory(chosen.name, await writtenBy(recordsSql));
if (overHistory) refuseToStart(overHistory);
export const ledger = chosen.createLedger();
export const proofs = chosen.createProofSystem();

/* Sessions and the limiter are in the database, so every instance shares them and a restart signs nobody out. */
const sessions = new PostgresSessionStore(recordsSql);
export const limiter = new PostgresRateLimiter(recordsSql);

/** A company's own sealed records, its roster and its people among them, filed by its seats. */
export const companyRecords = await openCompanyRecords(recordsSql);

export const accounts = new AccountService(store, ledger, chosen.commitments);
export const payroll = new PayrollService(store);

const challenges = new MemoryChallengeStore();
export const identity = new IdentityService(store, sessions);

/*
 * The wallet sign-in is built at start-up: `APP_ORIGIN` is the value a signature must name, so it is never read off a
 * request. Without it the server still starts, and the two wallet routes answer 503 with the reason.
 */
export let walletIdentity: WalletIdentityService | null = null;
export let walletIdentityRefusal = '';
try {
  walletIdentity = new WalletIdentityService(store, sessions, limiter, challenges, {
    origin: walletSignInOrigin(settings.APP_ORIGIN),
    network: NETWORK
  });
} catch (e) {
  walletIdentityRefusal = messageOf(e);
  console.warn(`\n  !! SIGNING IN WITH A WALLET IS OFF.\n     ${walletIdentityRefusal}\n`);
}

/* Where the sign-in cookie belongs, decided at start-up: two origins that share no site stop the server here with the reason. */
export const cookieScope = cookieScopeFor(settings.APP_ORIGIN, settings.WALLET_ORIGIN);
