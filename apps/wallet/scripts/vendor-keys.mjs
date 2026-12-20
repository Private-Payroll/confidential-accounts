// Puts the proving keys a send needs on the wallet's own origin and pins each by SHA-256: the network's downloaded and checked,
// or with --account this build's contract keys copied from the compile. Usage: node --import tsx scripts/vendor-keys.mjs [--k 9,16] [--account] [--prune] [--repin]
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CONTRACT_TABLE } from '../../../scripts/contract-sources.mjs';
import { ranDirectly } from '../../../scripts/run-directly.mjs';
import {
  compiledManifestOf,
  contractFilesServed,
  keysFollowTheCompile,
  sha256,
  vendorAccountKeys,
  vendorRegistryKeys
} from './vendor-contract-keys.mjs';
import {
  BUCKET,
  declaredRefusal,
  droppedRefusal,
  everyOtherCircuit,
  KNOWN_PINS,
  LEDGER_CIRCUITS,
  ledgerFoldersOf,
  ledgerSourceOf,
  sizesToVendor,
  SUFFIXES,
  TRUSTED_SETUP as SRS
} from './vendor-network-keys.mjs';
import { KEYS_DIR, REPO_ROOT, WALLET_DIR } from './vendor-places.mjs';
import { pruneOrRefuse } from './vendor-prune.mjs';

const MANIFEST = path.join(KEYS_DIR, 'manifest.json');

/** The path as the report names it: from the repository's root, with forward slashes. */
const fromRoot = (repoRoot, target) => path.relative(repoRoot, target).split(path.sep).join('/');

/** Refuses (returns 1) when the keys folder is not there: the run never makes the folder it writes into, so it cannot report success at a place nothing serves. Subfolders under it are made as files land. */
export function keysFolderOrRefuse({ keysDir, repoRoot, log = console.log }) {
  if (existsSync(keysDir) && statSync(keysDir).isDirectory()) return 0;
  log(`  !! REFUSED: ${fromRoot(repoRoot, keysDir)} is not there, and this script does not make it.`);
  log('     The folder ships with manifest.json inside it, so a full checkout of the repository has it.');
  log(
    `     Restore it by checking out ${fromRoot(repoRoot, path.join(keysDir, 'manifest.json'))}, or run this from a full checkout, then run again.`
  );
  return 1;
}

/** The closing line of a run: where the manifest of pins was written, read from that path. */
export const wroteLine = ({ repoRoot, manifestPath, pins }) =>
  `  Wrote ${pins} pins to ${fromRoot(repoRoot, manifestPath)}`;

/** One file's bytes from a host, and how long the download took. */
async function download(url) {
  const started = Date.now();
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, ms: Date.now() - started };
}

/** The download, or null once its refusal is printed. */
async function downloadOrRefuse(relPath, url) {
  try {
    return await download(url);
  } catch (e) {
    for (const line of droppedRefusal(relPath, url, e)) console.log(line);
    return null;
  }
}

/** Why a downloaded file is not pinned, printed, or null when it may be: its declared digest, its known pin and the pin taken. */
function pinRefused({ existing, artefacts, repin }, relPath, hash) {
  const name = relPath.split('/').pop();
  if (KNOWN_PINS[name] && KNOWN_PINS[name] !== hash) {
    console.log(`  !! REFUSED ${relPath}: hashes to ${hash}, but the independently`);
    console.log(`     measured pin from 20 Aug is ${KNOWN_PINS[name]}. The source changed.`);
    return 1;
  }
  /* The defence of pins already taken. */
  const pinned = artefacts[relPath];
  if (pinned && pinned.sha256 !== hash) {
    if (!repin) {
      console.log(`  !! REFUSED ${relPath}: the source now serves ${hash}, but this`);
      console.log(`     project pinned ${pinned.sha256} on ${existing?.generatedAt}. A proving`);
      console.log('     key that changes underneath you is the exact thing pinning exists to');
      console.log('     catch. Find out why it changed; re-run with --repin only on purpose.');
      return 1;
    }
    console.log(`  REPINNED ${relPath}: ${pinned.sha256} → ${hash} (--repin, deliberate)`);
  }
  return 0;
}

