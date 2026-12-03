/**
 * Does this product read the chain? Asked of the product's own boundary, as configured and with the address supplied,
 * read-only: no contract address is ever printed.
 */
export {};

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ContractState } from '@midnight-ntwrk/compact-runtime';

import type { LedgerStatus } from '../src/core/ledger.js';
import { loadEnvFile } from '../src/db/connect.js';
import { PostgresStore } from '../src/db/postgres-store.js';
import { contractStateAt } from '../src/midnight/contract-state-at.js';
import { type NetworkName, theNetwork } from '../src/midnight/network.js';
import { publicDataProviderAt } from '../src/midnight/providers.js';
import { parseVaultRegistry, theVault, vaultRegistryFile } from '../src/midnight/vault-record.js';
import { ContractBook, type RecordedContract, recordedContractOf } from '../src/wiring/account-contract.js';
import {
  type Deployment,
  deployment,
  deploymentRecordPath,
  localDatabaseDir,
  storeDir
} from '../src/wiring/deployment.js';
import { startProduct, type Startup } from '../src/wiring/product.js';
import { createScreen, phaseClock } from './deploy-report.js';
import { standDownWhenMissing, thisRun, whatIsMissing } from './end-to-end-waits.js';
import { NoLocalDatabase, withTheLocalDatabase } from './local-database.js';
import {
  type AccountNumbers,
  carriesNumbers,
  compareReadbacks,
  type Reading,
  sayReading,
  vaultNumbers,
  verdict
} from './read-the-chain-rules.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/* Loaded the way the service loads it, so this resolves the deployment the product resolves. */
loadEnvFile(join(ROOT, '.env'));

const B = '[1m';
const D = '[2m';
const O = '[0m';
const G = '[32m';
const R = '[31m';
const Y = '[33m';

/* Every address this run touches, registered before the first printed line. */
const secret: { what: string; value: string }[] = [];
const say = createScreen(() => secret);
const clock = phaseClock(say);

/** A caught message with every registered address taken out, so a refusal naming its contract can be reported. */
const scrubbed = (e: unknown): string => {
  let text = e instanceof Error ? e.message : String(e);
  for (const s of secret) {
    if (s.value.length >= 8) text = text.split(s.value).join(`<${s.what}>`);
  }
  return text;
};

const refusals: string[] = [];
const refuse = (what: string, why: string): void => {
  refusals.push(`${what}: ${why}`);
  say(`    ${Y}COULD NOT ESTABLISH${O}  ${what}`);
  say(`      ${D}${why}${O}`);
};

/** Milliseconds, to one decimal of a second, for a thing a screen will pay. */
const took = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** The four numbers, or null when any field did not decode: a partial decode is not a reading of the account. */
function numbersOf(s: LedgerStatus): AccountNumbers | null {
  const four = {
    threshold: Number(s.threshold),
    signerCount: Number(s.signerCount),
    openProposals: Array.isArray(s.openProposals) ? s.openProposals.length : Number.NaN,
    movementCount: Number(s.movementCount)
  };
  for (const v of Object.values(four)) if (!Number.isFinite(v)) return null;
  return four;
}

/**
 * Asks the boundary for one account's state and says which absent answer came back: the caller says whether an
 * address was resolvable, which the boundary's one absent value cannot.
 */
async function readThrough(
  ledger: { status(id: string): Promise<LedgerStatus | null> },
  accountId: string,
  addressWasResolvable: boolean
): Promise<{ reading: Reading; ms: number }> {
  const started = Date.now();
  try {
    const s = await ledger.status(accountId);
    const ms = Date.now() - started;
    if (s === null) {
      return { reading: addressWasResolvable ? { kind: 'no-state' } : { kind: 'never-asked' }, ms };
    }
    const numbers = numbersOf(s);
    if (numbers === null) {
      return {
        reading: {
          kind: 'failed',
          cause:
            'the contract answered and its state did not decode into all four of the numbers ' +
            'this reading turns on, so what came back is a measurement of how far the decoding ' +
            'got rather than of the account'
        },
        ms
      };
    }
    return { reading: { kind: 'answered', numbers }, ms };
  } catch (e) {
    return { reading: { kind: 'failed', cause: scrubbed(e) }, ms: Date.now() - started };
  }
}

