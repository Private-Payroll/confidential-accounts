/**
 * Serves the product able to write, so a company can be created from the screen: it brings up the wallet that pays and
 * hands it over as the fee payer before the server exists; there is no company wallet, and every fee is capped and recorded.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { StaticProofServerContainer } from '@midnight-ntwrk/testkit-js';

import { messageOf } from '../src/core/what-was-thrown.js';
import { loadEnvFile } from '../src/db/connect.js';
import { coinlessCustomer } from '../src/midnight/coinless-customer.js';
import { feeCeilingFrom } from '../src/midnight/fee-ceiling.js';
import { ENDPOINTS, type NetworkName, theNetwork } from '../src/midnight/network.js';
import { publicDataProviderAt } from '../src/midnight/providers.js';
import { fileFeeSink } from '../src/midnight/sponsored-fees.js';
import { ensureProvingParameters, parameterSources } from '../src/server/proving-parameters.js';
import { vaultArtefactPlaces } from '../src/server/vault-artefacts.js';
import { localDatabaseDir, storeDir } from '../src/wiring/deployment.js';
import { handInFundedParties } from '../src/wiring/handed-in-wallets.js';
import { describeDustView } from './dust-wallet.js';
import { feePayerHeldFrom } from './fee-payer-held.js';
import { feePayerHeldOver, paidFeeFrom } from './funded-wallets.js';
import { type LocalDatabase, startTheLocalDatabase } from './local-database.js';
import { startThePages, startTheServer, stopChildren, stopEverythingOnExit, stopOnExit } from './serve-product.js';
import { applicationPageFrom, pageStartsFor, refuseWhatTheServerSaid } from './serve-rules.js';
import {
  parametersBeforeServing,
  POSTURE_NOT_CARRIED,
  postureFrom,
  refuseToServe,
  showNoTokenInTheConsole,
  somethingAlreadyServes,
  waitForThePages
} from './serve-with-wallets-rules.js';
import { startEnvironment, testEnvironmentFor } from './test-environment.js';
import type { LiveWallet } from './wallet-bringup.js';
import { bringUpWallet, dustViewAtTip } from './wallet-bringup.js';

const ROOT = join(import.meta.dirname, '..');
/* Resolved once, here: an unusable network name must be refused before it names a seed file or reaches the screen. */
const NETWORK: NetworkName = theNetwork();
const STATE_DIR = storeDir(ROOT, NETWORK);
const PROVER_PORT = Number(process.env.MIDNIGHT_PROVER_PORT ?? 6301);
const SPONSOR_SEED_FILE = join(STATE_DIR, 'wallet.seed');
const ARTIFACTS = join(ROOT, 'contracts', 'managed');
const FEE_RECORD = join(STATE_DIR, 'sponsored-fees.jsonl');

const line = (s = '') => console.log(s);
const step = (n: number, of: number, what: string) => line(`\n  [${n}/${of}] ${what}`);
const good = (s: string) => line(`      ${s}`);

showNoTokenInTheConsole(console);
stopEverythingOnExit();

/* The database this launcher started, once it has: a refusal waits for it to stop before exiting. */
let database: LocalDatabase | null = null;