/** Downloads one file, checks it against every pin and every other source, and writes and pins it; returns what it refused and wrote. */
async function vendorOne(run, relPath, extraSources = [], from = BUCKET) {
  const got = await downloadOrRefuse(relPath, `${from}/${relPath}`);
  if (got === null) return { refused: 1, bytes: 0 };
  const { bytes, ms } = got;
  const hash = sha256(bytes);
  const refusal = declaredRefusal(relPath, hash, from);
  if (refusal !== null) {
    for (const line of refusal) console.log(line);
    return { refused: 1, bytes: 0 };
  }
  /* Cross-checks: every extra source must serve the identical file. */
  for (const source of extraSources) {
    const other = await downloadOrRefuse(relPath, source);
    if (other === null) return { refused: 1, bytes: 0 };
    if (sha256(other.bytes) !== hash) {
      console.log(`  !! REFUSED ${relPath}: ${from} and ${source} serve DIFFERENT bytes`);
      console.log(`     (${hash} vs ${sha256(other.bytes)}). Neither can be trusted until`);
      console.log('     somebody explains the difference. Nothing was written for this file.');
      return { refused: 1, bytes: 0 };
    }
  }
  if (pinRefused(run, relPath, hash) !== 0) return { refused: 1, bytes: 0 };
  const target = path.join(KEYS_DIR, relPath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  run.artefacts[relPath] = { bytes: bytes.length, sha256: hash };
  console.log(
    `  ${relPath.padEnd(24)} ${String(bytes.length).padStart(10)} bytes  ` +
      `${String(ms).padStart(6)}ms  sha256 ${hash}`
  );
  return { refused: 0, bytes: bytes.length };
}

/** A module of the wallet's chain code, read from its TypeScript. */
const fromTheWallet = (file) => import(pathToFileURL(path.join(WALLET_DIR, 'src', 'chain', file)).href);

/** The company account's keys, copied from its compile; refused and stopped when the wallet's lists or the compile are not there. */
async function accountKeysCopied(run, follows) {
  /* The set is the wallet's own, read from its TypeScript, and the expected
   * verifier keys are the compiled contract's own: neither is retyped here. */
  let circuits;
  let folder;
  try {
    ({ ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR: circuits } = await fromTheWallet('account-circuits.ts'));
    ({ ACCOUNT_KEYS_FOLDER: folder } = await fromTheWallet('key-material.ts'));
  } catch (e) {
    console.log("  --account reads the wallet's list of account circuits, which is TypeScript, so it");
    console.log(`  runs as \`npm run vendor-keys:account\` (${e?.message ?? e}).`);
    process.exit(1);
  }
  const compiled = path.join(REPO_ROOT, 'contracts', 'managed', 'contract', 'index.js');
  if (!existsSync(compiled)) {
    console.log('  There is no compiled company account at contracts/managed, so there are no keys to copy.');
    console.log('  `npm run compact` builds it.');
    process.exit(1);
  }
  const { expectedVk } = await import(pathToFileURL(compiled).href);
  console.log(
    `  The company account's circuits this wallet proves, itself or as a vault's call (${circuits.length}), copied from contracts/managed:`
  );
  const refused = vendorAccountKeys({
    repoRoot: REPO_ROOT,
    keysDir: KEYS_DIR,
    circuits,
    folder,
    expectedVk,
    artefacts: run.artefacts,
    repin: run.repin,
    followsTheCompile: follows('account', 'managed')
  });
  return { refused, circuits, folder };
}

/** The vault's keys, copied from its compile: the circuits the wallet proves whole, and every other one's verifier key, which a deploy installs. */
async function vaultKeysCopied(run, follows) {
  const { VAULT_CIRCUITS_THE_WALLET_PROVES: vaultProved, VAULT_CIRCUITS_THE_WALLET_DEPLOYS: vaultAll } =
    await fromTheWallet('account-circuits.ts');
  const { VAULT_KEYS_FOLDER: vaultFolder } = await fromTheWallet('key-material.ts');
  const listed = { vaultProved, vaultAll, vaultFolder };
  const compiledVault = path.join(REPO_ROOT, 'contracts', 'managed-vault', 'contract', 'index.js');
  if (!existsSync(compiledVault)) {
    console.log("  !! REFUSED the vault's keys: there is no compiled vault at contracts/managed-vault.");
    console.log("     `npm run compact:vault -- --full` builds it. The account's keys above are still pinned.");
    return { ...listed, refused: 1, walked: [] };
  }
  const { expectedVk: vaultVk } = await import(pathToFileURL(compiledVault).href);
  const verifiersOnly = vaultAll.filter((c) => !vaultProved.includes(c));
  console.log(
    `  The vault's circuits this wallet proves (${vaultProved.length}) and the verifier keys of the rest (${verifiersOnly.length}), copied from contracts/managed-vault:`
  );
  const copied = (circuits, verifierOnly) =>
    vendorAccountKeys({
      repoRoot: REPO_ROOT,
      keysDir: KEYS_DIR,
      circuits,
      folder: vaultFolder,
      expectedVk: vaultVk,
      artefacts: run.artefacts,
      repin: run.repin,
      compiled: 'managed-vault',
      ...(verifierOnly ? { verifierOnly: true } : {}),
      followsTheCompile: follows('vault', 'managed-vault')
    });
  return { ...listed, refused: copied(vaultProved, false) + copied(verifiersOnly, true), walked: [vaultFolder] };
}

/** With --account: this build's contract keys copied from the compile, pinned, and the folders walked pruned; returns what it refused. */
async function contractKeys(run, prune) {
  const { RELEASED_VERSIONS: released, UNRELEASED_VERSION: unreleased } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'packages', 'identity', 'src', 'wallet', 'released-versions.ts')).href
  );
  const follows = (contract, compiledFolder) =>
    keysFollowTheCompile({ released, unreleased, contract, manifest: compiledManifestOf(REPO_ROOT, compiledFolder) });
  const account = await accountKeysCopied(run, follows);
  const vault = await vaultKeysCopied(run, follows);
  const { REGISTRY_CIRCUITS_THE_WALLET_PROVES: registryProved } = await fromTheWallet('account-circuits.ts');
  const { REGISTRY_KEYS_FOLDER: registryFolder } = await fromTheWallet('key-material.ts');
  const registry = await vendorRegistryKeys({
    repoRoot: REPO_ROOT,
    keysDir: KEYS_DIR,
    circuits: registryProved,
    folder: registryFolder,
    artefacts: run.artefacts,
    repin: run.repin,
    followsTheCompile: follows('registry', 'managed-registry')
  });
  const walked = [account.folder, ...vault.walked, ...(registry.walked ? [registryFolder] : [])];
  const expected = contractFilesServed({
    account: account.circuits,
    vaultProved: vault.vaultProved,
    vaultDeployed: vault.vaultAll,
    registry: registryProved,
    folders: { account: account.folder, vault: vault.vaultFolder, registry: registryFolder }
  })
    .map((f) => f.served)
    .filter((served) => walked.some((w) => served.startsWith(`${w}/`)));
  const pruned = pruneOrRefuse({
    keysDir: KEYS_DIR,
    artefacts: run.artefacts,
    folders: walked,
    expected,
    prune,
    graveyard: path.join(REPO_ROOT, '_to_delete'),
    stamp: new Date().toISOString().slice(0, 19).replaceAll(':', '')
  });
  return account.refused + vault.refused + registry.refused + pruned;
}