async function main(): Promise<number> {
  say();
  say(`${B}  DOES THIS PRODUCT READ THE CHAIN?${O}`);
  say(`${D}  Asked of the product's own boundary. Nothing is built, proved, submitted,${O}`);
  say(`${D}  deployed or spent, and no contract address is printed.${O}`);
  say();

  const resolved = resolveTheDeployment();
  if (resolved === null) return 3;
  const { network, d } = resolved;
  const stored = await theStoredContracts(network);

  if (!d) {
    say(`${B}  Nothing further can be asked without a deployment.${O}`);
    say();
    clock.print('finished');
    printRefusals();
    const v = verdict({
      deploymentResolved: false,
      asConfigured: { kind: 'never-asked' },
      withAddressSupplied: { kind: 'never-asked' }
    });
    return sayVerdict(v);
  }

  /* ---- 3. the product, exactly as configured ---- */

  clock.begin(3, 6, "The product's boundary, as this deployment is configured");

  const asConfigured = await runOne(
    (id) => stored.get(id) ?? null,
    stored.size > 0 ? [...stored.keys()] : ['the-account-this-deployment-was-built-for'],
    (id) => stored.has(id)
  );
  say();

  /* ---- 4. the same boundary, with the address supplied ---- */

  clock.begin(4, 6, 'The same boundary, with the one input it does not own supplied');
  say(`  ${D}Same ledger, same providers, same deployment. The lookup answers with the${O}`);
  say(`  ${D}address the product itself resolved above. This cannot settle the question.${O}`);

  /* The deployment's own contract with its provenance asserted, so this phase measures the read and not the rule. */
  const supplied = await runOne(
    () => ({ address: d!.contractAddress!, source: 'chain', wiring: 'chain' }),
    ['supplied'],
    () => true
  );
  say();

  await askOfAnAbsentContract(d);

  /* ---- 6. the second instrument, over the vault ---- */

  clock.begin(6, 6, "A vault, through the vault's own reader");
  say(`  ${D}A second contract read by a second instrument, so the two can be checked${O}`);
  say(`  ${D}against each other. The product's running set has no vault boundary, so${O}`);
  say(`  ${D}this one is not the product's and does not pretend to be.${O}`);
  await readVault(d, network);
  say();

  setBesideTheRecord(network, asConfigured, supplied);

  clock.print('finished');
  printRefusals();

  return sayVerdict(
    verdict({
      deploymentResolved: true,
      asConfigured: asConfigured.reading,
      withAddressSupplied: supplied.reading
    })
  );
}

function resolveTheDeployment(): { network: NetworkName; d: Deployment | undefined } | null {
  /* ---- 1. which network, and what the product resolves ---- */

  clock.begin(1, 6, 'The deployment');

  let network: NetworkName;
  try {
    network = theNetwork();
  } catch (e) {
    say(`  ${R}✗${O} the network could not be settled: ${scrubbed(e)}`);
    say();
    clock.print('finished');
    return null;
  }
  say(`  ${G}✓${O} network ${B}${network}${O}`);
  say(`    ${D}deployment record  ${deploymentRecordPath('.', network)}${O}`);

  let d: Deployment | undefined;
  try {
    d = deployment(ROOT, process.env);
    if (d.contractAddress === null) {
      throw new Error(
        `no account was deployed from this machine on ${network}, so there is no address to read; ` +
          "every company here was founded from its signer's browser. Read one of those companies instead."
      );
    }
    secret.push({ what: "the account's contract address", value: d.contractAddress });
    say(`  ${G}✓${O} the product resolved a deployment from what is on disk`);
    say(`    ${D}indexer            ${d.indexerUrl}${O}`);
    say(`    ${D}contract address   ${D}resolved, not printed${O}`);
  } catch (e) {
    say(`  ${R}✗${O} ${B}THE PRODUCT COULD NOT RESOLVE A DEPLOYMENT.${O}`);
    say();
    for (const line of scrubbed(e).split('. ')) say(`    ${line.trim()}`);
    refuse('the deployment', scrubbed(e));
  }
  say();
  return { network, d };
}