/** Whether a page answers at an origin with a success status. No answer, or any other status, is no. */
async function answersAt(origin: string): Promise<boolean> {
  try {
    const r = await fetch(`${origin}/`, { signal: AbortSignal.timeout(2000) });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}

async function proofServerAnswers(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  line('  ------------------------------------------------------------');
  line(`  Serving the product on ${NETWORK}, able to create a company`);
  line('  ------------------------------------------------------------');

  const { posture, ceiling, plan, parametersInPlace } = await checkWhatThisMachineHas();
  const { payerLive, payer } = await bringUpThePayer();
  await handInTheFeePayer(payer, ceiling);
  await startTheServerWith(posture);
  await startThePagesAndTheWallet(plan, posture, payerLive, parametersInPlace);
}

/** Step 1: refuses everything this machine lacks before any wallet comes up, and starts the local database. */
async function checkWhatThisMachineHas() {
  step(1, 5, 'Checking what this machine has, before any wallet is brought up');

  const devScript = String((JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts ?? {}).dev ?? '');
  const posture = postureFrom(devScript);
  const refusal = refuseToServe({
    network: NETWORK,
    posture,
    present: {
      fundedSeed: existsSync(SPONSOR_SEED_FILE),
      maintenanceAuthority: existsSync(join(STATE_DIR, 'maintenance-authority.json')),
      compiledContract: existsSync(join(ARTIFACTS, 'keys')),
      proofServer: await proofServerAnswers(PROVER_PORT)
    }
  });
  if (refusal) throw new Error(refusal);
  loadEnvFile();
  /* Started here, before the wallet sync that takes minutes; set after `.env` is read, so a database named there is not used. */
  const local = await startTheLocalDatabase(localDatabaseDir(NETWORK), 'RUN-WEB', process.env, good);
  database = local;
  /* The library's own exit hook takes SIGINT and SIGTERM only; this one also stops it on SIGHUP and on process.exit. */
  stopOnExit(() => void local.stop());
  process.env.DATABASE_URL = local.url;
  /* Read before any wallet is brought up, so a missing ceiling stops this before the slow part. */
  const ceiling = feeCeilingFrom(process.env);
  const chosen = applicationPageFrom(process.env);
  if ('refusal' in chosen) throw new Error(chosen.refusal);
  const plan = pageStartsFor(posture, chosen.page);
  /* Already refused above when it cannot be started; this narrows the type. */
  if ('refusals' in plan) throw new Error(plan.refusals.join('; '));
  good('the authority is recorded, the contract is compiled, the prover answers,');
  good('and the wallet that pays has a seed on this machine');
  /* Awaited here, not left to the server's own check at start, so the two never write into one folder at once. */
  let parametersInPlace = true;
  if (chosen.page === 'web') {
    good('putting in place the files the page proves with (the first time, this downloads them)');
    const places = vaultArtefactPlaces(ROOT, process.env);
    const said = parametersBeforeServing(
      await ensureProvingParameters({ places, sources: parameterSources(process.env) }),
      places.params
    );
    parametersInPlace = said.inPlace;
    for (const l of said.lines) good(l);
  }
  return { posture, ceiling, plan, parametersInPlace };
}

/** Step 2: the wallet that pays, held so a later fee can bring it up again. */
async function bringUpThePayer() {
  step(2, 5, 'Bringing up the wallet that pays (this is the slow part: a sync, then DUST)');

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

  const payerSeed = readFileSync(SPONSOR_SEED_FILE, 'utf8').trim();
  const bringUpPayer = (): Promise<LiveWallet> =>
    bringUpWallet(logger, cfg, payerSeed, NETWORK, ROOT, { withDust: true, requireDust: true, onNote: (m) => good(m) });
  const payerLive = await bringUpPayer();
  const payer = feePayerHeldFrom(payerLive, bringUpPayer, { seed: payerSeed, network: NETWORK, root: ROOT }, (note) =>
    good(note)
  );
  good(`the wallet that pays holds ${payerLive.night()} NIGHT and ${payerLive.dust()} DUST`);
  return { payerLive, payer };
}

/** Step 3: the fee payer handed to the product before the server exists. */
async function handInTheFeePayer(
  payer: Awaited<ReturnType<typeof bringUpThePayer>>['payer'],
  ceiling: Awaited<ReturnType<typeof checkWhatThisMachineHas>>['ceiling']
) {
  step(3, 5, 'Handing the fee payer to the product, before the server exists');

  const E = ENDPOINTS[NETWORK]!;
  const publicData = await publicDataProviderAt(E);

  mkdirSync(STATE_DIR, { recursive: true });
  handInFundedParties({
    sponsor: feePayerHeldOver(
      payer,
      paidFeeFrom(publicData),
      fileFeeSink(FEE_RECORD, (p, l) => appendFileSync(p, l)),
      ({ fee, remaining }) => {
        good(
          `paid ${fee ?? 'an amount that was not read back'}; ` +
            `${remaining} DUST reported after (it lags, and is not a capacity reading)`
        );
        void payer.save();
      },
      ceiling
    ),
    /* The company's side holds nothing; its money comes from its own signer's wallet. */
    customer: await coinlessCustomer()
  });
  good("no company wallet is brought up: a company's money comes from its own signer's wallet");
  good(`every fee paid is recorded in ${FEE_RECORD}`);
  good(`no transaction may spend more than ${ceiling.perTransaction} SPECKs of DUST`);
}

/** Step 4: the server started with the posture, refused unless it says it can write. */
async function startTheServerWith(posture: Awaited<ReturnType<typeof checkWhatThisMachineHas>>['posture']) {
  step(4, 5, 'Starting the server');

  for (const [k, v] of Object.entries(posture)) process.env[k] = v;
  /* Left behind even when this shell inherited it, not only when the script declares it. */
  for (const n of POSTURE_NOT_CARRIED) delete process.env[n];
  /* The server reads what it was handed once, while it loads: the hand-over is above this line, not below it. */
  const { said, port } = await startTheServer(ROOT);

  /* Its own words decide: a server that came up read-only would fail at the button, in front of whoever pressed it. */
  const cannot = refuseWhatTheServerSaid('can write', said, port);
  if (cannot) throw new Error(cannot);
  good(`the server says: ${said}`);
}

/** Step 5: the page and the wallet started, and READY once the paying wallet is caught up. */
async function startThePagesAndTheWallet(
  plan: Awaited<ReturnType<typeof checkWhatThisMachineHas>>['plan'],
  posture: Awaited<ReturnType<typeof checkWhatThisMachineHas>>['posture'],
  payerLive: LiveWallet,
  parametersInPlace: boolean
) {
  step(5, 5, 'Starting the page and the wallet');

  /* Loopback only: a page whose server can spend is not offered to the rest of the network. */
  const taken = await somethingAlreadyServes(plan.starts, answersAt);
  if (taken) throw new Error(taken);
  const started = startThePages(ROOT, plan.starts, { ...process.env, ...posture });
  good('waiting for the page and the wallet to answer');
  await waitForThePages({ starts: plan.starts, started, answersAt });
  good(`${plan.starts.map((s) => `${s.label} answers at ${s.origin}`).join('; ')}`);
  /* Ready only once the paying wallet's view is caught up again: a fee paid from a view behind the network can be refused. */
  good('checking once more that the wallet that pays has every DUST event the network holds');
  const atReady = await dustViewAtTip(payerLive, (m) => good(m));
  if ('why' in atReady) {
    throw new Error(
      `${atReady.why}. The run is not ready, and the server and the pages are stopped: a fee paid from ` +
        'a view behind the network can be refused. Start again. If it stops here again, look at the indexer or this ' +
        "machine's connection to it."
    );
  }
  good(`the wallet that pays is caught up: ${describeDustView(atReady.applied, atReady.tip)}`);
  line();
  line(`  READY. Open ${posture.APP_ORIGIN}, sign in with your wallet, and create a company.`);
  if (!parametersInPlace)
    line('  NOT EVERYTHING THE PAGE PROVES WITH IS IN PLACE: step 1 above says what, and what fixes it.');
  line('  Each company created spends a network fee from the wallet that pays.');
  line('  Closing this window stops the server, the page, the wallet and the local database.');
  line();
}

main().catch(async (e: unknown) => {
  await database?.stop();
  stopChildren();
  line();
  line('  THE PRODUCT WAS NOT SERVED WITH WALLETS.');
  line();
  line(`  ${messageOf(e)}`);
  line();
  process.exit(1);
});