/** The parameter sizes to vendor: read off this build's compiled circuits and the ledger's, or the sizes --k asks for. */
async function parameterSizes(kArg) {
  /* The sizes are read off this build's compiled circuits and the ledger's, on the reader the service proves with. */
  const { everyCompiledCircuit, parametersNeeded } = await import(
    pathToFileURL(path.join(REPO_ROOT, 'src', 'server', 'proving-parameters-needed.ts')).href
  );
  const contracts = (c) => path.join(REPO_ROOT, CONTRACT_TABLE[c].compiled);
  const listed = everyCompiledCircuit({
    compiled: contracts('vault'),
    account: contracts('account'),
    params: KEYS_DIR
  });
  const { needs, unread } = await parametersNeeded(
    everyOtherCircuit({ listed, repoRoot: REPO_ROOT, keysDir: KEYS_DIR })
  );
  for (const why of unread) console.log(`  !! REFUSED the size of ${why}; no parameter is vendored for it.`);
  const { sizes, refusal } = sizesToVendor({
    needs: [...needs.keys()],
    asked: kArg ? kArg.split(',').map((s) => Number(s.trim())) : null
  });
  if (refusal !== null) console.log(`  !! REFUSED ${refusal}`);
  return { sizes, refused: unread.length + (refusal !== null ? 1 : 0) };
}