async function theStoredContracts(network: NetworkName): Promise<Map<string, RecordedContract>> {
  clock.begin(2, 6, 'The lookup that turns an account into an address');
  say(`  ${D}The running service answers this from its own store and from nowhere else.${O}`);
  const dir = localDatabaseDir(network);
  say(`  ${D}store  the local database in ${dir}${O}`);

  const stored = new Map<string, RecordedContract>();
  try {
    const done = await withTheLocalDatabase(
      network,
      'READ-THE-CHAIN',
      (s) => say(`  ${D}${s}${O}`),
      async (sql) => (await PostgresStore.open(sql)).listAccounts()
    );
    for (const a of done.answer) {
      const recorded = recordedContractOf(a);
      if (recorded.address !== null && recorded.address.trim() !== '') {
        stored.set(a.id, recorded);
        secret.push({ what: 'a stored account address', value: recorded.address });
      }
    }
    say(`  ${G}✓${O} ${done.answer.length} account(s) stored, ${stored.size} carrying a contract address`);
    if (done.notStopped !== null) say(`  ${Y}!${O} ${done.notStopped}`);
  } catch (e) {
    if (e instanceof NoLocalDatabase) {
      say(`  ${Y}!${O} ${B}THERE IS NO LOCAL DATABASE.${O} The service's lookup answers with nothing`);
      say(`    for every account id, so no read it performs can name a contract.`);
    } else refuse("the product's store", `it exists and could not be read: ${scrubbed(e)}`);
  }
  say();
  return stored;
}

async function askOfAnAbsentContract(d: Deployment): Promise<void> {
  /* ---- 5. a contract the indexer has no state for ---- */

  clock.begin(5, 6, 'What the boundary answers for a contract with no state');
  say(`  ${D}An address one character different from the deployed one. Well formed, and${O}`);
  say(`  ${D}nothing was deployed at it. Neither it nor the difference is printed.${O}`);

  const absent = neighbourOf(d.contractAddress!);
  secret.push({ what: 'the undeployed address', value: absent });
  const absentRead = await runOne(
    () => ({ address: absent, source: 'chain', wiring: 'chain' }),
    ['absent'],
    () => true
  );

  if (absentRead.reading.kind === 'no-state') {
    say(`  ${B}THE SAME ABSENT VALUE THE EMPTY LOOKUP PRODUCES.${O} The boundary answers`);
    say(`  identically whether no question was sent, whether one was sent about a`);
    say(`  contract that has no state, and whether the account is genuinely empty.`);
    say(`  ${D}Nothing downstream of it can tell those apart from the answer alone.${O}`);
  }
  say();
}

function setBesideTheRecord(
  network: NetworkName,
  asConfigured: { reading: Reading; ms: number },
  supplied: { reading: Reading; ms: number }
): void {
  /* ---- what the two readings of the same four numbers say ---- */

  say(`${B}  The four numbers, against what the deploy wrote down${O}`);
  /* Only the threshold has a recorded side: the deployment record carries none of the other three. */
  const recorded = recordedNumbers(ROOT, network);
  const from = carriesNumbers(asConfigured.reading)
    ? 'the product as configured'
    : carriesNumbers(supplied.reading)
      ? 'the run with the address supplied'
      : 'nothing';
  const read = carriesNumbers(asConfigured.reading)
    ? asConfigured.reading.numbers
    : carriesNumbers(supplied.reading)
      ? supplied.reading.numbers
      : {};
  say(`  ${D}read now: from ${from}. Recorded: the deployment record, which carries the${O}`);
  say(`  ${D}threshold and none of the other three.${O}`);
  const cmp = compareReadbacks(recorded, read);
  for (const k of ['threshold', 'signerCount', 'openProposals', 'movementCount'] as const) {
    const a = recorded[k];
    const b = (read as Partial<AccountNumbers>)[k];
    const mark = cmp.perField[k] === 'agree' ? `${G}✓${O}` : cmp.perField[k] === 'differ' ? `${R}✗${O}` : `${Y}?${O}`;
    say(
      `    ${mark} ${k.padEnd(16)} recorded at deploy ${String(a ?? '-').padStart(6)}` +
        `    read now ${String(b ?? '-').padStart(6)}    ${cmp.perField[k]}`
    );
  }
  if (cmp.overall === 'incomparable') {
    say(`  ${Y}!${O} ${B}NOT COMPARED.${O} One side is missing, and a comparison with a missing`);
    say(`    side is not agreement.`);
  }
  say();
}

