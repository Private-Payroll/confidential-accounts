// This build's contract keys the wallet serves, copied from each compile into the folder the wallet reads that contract from.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { assertManifestHash, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME } from '@midnightntwrk/midnight-js-utils';

/** Each file a circuit is proved with: where the compile writes it, and how Midnight.js reads it. */
const PROVED = [
  ['keys', 'prover', 'getProverKey'],
  ['keys', 'verifier', 'getVerifierKey'],
  ['zkir', 'bzkir', 'getZKIR']
];
const VERIFIER_ALONE = PROVED.filter(([, kind]) => kind === 'verifier');

const filesOf = (contract, circuits, kinds) =>
  circuits.flatMap((circuit) =>
    kinds.map(([dir, kind, read]) => ({ contract, circuit, read, file: `${dir}/${circuit}.${kind}` }))
  );

/** The manifest a compile certifies its files in, served whole beside them. */
const MANIFEST = `${ZK_MANIFEST_DIR}/${ZK_MANIFEST_FILE_NAME}`;

/**
 * Every file of this build's contracts the wallet serves, by contract and by its path in that contract's folder: the
 * circuits it proves whole, the token converter's among them, and the verifier key alone of each vault circuit it only deploys.
 */
export const contractFilesServed = ({ account, vaultProved, vaultDeployed, registry, converter = [] }) => [
  ...filesOf('account', account, PROVED),
  ...filesOf('vault', vaultProved, PROVED),
  ...filesOf(
    'vault',
    vaultDeployed.filter((c) => !vaultProved.includes(c)),
    VERIFIER_ALONE
  ),
  ...filesOf('registry', registry, PROVED),
  ...filesOf('converter', converter, PROVED)
];

/** Where each of those files is served, with each contract's manifest, under the wallet's keys folder. */
export const servedPathsOf = (files) => [
  ...new Set(files.flatMap(({ contract, file }) => [`${contract}/${MANIFEST}`, `${contract}/${file}`]))
];

/**
 * Copies one contract's files from its compile, each read and checked by Midnight.js against the manifest this build
 * pins. A file that is not that compile's is refused by name and not written; a compile that is not this build's gives none.
 * @param compiled the folder the contract's compile wrote, from the repository's root
 * @param builtBy the command that brings the right compile, for whoever has another
 * @returns how many files were refused
 */
export async function vendorContractKeys({
  contract,
  compiled,
  files,
  pinned,
  repoRoot,
  keysDir,
  builtBy = '`npm run compact` and `npm run compact:vault -- --full` build it.',
  log = console.log
}) {
  const from = path.join(repoRoot, compiled);
  const write = (file, bytes) => {
    const target = path.join(keysDir, contract, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes);
  };
  const refuse = (file, e) => log(`  !! REFUSED ${contract}/${file}: ${e?.message ?? e}`);
  try {
    if (pinned === undefined) throw new Error('this build pins no manifest for this contract.');
    const manifest = readFileSync(path.join(from, MANIFEST));
    assertManifestHash(manifest, pinned);
    write(MANIFEST, manifest);
  } catch (e) {
    refuse(MANIFEST, e);
    log(`     ${compiled} is not the compile this build was made with, so none of its keys were copied.`);
    log(`     ${builtBy}`);
    return 1;
  }
  const built = new NodeZkConfigProvider(from, { verify: 'require', expectedManifestHash: pinned });
  let refused = 0;
  for (const { circuit, read, file } of files) {
    try {
      const bytes = await built[read](circuit);
      write(file, bytes);
      log(`  ${`${contract}/${file}`.padEnd(48)} ${String(bytes.length).padStart(10)} bytes`);
    } catch (e) {
      refuse(file, e);
      refused += 1;
    }
  }
  return refused;
}