/** The network's circuit keys and shared parameters, downloaded, cross-checked and pinned; returns what it refused and downloaded. */
async function networkKeys(run, prune, kArg) {
  let refused = 0;
  let bytes = 0;
  const add = (got) => {
    refused += got.refused;
    bytes += got.bytes;
  };
  console.log('  Circuit key material (prover, verifier, IR per circuit):');
  for (const circuit of LEDGER_CIRCUITS) {
    for (const suffix of SUFFIXES) {
      const relPath = `${circuit}${suffix}`;
      add(await vendorOne(run, relPath, [], ledgerSourceOf(relPath)));
    }
  }
  const expected = LEDGER_CIRCUITS.flatMap((c) => SUFFIXES.map((suffix) => `${c}${suffix}`));
  const folders = ledgerFoldersOf({ keysDir: KEYS_DIR, artefacts: run.artefacts, circuits: LEDGER_CIRCUITS });
  refused += pruneOrRefuse({
    keysDir: KEYS_DIR,
    artefacts: run.artefacts,
    folders,
    expected,
    prune,
    graveyard: path.join(REPO_ROOT, '_to_delete'),
    stamp: new Date().toISOString().slice(0, 19).replaceAll(':', ''),
    command: 'npm run vendor-keys -- --prune'
  });
  const { sizes, refused: unsized } = await parameterSizes(kArg);
  refused += unsized;
  console.log('');
  console.log(`  Shared SRS parameters (sizes: ${sizes.map((k) => `2p${k}`).join(', ')}) —`);
  console.log('  each downloaded from BOTH hosts and required to match:');
  for (const k of sizes) add(await vendorOne(run, `bls_midnight_2p${k}`, [`${SRS}/midnight-srs-2p${k}`]));
  return { refused, bytes };
}

/** Writes the manifest of every pin this run holds. */
function writeManifest({ existing, repin, artefacts }, accountOnly) {
  const manifest = {
    version: 9,
    generatedAt: existing?.generatedAt && !repin ? existing.generatedAt : new Date().toISOString(),
    lastVendoredAt: new Date().toISOString(),
    sources: {
      ...existing?.sources,
      ...(accountOnly
        ? { account: 'contracts/managed', vault: 'contracts/managed-vault', registry: 'contracts/managed-registry' }
        : { circuits: [BUCKET, SRS], parameters: [BUCKET, SRS] })
    },
    artefacts
  };
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The run: the keys this build serves, vendored and pinned, and the process's exit code, 1 when anything was refused. */
async function main(args) {
  const repin = args.includes('--repin');
  const prune = args.includes('--prune');
  const kArg = args.includes('--k') ? args[args.indexOf('--k') + 1] : null;
  if (keysFolderOrRefuse({ keysDir: KEYS_DIR, repoRoot: REPO_ROOT }) !== 0) return 1;
  const existing = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, 'utf8')) : null;
  if (existing) {
    console.log(`  A manifest already exists (made ${existing.generatedAt}). Its pins are`);
    console.log('  DEFENDED: a source file that hashes differently is refused, not repinned, unless it is a key');
    console.log('  of the contracts version this build is and has not released.');
    console.log('');
  }
  const run = { existing, repin, artefacts: existing ? { ...existing.artefacts } : {} };
  const accountOnly = args.includes('--account');
  const { refused, bytes } = accountOnly
    ? { refused: await contractKeys(run, prune), bytes: 0 }
    : await networkKeys(run, prune, kArg);
  if (refused > 0) {
    console.log('');
    console.log(`  ${refused} artefact(s) REFUSED — read the lines above. The manifest was NOT`);
    console.log('  updated for them; everything accepted was written and pinned.');
  }
  writeManifest(run, accountOnly);
  console.log('');
  console.log(wroteLine({ repoRoot: REPO_ROOT, manifestPath: MANIFEST, pins: Object.keys(run.artefacts).length }));
  if (accountOnly) return refused > 0 ? 1 : 0;
  console.log(`  (${(bytes / 1024 / 1024).toFixed(2)} MB downloaded this run). The app now`);
  console.log('  serves and verifies key material from its own origin at /keys/ — the');
  console.log("  Foundation's bucket is never dialled by a page again.");
  console.log('');
  console.log("  A send needs ONE parameter size, not all of them. The wallet's own probe screen");
  console.log('  records which k a real send asks for (watch for "params k=" under THE');
  console.log('  MEASUREMENT);');
  console.log('  the production hosting decision should carry the circuits plus that k.');
  return refused > 0 ? 1 : 0;
}

if (ranDirectly(import.meta)) process.exit(await main(process.argv.slice(2)));
