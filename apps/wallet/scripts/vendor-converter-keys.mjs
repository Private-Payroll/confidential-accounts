// Copies the token converter's keys for whoever serves them: the wallet, or the converter's page. The keys come
// ready-made in the converter library's package, not from a compile in this repository.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { NETWORK } from 'midnight-identity/network';
import { converterOn, RELEASED_CONVERTERS } from 'native-token-converter';

import { contractFilesServed, vendorContractKeys } from './vendor-contract-keys.mjs';
import { REPO_ROOT } from './vendor-places.mjs';

/** The folder that they are served from, under the keys of whoever serves them. */
export const CONVERTER = 'converter';

/** The circuits a wallet calls: one each way. */
export const CONVERTER_CIRCUITS = ['wrap', 'redeem'];

/**
 * Where the files of the converter on this network lie, from the repository's root, and the hash its library pins
 * for their manifest; null on a network that has no converter.
 */
export function converterSource(network = NETWORK) {
  if (!RELEASED_CONVERTERS.some(({ networks }) => networks.includes(network))) return null;
  const { address, manifestHash } = converterOn(network);
  const deploy = fileURLToPath(import.meta.resolve(`native-token-converter/converter/${address}/deploy`));
  return { compiled: path.relative(REPO_ROOT, path.dirname(deploy)), pinned: manifestHash };
}

/** Every file the converter's calls are proved with; none on a network that has no converter. */
export const converterFiles = (network = NETWORK) =>
  contractFilesServed({
    account: [],
    vaultProved: [],
    vaultDeployed: [],
    registry: [],
    converter: converterSource(network) === null ? [] : CONVERTER_CIRCUITS
  });

/**
 * Copies those files from the package into `keysDir`, each checked against the manifest the converter's library pins.
 * @returns how many files were refused
 */
export async function vendorConverterKeys({
  keysDir,
  network = NETWORK,
  source = converterSource(network),
  log = console.log
}) {
  if (source === null) return 0;
  return vendorContractKeys({
    ...source,
    contract: CONVERTER,
    files: converterFiles(network),
    repoRoot: REPO_ROOT,
    keysDir,
    builtBy: 'It comes with the package native-token-converter: `npm ci` installs it.',
    log
  });
}
