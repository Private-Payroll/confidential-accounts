// Puts the keys the wallet proves with on the wallet's own address, each checked as it is read: the network's, fetched, or
// with --account this build's contracts', copied from their compile. --prune only sets old files aside. Usage: vendor-keys.mjs [--k 9,16] [--account] [--prune] [--missing]
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';

import { contractFilesServed, servedPathsOf, vendorContractKeys } from './vendor-contract-keys.mjs';
import {
  CONVERTER,
  CONVERTER_CIRCUITS,
  converterFiles,
  converterSource,
  vendorConverterKeys
} from './vendor-converter-keys.mjs';
import {
  everyOtherCircuit,
  networkFilesServed,
  sizesToVendor,
  vendorNetworkCircuits,
  vendorParameters
} from './vendor-network-keys.mjs';
import { KEYS_DIR, REPO_ROOT } from './vendor-places.mjs';
import { pruneOrRefuse } from './vendor-prune.mjs';

/** A TypeScript module of this repository, by its path from the root. */
const fromTheRepository = (at) => import(pathToFileURL(path.join(REPO_ROOT, at)).href);

/**
 * Deals with old files left in the folders a run filled: with `--prune` they are moved out, and without it the run is
 * refused and names them.
 */
const leftBehind = ({ keysDir, graveyard, folders, expected, prune, command, refused }) =>
  pruneOrRefuse({
    keysDir,
    folders,
    expected,
    prune,
    refused,
    graveyard,
    stamp: new Date().toISOString().slice(0, 19).replaceAll(':', ''),
    command: `${command} -- --prune`
  });

/** Every file of this build's contracts the wallet serves. */
async function contractFiles() {
  const circuits = await fromTheRepository('apps/wallet/src/chain/account-circuits.ts');
  const own = contractFilesServed({
    account: circuits.ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR,
    vaultProved: circuits.VAULT_CIRCUITS_THE_WALLET_PROVES,
    vaultDeployed: circuits.VAULT_CIRCUITS_THE_WALLET_DEPLOYS,
    registry: circuits.REGISTRY_CIRCUITS_THE_WALLET_PROVES
  });
  return [...own, ...converterFiles()];
}

/** The folders of the wallet's keys that a run with --account fills. */
const CONTRACT_FOLDERS = [...Object.keys(CONTRACT_TABLE), CONVERTER];

/** This build's contract keys, copied from each compile. @returns what was refused, and that with the old files */
async function contractKeys({ keysDir, graveyard }) {
  const { newestManifestOf } = await fromTheRepository('packages/identity/src/wallet/released-versions.ts');
  const files = await contractFiles();
  let refused = 0;
  for (const contract of Object.keys(CONTRACT_TABLE)) {
    refused += await vendorContractKeys({
      contract,
      compiled: CONTRACT_TABLE[contract].compiled,
      files: files.filter((f) => f.contract === contract),
      pinned: newestManifestOf(contract),
      repoRoot: REPO_ROOT,
      keysDir
    });
  }
  refused += await vendorConverterKeys({ keysDir });
  const all = leftBehind({
    keysDir,
    graveyard,
    folders: CONTRACT_FOLDERS,
    expected: servedPathsOf(files),
    prune: false,
    command: 'npm run vendor-keys:account',
    refused
  });
  return { refused, all };
}

/** The converter's circuits, whose sizes say which parameters its proofs need. */
const converterCircuits = () => {
  const converter = converterSource();
  if (converter === null) return [];
  return CONVERTER_CIRCUITS.map((circuit) => ({
    label: `${circuit} (${CONVERTER})`,
    ir: path.join(REPO_ROOT, converter.compiled, 'zkir', `${circuit}.bzkir`),
    kind: 'contract'
  }));
};

/** The parameter sizes to vendor: read off this build's compiled circuits and the ledger's, or the sizes --k asks for. */
async function parameterSizes(kArg, keysDir = KEYS_DIR) {
  const { everyCompiledCircuit, parametersNeeded } = await fromTheRepository('src/server/proving-parameters-needed.ts');
  const compiled = (contract) => path.join(REPO_ROOT, CONTRACT_TABLE[contract].compiled);
  const own = everyCompiledCircuit({ compiled: compiled('vault'), account: compiled('account') });
  const listed = [...own, ...converterCircuits()];
  const { needs, unread } = await parametersNeeded(everyOtherCircuit({ listed, repoRoot: REPO_ROOT, keysDir }));
  for (const why of unread) console.log(`  !! REFUSED the size of ${why}; no parameter is fetched for it.`);
  const { sizes, refusal } = sizesToVendor({
    needs: [...needs.keys()],
    asked: kArg ? kArg.split(',').map((s) => Number(s.trim())) : null
  });
  if (refusal === null) return { sizes, refused: unread.length };
  console.log(`  !! REFUSED ${refusal}`);
  return { sizes: [], refused: unread.length + 1 };
}