async function runOne(
  recordedFor: (id: string) => RecordedContract | null,
  ids: string[],
  resolvable: (id: string) => boolean
): Promise<{ reading: Reading; ms: number }> {
  /* The product's own rule runs here: an address no chain assigned, or another ledger wrote, is refused. */
  const startup = startProduct(new ContractBook(async (id) => recordedFor(id), 'chain'), ROOT, process.env);
  if ('refusal' in startup) {
    say(`  ${R}✗${O} the running set did not assemble`);
    for (const line of startup.refusal.split('\n')) if (line.trim()) say(`    ${line.trim()}`);
    return { reading: { kind: 'failed', cause: 'the running set did not assemble' }, ms: 0 };
  }
  say(`  ${G}✓${O} running set assembled, marked ${B}${startup.wiring.name}${O}`);

  let ledger: ReturnType<Startup['wiring']['createLedger']>;
  try {
    ledger = startup.wiring.createLedger();
    say(`    ${D}${ledger.describe()}${O}`);
  } catch (e) {
    refuse('building the ledger', scrubbed(e));
    return { reading: { kind: 'failed', cause: scrubbed(e) }, ms: 0 };
  }

  let last: { reading: Reading; ms: number } = { reading: { kind: 'never-asked' }, ms: 0 };
  for (const id of ids) {
    last = await readThrough(ledger, id, resolvable(id));
    say(`  ${last.reading.kind === 'answered' ? `${G}✓${O}` : `${Y}!${O}`} ` + `${sayReading(last.reading)}`);
    say(`    ${D}the read took ${took(last.ms)}${O}`);
    if (carriesNumbers(last.reading)) {
      const n = last.reading.numbers;
      say(`    ${B}threshold${O}        ${n.threshold}`);
      say(`    ${B}signers seated${O}   ${n.signerCount}`);
      say(`    ${B}open proposals${O}   ${n.openProposals}`);
      say(`    ${B}movements${O}        ${n.movementCount}`);
      break;
    }
  }
  return last;
}

function sayVerdict(v: { code: 0 | 1 | 2 | 3; headline: string }): number {
  say();
  const colour = v.code === 0 ? G : v.code === 1 ? R : Y;
  say(`${colour}${B}  ${v.headline.split('. ')[0]}.${O}`);
  for (const rest of v.headline.split('. ').slice(1)) if (rest.trim()) say(`  ${rest.trim()}`);
  say();
  return v.code;
}

function printRefusals(): void {
  if (refusals.length === 0) return;
  say(`${B}  What could not be established${O}`);
  for (const r of refusals) say(`    ${r}`);
  say();
}

/**
 * A well formed address that differs from the deployed one in its last
 * character. Used to ask the boundary about a contract nothing was deployed at.
 */
function neighbourOf(address: string): string {
  const last = address.slice(-1);
  const swapped = last === '0' ? '1' : '0';
  return address.slice(0, -1) + swapped;
}

