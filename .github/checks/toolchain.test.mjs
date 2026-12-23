/** What holds the compiler and proof server pins in `toolchain.mjs`, each decidable without fetching anything. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  COMPACT_LANGUAGE_VERSION,
  COMPACTC_REPORTS,
  COMPACTC_SHA256,
  COMPACTC_VERSION,
  digestProblem,
  installDir,
  PROOF_SERVER_IMAGE,
  releaseAsset,
  releaseUrl,
  targetFor,
  versionProblem
} from './toolchain.mjs';

/** A version that is not the pin, made from it so no release number is typed here. */
const other = (version) => version.replace(/\d+$/, (n) => String(Number(n) + 1));

const MACHINES = [
  ['linux', 'x64'],
  ['linux', 'arm64'],
  ['darwin', 'x64'],
  ['darwin', 'arm64']
];

test('THE POSITIVE CONTROL: the machine the checks run on has a published compiler', () => {
  // RED WHEN: every machine is refused, which would satisfy every other test here.
  assert.equal(releaseAsset('linux', 'x64'), `compactc_v${COMPACTC_VERSION}_x86_64-unknown-linux-musl.zip`);
  assert.equal(releaseAsset('darwin', 'arm64'), `compactc_v${COMPACTC_VERSION}_aarch64-darwin.zip`);
});

test('every machine this is written for names a distinct release target', () => {
  const seen = new Set();
  for (const [platform, arch] of MACHINES) {
    const target = targetFor(platform, arch);
    assert.ok(target.length > 0, `${platform}/${arch} named nothing`);
    assert.ok(!seen.has(target), `${platform}/${arch} names the same target as another machine: ${target}`);
    seen.add(target);
  }
  assert.equal(seen.size, 4);
});

test('a machine with no published compiler is refused, and told the way through', () => {
  assert.throws(() => releaseAsset('win32', 'x64'), /COMPACT_HOME/);
});

test('the download URL is the pinned release and carries the asset unchanged', () => {
  const asset = releaseAsset('linux', 'x64');
  const url = releaseUrl(asset);
  assert.ok(url.startsWith('https://'), `a compiler is fetched over a protected connection: ${url}`);
  assert.ok(url.endsWith(`/${asset}`), `the URL does not end in the asset it names: ${url}`);
  assert.ok(url.includes(`compactc-v${COMPACTC_VERSION}`), `the URL is not the pinned release: ${url}`);
});

test('the version is in the path a compiler is unpacked to, so two cannot be confused', () => {
  const dir = installDir('/somewhere', 'linux', 'x64');
  assert.ok(dir.startsWith('/somewhere/'), `unpacked outside the directory it was given: ${dir}`);
  assert.ok(dir.includes(COMPACTC_VERSION), `the version is not in the path: ${dir}`);
  assert.notEqual(installDir('/somewhere', 'linux', 'x64'), installDir('/somewhere', 'darwin', 'arm64'));
});

test('the version a compiler reports is what is checked, and a wrong one is refused', () => {
  assert.equal(versionProblem(COMPACTC_REPORTS, COMPACT_LANGUAGE_VERSION), null);
  assert.equal(versionProblem(`compactc version ${COMPACTC_REPORTS}\n`, `${COMPACT_LANGUAGE_VERSION}\n`), null);
  const wrong = other(COMPACTC_REPORTS);
  const problem = versionProblem(wrong, COMPACT_LANGUAGE_VERSION);
  assert.equal(typeof problem, 'string');
  assert.ok(problem.includes(wrong), `the refusal did not say what it found: ${problem}`);
  assert.ok(problem.includes('COMPACT_HOME'), `the refusal did not say what resolves it: ${problem}`);
});

test('a compiler that says nothing at all is refused rather than accepted', () => {
  // RED WHEN: a launcher that runs and prints nothing is read as the pinned compiler.
  for (const silence of ['', '   ', undefined, null]) {
    assert.equal(
      typeof versionProblem(silence, COMPACT_LANGUAGE_VERSION),
      'string',
      `silence of ${JSON.stringify(silence)} was accepted`
    );
  }
});

