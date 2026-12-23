#!/usr/bin/env node
/** The contracts' version: a fingerprint of their code and the pinned compiler, so a compile records what it built from.
 * Commands, after an optional --root <folder>: none, --record, --current, --keyed, --since, --record-shipped. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { codeOf, CONTRACT_TABLE, CONTRACTS, contractSources, WITNESSES } from 'vaults-contracts/contract-sources';

export { codeOf };

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PARTS = { ...CONTRACTS, witnesses: WITNESSES };
/** Which parts each compiled folder is built from, read off the contract table. */
export const FOR_DIR = Object.fromEntries(Object.values(CONTRACT_TABLE).map((c) => [c.compiled, c.builtFrom]));
/** The parts compiled into circuits and keys: every contract and the compiler; a witness-only change rebuilds nothing. */
export const COMPILED = new Set([...Object.keys(CONTRACT_TABLE), 'compiler']);

const short = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** One file's code fingerprint. */
export const codeHash = (path) => short(codeOf(readFileSync(path, 'utf8')));

/** The files one part is compiled from: a contract's main file and what it brings in; a witnesses file alone. */
export const filesOf = (root, rel) => (rel.endsWith('.compact') ? contractSources(root, rel) : [rel]);

/** One part's fingerprint over all its files: each file after the first adds its path, so a helper moved between
 * files is a new version, and a part of one file keeps that file's fingerprint. */
export function partHash(root, rel) {
  const [first, ...more] = filesOf(root, rel);
  const code = [
    codeOf(readFileSync(join(root, first), 'utf8')),
    ...more.map((f) => `${f} ${codeOf(readFileSync(join(root, f), 'utf8'))}`)
  ];
  return short(code.join(' '));
}

const PIN = '.github/checks/toolchain.mjs';
const load = createRequire(import.meta.url);

/**
 * The compiler the copy of the repository at `root` pins, read from its own pin file.
 * @throws {Error} when that file exports no compiler, so no version can say which compiler built it
 */
export function compilerPin(root) {
  const pin = load(join(root, PIN)).COMPACTC_REPORTS;
  if (typeof pin !== 'string' || pin === '') throw new Error(`${join(root, PIN)} exports no COMPACTC_REPORTS`);
  return pin;
}

export function parts(root = ROOT) {
  const p = {};
  for (const [k, v] of Object.entries(PARTS)) p[k] = partHash(root, v);
  p.compiler = short(compilerPin(root));
  return p;
}

export const version = (p) =>
  short(
    JSON.stringify(
      Object.keys(p)
        .sort()
        .map((k) => [k, p[k]])
    )
  );

/** Whether `dir` holds a whole build with keys made from this code: each circuit its module pins has both keys. */
export function keyedCurrent(root, dir) {
  if (current(root, dir) !== 0 || current(root, dir, '.keys-version') !== 0) return false;
  const module = join(root, dir, 'contract/index.js');
  if (!existsSync(module)) return false;
  const pins = /^export const expectedVk = \{([^}]*)\}/m.exec(readFileSync(module, 'utf8'))?.[1] ?? '';
  const circuits = [...pins.matchAll(/([\w$]+)['"]?\s*:/g)].map((found) => found[1]);
  const held = (name) => ['prover', 'verifier'].every((kind) => existsSync(join(root, dir, 'keys', `${name}.${kind}`)));
  return circuits.length > 0 && circuits.every(held);
}

const changed = (old, now) =>
  Object.keys(now)
    .sort()
    .filter((k) => old[k] !== now[k]);

/**
 * 0 when the compiled folder `dir` (or its keys, with `.keys-version`) was built from this code by
 * this compiler; 1 when not; 2 when it holds no record.
 */
export function current(root, dir, rec = '.version') {
  const f = join(root, dir, rec);
  if (!existsSync(f)) return 2;
  const old = JSON.parse(readFileSync(f, 'utf8')).parts ?? {};
  const mine = new Set(FOR_DIR[dir.replace(/\/$/, '')] ?? []);
  const need = changed(old, parts(root)).filter((k) => COMPILED.has(k) && (k === 'compiler' || mine.has(k)));
  return need.length ? 1 : 0;
}

function main(args) {
  const root = args[0] === '--root' ? args[1] : ROOT;
  const a = args[0] === '--root' ? args.slice(2) : args;
  const p = parts(root);
  const v = version(p);
  if (a.length === 0) {
    for (const [k, h] of Object.entries(p)) console.log(`  ${k.padEnd(10)} ${h}`);
    console.log(`  version    ${v}`);
    return 0;
  }
  const [flag, arg, rec] = a;
  if (flag === '--record') {
    const d = arg.replace(/\/$/, '');
    // Each file's own fingerprint, by path, so the freshness check can name the file that changed.
    const files = (FOR_DIR[d] ?? []).flatMap((k) => filesOf(root, PARTS[k]));
    const sources = Object.fromEntries(files.map((f) => [f, codeHash(join(root, f))]));
    writeFileSync(join(root, d, '.version'), JSON.stringify({ version: v, parts: p, sources }, null, 1) + '\n');
    return 0;
  }
  if (flag === '--record-shipped' && arg) {
    writeFileSync(join(root, arg), JSON.stringify({ version: v, parts: p }, null, 1) + '\n');
    return 0;
  }
  if (flag === '--current') return current(root, arg, rec);
  if (flag === '--keyed') return keyedCurrent(root, arg) ? 0 : 1;
  if (flag === '--since') {
    const f = join(root, arg);
    if (!existsSync(f)) {
      console.log(`  no recorded version at ${arg}`);
      return 2;
    }
    const rec0 = JSON.parse(readFileSync(f, 'utf8'));
    const ch = changed(rec0.parts ?? {}, p);
    if (ch.length === 0) {
      console.log(`  contract version ${v}: unchanged`);
      return 0;
    }
    const comp = ch.filter((k) => COMPILED.has(k));
    console.log(`  CONTRACT VERSION CHANGED: ${rec0.version} -> ${v} (code changed in: ${ch.join(', ')})`);
    console.log(
      comp.length
        ? '  the compiled contracts and their keys must be rebuilt'
        : '  the witnesses changed: no compile or key build is needed'
    );
    return comp.length ? 3 : 4;
  }
  console.log(
    'usage: node scripts/contract-version.mjs [--record <dir> | --current <dir> [record] | --keyed <dir> | --since <file> | --record-shipped <file>]'
  );
  return 2;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
