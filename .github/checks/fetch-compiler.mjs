/**
 * Fetches the pinned Compact compiler unless a working one of that version and language is already here, printing
 * only `COMPACT_HOME=<dir>` on standard output, for a workflow's variables or `export $(node <this file>)`.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { COMPACTC_VERSION, digestProblem, installDir, releaseAsset, releaseUrl, versionProblem } from './toolchain.mjs';

const say = (line) => process.stderr.write(`${line}\n`);

const refuse = (line) => {
  process.stderr.write(`\n  ${line}\n\n`);
  process.exit(1);
};

/**
 * What a candidate compiler answers to one question, run rather than trusted by its path, which may not resolve.
 * @param {string} candidate @param {string} flag @returns {string | null} null when it is missing or does not run
 */
function reports(candidate, flag = '--version') {
  if (!existsSync(candidate)) {
    return null;
  }
  try {
    return execFileSync(candidate, [flag], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** A directory's compiler and what is wrong with it, asking it each question once. @param {string} dir */
const compilerAt = (dir) => {
  const reported = reports(join(dir, 'compactc'));
  return { reported, problem: versionProblem(reported, reports(join(dir, 'compactc'), '--language-version')) };
};

/** A directory already holding a working compiler of the pinned version and language, or null. */
const alreadyHere = (dir) => {
  const { reported, problem } = compilerAt(dir);
  return problem === null ? reported : null;
};

const given = process.env.COMPACT_HOME;
if (given !== undefined && given !== '') {
  const reported = alreadyHere(given);
  if (reported === null) {
    refuse(`COMPACT_HOME names ${given}, and ${compilerAt(given).problem}`);
  }
  say(`  the compiler named by COMPACT_HOME is the pinned one: ${reported.trim()}`);
  process.stdout.write(`COMPACT_HOME=${given}\n`);
  process.exit(0);
}

const dir = installDir(homedir(), process.platform, process.arch);

const reused = alreadyHere(dir);
if (reused !== null) {
  say(`  reusing the compiler already unpacked here: ${reused.trim()}`);
  process.stdout.write(`COMPACT_HOME=${dir}\n`);
  process.exit(0);
}

const asset = releaseAsset(process.platform, process.arch);
const url = releaseUrl(asset);
say(`  fetching Compact compiler ${COMPACTC_VERSION}`);
say(`    ${url}`);

const response = await fetch(url, { redirect: 'follow' });
if (!response.ok) {
  refuse(
    `the pinned compiler could not be downloaded: the release answered ${response.status}. ` +
      'Fetch the asset above by hand, unpack it anywhere, and point COMPACT_HOME at the directory holding compactc.'
  );
}
const bytes = Buffer.from(await response.arrayBuffer());

const digest = createHash('sha256').update(bytes).digest('hex');
say(`    ${bytes.length} bytes, sha256 ${digest}`);
const differs = digestProblem(digest, process.platform, process.arch);
if (differs !== null) {
  refuse(differs);
}

const scratch = join(tmpdir(), `compactc-${process.pid}`);
mkdirSync(scratch, { recursive: true });
const archive = join(scratch, asset);
writeFileSync(archive, bytes);

mkdirSync(dir, { recursive: true });
try {
  execFileSync('unzip', ['-oq', archive, '-d', dir], { stdio: ['ignore', 'ignore', 'pipe'] });
} catch (error) {
  refuse(
    `the downloaded compiler could not be unpacked: ${error instanceof Error ? error.message : String(error)}. ` +
      'This needs `unzip`, which is on the machines this is written for; install it, or unpack the asset by hand ' +
      'and point COMPACT_HOME at the directory holding compactc.'
  );
}

// The archive sometimes carries a folder of its own; flattened, so COMPACT_HOME holds the compiler itself.
if (!existsSync(join(dir, 'compactc'))) {
  const inner = readdirSync(dir).find((name) => {
    const at = join(dir, name);
    return statSync(at).isDirectory() && existsSync(join(at, 'compactc'));
  });
  if (inner !== undefined) {
    say(`    flattening ${inner}`);
    for (const name of readdirSync(join(dir, inner))) {
      writeFileSync(join(dir, name), readFileSync(join(dir, inner, name)));
    }
  }
}

// The archive ships everything read-only, and a later fetch must be able to rewrite it.
for (const name of readdirSync(dir)) {
  try {
    chmodSync(join(dir, name), 0o755);
  } catch {
    // A directory left behind by the flatten above. Nothing runs from it.
  }
}

const { reported, problem } = compilerAt(dir);
if (reported === null) {
  refuse(
    `the compiler was unpacked into ${dir} and did not run. ` +
      'Remove that directory and try again, or unpack the asset by hand and point COMPACT_HOME at it.'
  );
}
if (problem !== null) {
  refuse(problem);
}

say(`  ${reported.trim()}`);
process.stdout.write(`COMPACT_HOME=${dir}\n`);