test('the language a compiler speaks is checked against the one every contract names', () => {
  // RED WHEN: a compiler speaking another language passes, so every contract's pragma is refused at its compile.
  for (const wrong of [other(COMPACT_LANGUAGE_VERSION), '', undefined]) {
    assert.equal(
      versionProblem(COMPACTC_REPORTS, wrong),
      `the contracts are written in Compact language ${COMPACT_LANGUAGE_VERSION} and the compiler speaks ` +
        `"${String(wrong ?? '').trim()}", so it refuses every contract's pragma.`
    );
  }
});

test('the fetch refuses a compiler of the pinned version that speaks another language', () => {
  // RED WHEN: the fetch checks only the version, so a compiler refusing every contract's pragma is handed on.
  const home = mkdtempSync(join(tmpdir(), 'compactc-'));
  const language = other(COMPACT_LANGUAGE_VERSION);
  const answers = `if [ "$1" = --language-version ]; then echo ${language}; else echo ${COMPACTC_REPORTS}; fi`;
  writeFileSync(join(home, 'compactc'), `#!/bin/sh\n${answers}\n`);
  chmodSync(join(home, 'compactc'), 0o755);
  const fetch = fileURLToPath(new URL('./fetch-compiler.mjs', import.meta.url));
  let refused = '';
  try {
    execFileSync(process.execPath, [fetch], { env: { ...process.env, COMPACT_HOME: home }, stdio: 'pipe' });
  } catch (error) {
    refused = String(error.stderr);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  assert.equal(refused.trim(), `COMPACT_HOME names ${home}, and ${versionProblem(COMPACTC_REPORTS, language)}`);
});

test('a download that is not the pinned one is refused before anything is unpacked', () => {
  // RED WHEN: the fetch unpacks, and so later runs, a file whose digest is not the pinned one.
  const home = mkdtempSync(join(tmpdir(), 'compactc-'));
  const stand = 'globalThis.fetch = async () => new Response("not the compiler");';
  const fetch = fileURLToPath(new URL('./fetch-compiler.mjs', import.meta.url));
  const env = { ...process.env, HOME: home, COMPACT_HOME: '' };
  let refused = '';
  try {
    execFileSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stand)}`, fetch], {
      env,
      stdio: 'pipe'
    });
  } catch (error) {
    refused = String(error.stderr);
  }
  const unpacked = existsSync(installDir(home, process.platform, process.arch));
  rmSync(home, { recursive: true, force: true });
  assert.match(refused, /not the pinned compiler/);
  assert.equal(unpacked, false);
});

test('every machine a compiler is published for has its digest pinned, and only that digest passes', () => {
  // RED WHEN: a machine has no pin, or two machines share one.
  const digests = Object.values(COMPACTC_SHA256);
  for (const [platform, arch] of MACHINES) {
    const pinned = COMPACTC_SHA256[targetFor(platform, arch)];
    assert.match(pinned, /^[0-9a-f]{64}$/);
    assert.equal(digestProblem(pinned, platform, arch), null);
    assert.notEqual(digestProblem(pinned.replace(/.$/, pinned.endsWith('0') ? '1' : '0'), platform, arch), null);
  }
  assert.equal(new Set(digests).size, MACHINES.length);
});

test("the proof server image is one exact release of Midnight's image, never a moving or candidate tag", () => {
  // RED WHEN: a door starts "latest" or a release candidate, and two machines run different provers under one pin.
  assert.match(PROOF_SERVER_IMAGE, /^midnightntwrk\/proof-server:\d+\.\d+\.\d+$/);
});

test('the compiler and its language are pinned to exact releases, and the binary reports the same one', () => {
  // RED WHEN: a range or a candidate is pinned, so the fetched compiler and the one checked after it can differ.
  assert.match(COMPACTC_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(COMPACT_LANGUAGE_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(COMPACTC_REPORTS, COMPACTC_VERSION);
});
