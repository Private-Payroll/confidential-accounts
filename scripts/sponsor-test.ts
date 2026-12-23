// Checks fee sponsorship end to end on a live network: a customer wallet that was never funded calls a circuit, and
// the sponsor balances only the dust leg and submits. If it settles, the customer never needs to hold a token.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { StaticProofServerContainer } from '@midnightntwrk/testkit-js';
import { ledger as readLedger, pureCircuits } from 'vaults-contracts/account';
import type { AccountPrivateState } from 'vaults-contracts/witnesses';
import { assetIdBytes } from 'vaults-core/core/assets.js';
import { shownAddress } from 'vaults-core/core/networks.js';
import { compiledAccountContract } from 'vaults-core/midnight/compiled-account.js';
import { contractStateAt } from 'vaults-core/midnight/contract-state-at.js';
import { isDeployedCircuit } from 'vaults-core/midnight/deferral.js';
import { FEE_CEILING_SETTING, feeCeilingFrom } from 'vaults-core/midnight/fee-ceiling.js';
import { privateStateKey } from 'vaults-core/midnight/ledger.js';
import { isNetworkName } from 'vaults-core/midnight/network.js';
import { type AccountProviders, midnightProviders } from 'vaults-core/midnight/providers.js';
import { CUSTOMER_BALANCES, SPONSOR_BALANCES, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';

import { ENDPOINTS, theNetwork } from '../src/network-setting.js';
import { settingsFrom } from '../src/settings.js';
import { deploymentRecordPath, storeDir } from '../src/wiring/deployment.js';
import { standDownWhenMissing, thisRun, whatIsMissing } from './end-to-end-waits.js';
import { customerWalletOver, sponsorWalletOver } from './funded-wallets.js';
import { explainNodeError } from './node-errors.js';
import { previewSignersFile, readOrCreatePreviewSigners, signerBytes } from './preview-signers.js';
import { testEnvironmentFor } from './test-environment.js';
import { bringUpWallet } from './wallet-bringup.js';

/* Without the network named and the sponsor's funded seed on this machine, nothing below runs. */
standDownWhenMissing(
  'The sponsored-fee check',
  whatIsMissing(
    thisRun(),
    {
      fundedSeedFor: (n) => {
        if (!isNetworkName(n)) throw new Error(`${n} is not a network this product names, so it has no seed folder.`);
        return join(storeDir(process.cwd(), n), 'wallet.seed');
      }
    },
    process.cwd()
  )
);

const BOLD = '\x1b[1m',
  DIM = '\x1b[2m',
  RED = '\x1b[31m',
  GREEN = '\x1b[32m',
  OFF = '\x1b[0m';
const good = (m: string) => console.log(`  ${GREEN}✓${OFF} ${m}`);
const note = (m: string) => console.log(`  ${DIM}${m}${OFF}`);
const begin = (n: number, of: number, t: string) => console.log(`\n${BOLD}${n} of ${of}  ${t}${OFF}`);

/** A logger that says nothing, for the test environment and the wallets it brings up. */
type QuietLogger = Readonly<Record<'info' | 'warn' | 'error' | 'debug' | 'trace', () => undefined>> & {
  readonly child: () => QuietLogger;
};

/** One field of a value of unknown shape, or undefined where the value is not an object. */
const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, field) : undefined;

const ROOT = process.cwd();
const NETWORK = theNetwork();
const STATE_DIR = storeDir(ROOT, NETWORK);
const SPONSOR_SEED_FILE = join(STATE_DIR, 'wallet.seed');
const CUSTOMER_SEED_FILE = join(STATE_DIR, `${NETWORK}-customer.seed`);
const CONTRACT_FILE = deploymentRecordPath(ROOT, NETWORK);
const VIEW_FILE = join(STATE_DIR, `${NETWORK}-view.json`);
const ARTIFACTS = join(ROOT, 'contracts', 'managed');
const PRIVATE_STATE_ID = `confidential-accounts-${NETWORK}`;
const ACCOUNT_ID = 'default';
// The circuit the sponsored call drives, which the contract no longer carries: named so the guard below refuses by
// name rather than quietly calling a substitute nobody chose.
const SPONSORED_CIRCUIT = 'attestSolvency';
const PRIVATE_STATE_PASSWORD = process.env.MIDNIGHT_PRIVATE_STATE_PASSWORD || 'ConfidentialAccounts-Dev-2026';
const PRIVATE_STATE_KEY = privateStateKey(PRIVATE_STATE_ID, ACCOUNT_ID);