/**
 * Fetches the network's circuits, and the public parameters this build's circuits need. Returns the same as
 * `contractKeys`.
 */
async function networkKeys(kArg, { keysDir, graveyard }) {
  const circuits = await vendorNetworkCircuits({ into: keysDir });
  const { sizes, refused } = await parameterSizes(kArg, keysDir);
  const failed = circuits + refused + (await vendorParameters({ sizes, into: keysDir }));
  const all = leftBehind({
    keysDir,
    graveyard,
    folders: ['zswap', 'dust'],
    expected: networkFilesServed,
    prune: false,
    command: 'npm run vendor-keys',
    refused: failed
  });
  return { refused: failed, all };
}

/**
 * The `--prune` run: moves old files out and does nothing else. Nothing is moved while a file the wallet needs is
 * missing.
 */
async function setAside(account, { keysDir, graveyard, sizesOf }) {
  const expected = account ? servedPathsOf(await contractFiles()) : networkFilesServed;
  const lacking = await missingKeys(keysDir, account ? async () => ({ sizes: [] }) : sizesOf);
  const said = missingKeysSaid(account ? { ...lacking, network: [] } : { ...lacking, contract: [] });
  if (said.length > 0) {
    for (const line of said) console.log(line);
    console.log('  Nothing was moved, fetched or copied.');
    return 1;
  }
  const folders = account ? CONTRACT_FOLDERS : ['zswap', 'dust'];
  const command = account ? 'npm run vendor-keys:account' : 'npm run vendor-keys';
  leftBehind({ keysDir, graveyard, folders, expected, prune: true, command, refused: 0 });
  console.log('  Nothing was fetched or copied.');
  return 0;
}

/** The files the lists above name that `keysDir` lacks. The parameters are asked for once the network's circuits are
 * there, because their sizes are read off them. */
export async function missingKeys(keysDir = KEYS_DIR, sizesOf = () => parameterSizes(null, keysDir)) {
  const absent = (file) => !existsSync(path.join(keysDir, file));
  const contract = servedPathsOf(await contractFiles()).filter(absent);
  const network = networkFilesServed.filter(absent);
  if (network.length > 0) return { network, contract };
  const { sizes } = await sizesOf();
  return { network: sizes.map((k) => `bls_midnight_2p${k}`).filter(absent), contract };
}

/** What is said of a keys folder that lacks files, with the command that puts each kind there; nothing when it lacks none. */
export function missingKeysSaid({ network, contract }) {
  const lacks = (files, what, door) =>
    files.length === 0
      ? []
      : [`  The wallet's keys folder lacks ${files.length} of ${what}, ${files[0]} first: run ${door}`];
  return [
    ...lacks(network, "the network's files", 'npm run vendor-keys'),
    ...lacks(contract, "this build's contract files", 'npm run vendor-keys:account')
  ];
}

/** The run, and the process's exit code: 1 when anything was refused. */
export async function vendorKeys(args, at = {}) {
  const keysDir = at.keysDir ?? KEYS_DIR;
  const places = { graveyard: path.join(keysDir, 'set-aside'), ...at, keysDir };
  if (args.includes('--missing')) {
    const said = missingKeysSaid(await missingKeys());
    for (const line of said) console.log(line);
    return said.length > 0 ? 1 : 0;
  }
  const account = args.includes('--account');
  if (args.includes('--prune')) return setAside(account, places);
  const kArg = args.includes('--k') ? args[args.indexOf('--k') + 1] : null;
  const { refused, all } = account ? await contractKeys(places) : await networkKeys(kArg, places);
  const into = path.relative(REPO_ROOT, KEYS_DIR);
  const old = all > refused ? ' The old files counted above are still there too.' : '';
  console.log(
    refused > 0
      ? `\n  ${refused} REFUSED: read the lines above. Every file not refused is in ${into}.`
      : `\n  Every key file this run covers is in ${into}, checked.${old}`
  );
  return all > 0 ? 1 : 0;
}

if (import.meta.main) process.exit(await vendorKeys(process.argv.slice(2)));
