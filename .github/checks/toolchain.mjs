/**
 * The Compact compiler this repository is written against, where to get it, and the proof server that goes with it.
 * A contract built by another compiler expects another runtime, and the chain only says so at a deploy.
 */

/** The pinned release. */
export const COMPACTC_VERSION = '0.37.0';

/** What the compiler reports when asked: the release without any candidate suffix. */
export const COMPACTC_REPORTS = COMPACTC_VERSION.replace(/-.*$/, '');

/** The Compact language the pinned compiler accepts, which every contract's `pragma language_version` names exactly. */
export const COMPACT_LANGUAGE_VERSION = '0.29.0';

/**
 * The proof server image every script and door starts, built from the same ledger release as the compiler's keys.
 * It proves with the ZKIR the compiler builds circuit keys with; the prove-every-circuit check confirms they agree.
 */
export const PROOF_SERVER_IMAGE = 'midnightntwrk/proof-server:9.0.2';

const RELEASE = 'https://github.com/LFDT-Minokawa/compact/releases/download';

/** The machine names the release uses, keyed the way Node names the same thing. */
const TARGETS = {
  'darwin/arm64': 'aarch64-darwin',
  'darwin/x64': 'x86_64-darwin',
  'linux/arm64': 'aarch64-unknown-linux-musl',
  'linux/x64': 'x86_64-unknown-linux-musl'
};

/**
 * The release target for a machine.
 * @param {string} platform @param {string} arch as Node names them
 * @returns {string} @throws {Error} when no compiler is published for that machine, naming the way through
 */
export function targetFor(platform, arch) {
  const target = TARGETS[`${platform}/${arch}`];
  if (target === undefined) {
    throw new Error(
      `no Compact compiler ${COMPACTC_VERSION} is published for ${platform}/${arch}. ` +
        'Install a compiler of that version by hand and point COMPACT_HOME at the directory holding it; ' +
        'every build step here reads that variable first.'
    );
  }
  return target;
}

/**
 * The asset that target is published as.
 * @param {string} platform @param {string} arch @returns {string}
 */
export function releaseAsset(platform, arch) {
  return `compactc_v${COMPACTC_VERSION}_${targetFor(platform, arch)}.zip`;
}

/**
 * Where that asset is published.
 * @param {string} asset @returns {string}
 */
export function releaseUrl(asset) {
  return `${RELEASE}/compactc-v${COMPACTC_VERSION}/${asset}`;
}

/**
 * Where a fetched compiler is unpacked, laid out as the Compact devtools lay it out, the version in the path.
 * @param {string} home @param {string} platform @param {string} arch @returns {string}
 */
export function installDir(home, platform, arch) {
  return `${home}/.compact/versions/${COMPACTC_VERSION}/${targetFor(platform, arch)}`;
}

/**
 * What is wrong with a compiler's version (a build may add words about itself) or the language every pragma names.
 * @param {unknown} reported `compactc --version` @param {unknown} language `--language-version` @returns {string | null}
 */
export function versionProblem(reported, language) {
  if (typeof reported !== 'string' || reported.trim() === '') {
    return 'the compiler did not say which version it is, so it cannot be the pinned one';
  }
  if (!reported.includes(COMPACTC_REPORTS)) {
    return (
      `this repository is written against Compact compiler ${COMPACTC_VERSION} and found "${reported.trim()}". ` +
      'A contract built by another compiler expects another runtime, and nothing says so until it is deployed. ' +
      'Remove the fetched compiler and fetch it again, or point COMPACT_HOME at one of the pinned version.'
    );
  }
  if (typeof language !== 'string' || language.trim() !== COMPACT_LANGUAGE_VERSION) {
    return (
      `the contracts are written in Compact language ${COMPACT_LANGUAGE_VERSION} and the compiler speaks ` +
      `"${String(language ?? '').trim()}", so it refuses every contract's pragma.`
    );
  }
  return null;
}