// The demo signers are read from the network's store folder that the deploy wrote, never made afresh here: a fresh
// set would be devices the account does not seat.
const previewSignersPath = previewSignersFile(STATE_DIR, NETWORK, ACCOUNT_ID);
if (!existsSync(previewSignersPath)) {
  throw new Error(
    `there is no demo signer material for "${ACCOUNT_ID}" on ${NETWORK}: ` +
      `${previewSignersPath.replace(ROOT + '/', '')} does not exist.\n` +
      'Deploy an account from this machine on this network, which writes it, then run this again.'
  );
}
const PREVIEW_SIGNERS = readOrCreatePreviewSigners(STATE_DIR, NETWORK, ACCOUNT_ID).signers;

const seededBytes = (seed: number): Uint8Array => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = (seed * 31 + i * 7) % 256;
  return out;
};

// A customer wallet that has never been funded, kept so a failed run can be diagnosed against the same address; it
// must never be funded, or this check proves nothing.
function customerSeed(): string {
  mkdirSync(STATE_DIR, { recursive: true });
  if (!existsSync(CUSTOMER_SEED_FILE)) {
    writeFileSync(CUSTOMER_SEED_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(CUSTOMER_SEED_FILE, 'utf8').trim();
}

async function main() {
  /* Read before any wallet syncs: this rig spends a real fee, and nothing pays one uncapped. */
  const ceiling = feeCeilingFrom(settingsFrom()[FEE_CEILING_SETTING]);
  console.log('────────────────────────────────────────────────────────────');
  console.log(`  ${BOLD}Fee sponsorship on ${NETWORK}${OFF}`);
  console.log('  A wallet with nothing in it calls a circuit. Someone else pays.');
  console.log('────────────────────────────────────────────────────────────');

  // Before any wallet syncs or money moves: a circuit the deployment does not carry would be proved and paid for, then
  // refused by the chain, and every circuit still carried writes state, so none is substituted here.
  if (!isDeployedCircuit(SPONSORED_CIRCUIT)) {
    console.log();
    console.log(`  ${RED}${BOLD}REFUSED before anything ran or was spent.${OFF}`);
    console.log(`  This script's sponsored call is ${BOLD}${SPONSORED_CIRCUIT}${OFF}, and the current`);
    console.log('  deployment does not carry that circuit (packages/core/src/midnight/deferral.ts). The');
    console.log('  contract no longer has it, so the call would prove and pay, then be refused');
    console.log('  by the chain as VerifierKeyNotPresent. This check waits for a circuit to be');
    console.log('  chosen for it, deliberately: every circuit the contract carries writes state.');
    process.exitCode = 1;
    return;
  }

  if (!existsSync(CONTRACT_FILE)) {
    throw new Error(`no deployed contract for ${NETWORK}: deploy an account from this machine on ${NETWORK} first.`);
  }
  const record: { readonly contractAddress: string } = JSON.parse(readFileSync(CONTRACT_FILE, 'utf8'));
  const contractAddress = record.contractAddress;

  const E = ENDPOINTS[NETWORK]!;
  const PROVER_PORT = settingsFrom().MIDNIGHT_PROVER_PORT;
  const proofServer = `http://localhost:${PROVER_PORT}`;

  const logger: QuietLogger = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
    trace: () => undefined,
    child: () => logger
  };
  const { env, how } = testEnvironmentFor(NETWORK, logger);
  note(how);

  // The configuration comes from the test environment, the one shape the wallet builder accepts.
  const cfg = await env.start(new StaticProofServerContainer(PROVER_PORT));
  note(`node ${shownAddress(cfg.node)}`);

  /* -------------------------------------------------- 1 */
  begin(1, 5, 'Two wallets: one funded, one deliberately empty');

  const sponsorSeed = readFileSync(SPONSOR_SEED_FILE, 'utf8').trim();
  const custSeed = customerSeed();
  if (custSeed === sponsorSeed) {
    throw new Error('the customer seed is the sponsor seed; this test would prove nothing');
  }

  // Both wallets come up through `bringUpWallet`, which starts their sync.
  const sponsorLive = await bringUpWallet(logger, cfg, sponsorSeed, NETWORK, ROOT, {
    withDust: true,
    onNote: note
  });
  const sponsorWallet = sponsorLive.wallet;

  // The customer gets no dust wallet: it has no funds and no DUST registration, and never pays for anything.
  const customerLive = await bringUpWallet(logger, cfg, custSeed, NETWORK, ROOT, {
    withDust: false,
    onNote: note
  });
  const customerWallet = customerLive.wallet;

  const sponsorFunds = { night: sponsorLive.night(), dust: sponsorLive.dust() };
  const customerFunds = { night: customerLive.night(), dust: customerLive.dust() };

  good(
    `sponsor  NIGHT ${sponsorFunds.night}  DUST ${sponsorFunds.dust}  ${sponsorLive.synced() ? 'synced' : 'still syncing'}`
  );
  good(`customer NIGHT ${customerFunds.night}  DUST ${customerFunds.dust}`);

  if (sponsorFunds.dust === 0n) {
    throw new Error(
      'the sponsor has no DUST, so it cannot pay for anything. Either the wallet needs ' +
        'funding and DUST registration, or it never finished syncing — both produce ' +
        'node rejection 170 at submission.'
    );
  }

  if (customerFunds.dust > 0n) {
    throw new Error(
      `the customer wallet holds ${customerFunds.dust} DUST, so this test cannot tell ` +
        'sponsorship from self-payment. Delete ' +
        CUSTOMER_SEED_FILE.replace(ROOT + '/', '') +
        ' and run again with a fresh, unfunded seed.'
    );
  }
  good('the customer holds no DUST — anything that settles was paid for by the sponsor');

  /* -------------------------------------------------- 2 */
  begin(2, 5, "Wiring the customer to balance its own legs, and nobody else's");

  const compiled = await compiledAccountContract(ARTIFACTS);

  const facade = sponsorWallet.wallet;
  // The fee payer's wallet adapter, shared with the door that creates a company. The charged fee is not read here: its
  // reader is built after the fee payer, and this check asks whether the flow settles, not what it cost.
  const sponsor = new WalletFeeSponsor(
    sponsorWalletOver(
      {
        provider: sponsorWallet,
        facade,
        dust: () => sponsorLive.dust(),
        night: () => sponsorLive.night()
      },
      async () => null
    ),
    ceiling,
    // Read right after submitting, so it lags the wallet's reconciling of the spend: a snapshot, not a capacity reading.
    ({ remaining }) => note(`sponsor DUST immediately after submitting: ${remaining} (lags; not a capacity reading)`)
  );

  let customerBalanced = false;
  let sponsorPaid = false;

  // The product's own providers: the customer's wallet balances its shielded and unshielded legs and signs, and the fee
  // payer adds the DUST, pays the fee and submits.
  const product = await midnightProviders({
    config: {
      indexerUrl: E.indexerUrl,
      indexerWsUrl: E.indexerWsUrl,
      proverUrl: proofServer,
      nodeUrl: E.nodeUrl,
      zkConfigPath: ARTIFACTS,
      networkId: NETWORK,
      privateStateId: PRIVATE_STATE_ID
    },
    customer: customerWalletOver({
      provider: customerWallet,
      facade: customerWallet.wallet,
      dust: () => customerLive.dust(),
      night: () => customerLive.night()
    }),
    sponsor,
    artifactsPath: ARTIFACTS,
    privateStateId: PRIVATE_STATE_ID,
    storagePassword: async () => PRIVATE_STATE_PASSWORD
  });

  /*
   * The same set, with its balance and its submission watched: the run fails unless both happened, so a call
   * that settled some other way is not taken for sponsorship.
   */
  const balancing = product.walletProvider;
  const submitting = product.midnightProvider;
  const providers: AccountProviders = {
    ...product,
    walletProvider: {
      supportedEras: balancing.supportedEras,
      getCoinPublicKey: () => balancing.getCoinPublicKey(),
      getEncryptionPublicKey: () => balancing.getEncryptionPublicKey(),
      balanceTx: async (tx, ttl) => {
        note(`customer balancing ${CUSTOMER_BALANCES.join(' + ')}, fee payer adding ${SPONSOR_BALANCES.join(' + ')}`);
        const balanced = await balancing.balanceTx(tx, ttl);
        customerBalanced = true;
        good(`customer balanced ${CUSTOMER_BALANCES.join(' + ')} and signed; the fee payer added the fee`);
        return balanced;
      }
    },
    midnightProvider: {
      supportedEras: submitting.supportedEras,
      submitTx: async (tx) => {
        const ref = await submitting.submitTx(tx);
        sponsorPaid = true;
        good(`sponsor submitted: ${ref}`);
        return ref;
      }
    }
  };

  /* -------------------------------------------------- 3 */
  begin(3, 5, 'Acting as signer A, from a wallet that owns nothing');

  const viewRaw = JSON.parse(readFileSync(VIEW_FILE, 'utf8'));
  // The view must name its asset and carry the account's asset blinding, from which every signer derives the asset key
  // a change commitment carries; a view that cannot say which asset it describes is refused, not guessed.
  for (const field of ['asset', 'assetBlinding'] as const) {
    if (!viewRaw[field]) {
      throw new Error(
        `${VIEW_FILE.replace(ROOT + '/', '')} has no "${field}", so it predates the ` +
          'multi-asset change and cannot say which asset it describes. ' +
          'Redeploy, or run the proposal script once, to write a current view.'
      );
    }
  }

  const signerA: AccountPrivateState = {
    ...signerBytes(PREVIEW_SIGNERS.A),
    scope: pureCircuits.allVaults(),
    // The account's blinding, not this signer's: every signer derives the same asset key from it, or their approval is
    // not of the commitment the proposer made.
    assetBlinding: Uint8Array.from(Buffer.from(viewRaw.assetBlinding, 'hex')),
    assetId: assetIdBytes(viewRaw.asset),
    proposalSalt: seededBytes(301),
    changeAmount: 0n,
    changeBatchDigest: seededBytes(601),
    pinnedPath: null
  };
  await providers.privateStateProvider.forContract(contractAddress).set(PRIVATE_STATE_KEY, signerA);

  const served = await contractStateAt(providers.publicDataProvider, contractAddress);
  if (served === null) throw new Error(`the indexer has no state for ${contractAddress}, so there is nothing to call`);
  const before = readLedger(served.data);
  // Where the account stands, from the two counts the chain carries.
  note(`${before.proposals.size()} proposal(s) open, ${before.movements.size()} movement(s) recorded`);

  // The partial find: the deployment carries a subset of the compiled circuits, which the SDK's own find refuses; this
  // one checks the deployed verifier keys byte for byte and that the deferred circuits are absent.
  const { findDeployedPartialContract } = await import('vaults-core/midnight/partial-contract.js');
  const found = await findDeployedPartialContract(providers, {
    compiledContract: compiled,
    contractAddress,
    privateStateId: PRIVATE_STATE_KEY
  });
  good('found on chain, the deployed verifier keys match, the deferred circuits are absent');

  /* -------------------------------------------------- 4 */
  begin(4, 5, 'The sponsored call');

  // The circuit reads state and changes none, so a failure here is about who paid, not what the contract did.
  note(`calling ${SPONSORED_CIRCUIT}(0) — reads state, changes nothing, costs a real fee`);
  const started = Date.now();
  const call: unknown = Reflect.get(found.callTx, SPONSORED_CIRCUIT);
  if (typeof call !== 'function') throw new Error(`the deployment offers no ${SPONSORED_CIRCUIT} call`);
  const result: unknown = await Reflect.apply(call, found.callTx, [0n]);
  const took = ((Date.now() - started) / 1000).toFixed(1);

  /* -------------------------------------------------- 5 */
  begin(5, 5, 'What that proves');

  const failures: string[] = [];
  if (!customerBalanced) failures.push('the customer never balanced — phase 1 did not run');
  if (!sponsorPaid) failures.push('the sponsor never paid — phase 2 did not run');

  const after = { dust: customerLive.dust(), night: customerLive.night() };
  if (after.dust > 0n) failures.push(`the customer wallet acquired ${after.dust} DUST during the run`);

  console.log();
  if (failures.length) {
    console.log(`  ${RED}${BOLD}Sponsorship did not do what decision 0001 claims.${OFF}`);
    for (const f of failures) console.log(`    ${RED}✗${OFF} ${f}`);
    process.exitCode = 1;
    return;
  }

  sponsorLive.stop();
  customerLive.stop();
  good(`the call settled in ${took}s`);
  good(
    `result ${JSON.stringify(fieldOf(fieldOf(result, 'private'), 'result') ?? fieldOf(result, 'result') ?? '(no return value)')}`
  );
  console.log();
  console.log(`  ${GREEN}${BOLD}A wallet holding no NIGHT and no DUST transacted on ${NETWORK}.${OFF}`);
  console.log('  The customer balanced their own legs and signed; the sponsor paid the');
  console.log('  fee and submitted. That is decision 0001, and it is the difference');
  console.log('  between a SaaS signup and a crypto onboarding.');

  // The wallet subscriptions and the node's sockets keep the process alive until the environment is shut down.
  await env.shutdown(false);
}

main().then(
  // Exits explicitly: an open socket would keep the process alive after everything useful has happened.
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    console.log();
    console.log(`  ${RED}${BOLD}Failed.${OFF}`);
    console.log(`  ${String(e?.message ?? e)}`);
    const explained = explainNodeError(String(e?.message ?? e));
    if (explained) console.log(`  ${DIM}${explained}${OFF}`);
    console.log();
    console.log('  Send this whole output back.');
    process.exit(1);
  }
);