/** The numbers the deploy wrote down: only the threshold, from the deployment record; an absent field stays absent. */
function recordedNumbers(root: string, network: NetworkName): Partial<AccountNumbers> {
  try {
    const rec: unknown = JSON.parse(readFileSync(deploymentRecordPath(root, network), 'utf8'));
    if (typeof rec === 'object' && rec !== null && 'threshold' in rec && typeof rec.threshold === 'number') {
      return { threshold: rec.threshold };
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * The vault's payment and note counts through the compiled vault's own reader; both are read before either is
 * printed, so a partial decode refuses rather than printing one real-looking number.
 */
async function readVault(d: Deployment, network: NetworkName): Promise<void> {
  const vault = theNamedVault(network);
  if (vault !== null) await theVaultsCounters(d, vault.address);
}

/** The vault VAULT_NAME names in the registry, said on screen; null, refused, when none can be read. */
function theNamedVault(network: NetworkName): { readonly name: string; readonly address: string } | null {
  const vaultsFile = vaultRegistryFile(storeDir(ROOT, network), network);
  if (!existsSync(vaultsFile)) {
    refuse('a vault reading', 'no vault has been deployed and recorded on this network');
    return null;
  }

  /* Asked, with no default: a default would report one vault's counters under another's name. */
  const named = process.env.VAULT_NAME?.trim();
  if (!named) {
    refuse(
      'a vault reading',
      'no vault was named, and there is deliberately no default: a ' +
        "guessed name would report one vault's counters as another's"
    );
    return null;
  }

  /* The one caller that may read a vault marked disposed of, only when a person asks, and it says so on screen. */
  const aPostMortem = (process.env.VAULT_DISPOSED_OK ?? '').trim() === 'yes';
  let name: string | undefined;
  let address: string | undefined;
  let retired: boolean;
  try {
    const registry = parseVaultRegistry(JSON.parse(readFileSync(vaultsFile, 'utf8')), network);
    const entry = theVault(registry, named, { aReadOnlyPostMortem: aPostMortem });
    name = entry.name || named;
    address = entry.contractAddress;
    retired = entry.disposed === true;
  } catch (e) {
    refuse('a vault reading', scrubbed(e));
    return null;
  }
  if (!name || typeof address !== 'string') {
    refuse('a vault reading', 'no deployed vault carries a contract address on this network');
    return null;
  }
  secret.push({ what: "the vault's contract address", value: address });
  say(`  ${G}✓${O} vault ${B}${name}${O}`);
  if (retired) {
    say(
      `  ${Y}!${O} this vault is recorded as DISPOSED OF, and it is being read anyway because ` +
        'VAULT_DISPOSED_OK=yes was set. Every number below is read off a ledger this build may ' +
        'not be able to read correctly, so treat each one as a question rather than an answer.'
    );
  }
  return { name, address };
}

/** The vault's two counters read off its state at `address`, or refused. */
async function theVaultsCounters(d: Deployment, address: string): Promise<void> {
  const started = Date.now();
  let state: ContractState | null;
  try {
    state = await contractStateAt(await publicDataProviderAt(d), address);
  } catch (e) {
    refuse(
      "the vault's counters",
      `this machine could not reach the indexer: ${scrubbed(e)}. That is a fact about this ` +
        'machine and rules on nothing about the vault'
    );
    return;
  }
  if (!state) {
    refuse(
      "the vault's counters",
      'the indexer carried no state for this vault. That is not an empty vault, and an ' +
        'indexer that has not caught up answers exactly the same way'
    );
    return;
  }

  const forced: { payments?: string; notes?: string } = {};
  try {
    const { ledger: readVaultState } = await import('../contracts/managed-vault/contract/index.js');
    const parsed = readVaultState(state.data);
    const notes = String(parsed.notes.size());
    const payments = String(parsed.payments);
    forced.notes = notes;
    forced.payments = payments;
  } catch (e) {
    refuse("the vault's counters", `the state did not decode: ${scrubbed(e).slice(0, 300)}`);
    return;
  }

  const numbers = vaultNumbers(forced);
  if (!numbers.reportable) {
    refuse(
      "the vault's counters",
      'the state decoded only in part, so neither number is a ' +
        'measurement of the vault rather than of how far the decoding got'
    );
    return;
  }
  say(`    ${B}note commitments${O}  ${numbers.notes}`);
  say(`    ${B}payments recorded${O} ${numbers.payments}`);
  say(`    ${D}the read took ${took(Date.now() - started)}${O}`);
}

/*
 * Guarded, so the rules next door and everything importable from here can be
 * exercised by a test without this file reaching a network or exiting.
 */
const RUN_DIRECTLY = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);

if (RUN_DIRECTLY) {
  /* Without the network named, nothing is read. */
  standDownWhenMissing('The chain read', whatIsMissing(thisRun(), {}, ROOT));
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((e) => {
      /* It may not throw: the screen refuses a line carrying an address, and a crash would exit 1, a verdict. */
      try {
        say();
        say(`${R}${B}  THE READ STOPPED.${O}`);
        say(`  ${scrubbed(e)}`);
        say();
      } catch {
        process.stdout.write(
          '\n  THE READ STOPPED, and the line saying why could not be ' +
            'printed without showing a contract address.\n\n'
        );
      }
      process.exit(2);
    });
}
