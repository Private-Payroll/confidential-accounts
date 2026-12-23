#!/usr/bin/env node
/** The files a contract is compiled from, read off its own source; an import this does not walk is refused at its line.
 * node contracts/contract-sources.mjs [--root <folder>] <main.compact> | --table | --built-from <contract> | --built-on <contract> */
import { existsSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import contracts from './contract-table.json' with { type: 'json' };

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** A path of the table, which is from this package's folder, from the repository's root. */
const fromRoot = (path) => (typeof path === 'string' && path !== '' ? `contracts/${path}` : path);

/** Every contract, one row each, in compile order, its paths from the repository's root: `name` the type its generated module
 * declares, `builtFrom` what its compiled copy depends on, `links` the modules it imports, each compiled before it. */
export const CONTRACT_TABLE = Object.fromEntries(
  Object.entries(contracts).map(([key, row]) => [
    key,
    { ...row, source: fromRoot(row?.source), compiled: fromRoot(row?.compiled) }
  ])
);

/** The witnesses' file: a part a contract's compiled copy can be built from besides the contracts. */
export const WITNESSES = fromRoot('src/witnesses.ts');

/** Every way a table is malformed, each named by its row; empty when the table is sound. */
export function tableRefusals(table) {
  const out = [];
  const rows = Object.entries(table);
  const order = rows.map(([k]) => k);
  for (const [i, [k, c]] of rows.entries()) {
    const row = c ?? {};
    for (const f of ['source', 'compiled', 'name']) {
      if (typeof row[f] !== 'string' || row[f] === '') out.push(`${k}: ${f} is missing or empty`);
    }
    if (!Array.isArray(row.builtFrom)) out.push(`${k}: builtFrom is missing`);
    else {
      if (!row.builtFrom.includes(k)) out.push(`${k}: builtFrom leaves out the contract itself`);
      for (const p of row.builtFrom)
        if (p !== 'witnesses' && !order.includes(p)) out.push(`${k}: builtFrom names ${p}, which is no row`);
    }
    if (row.links === null || typeof row.links !== 'object' || Array.isArray(row.links))
      out.push(`${k}: links is missing`);
    else {
      for (const [f, to] of Object.entries(row.links)) {
        if (!order.slice(0, i).includes(to))
          out.push(`${k}: links ${f} to ${to}, which is not a row compiled before it`);
      }
    }
  }
  for (const f of ['source', 'compiled']) {
    const seen = rows.map(([, c]) => c?.[f]).filter((v) => typeof v === 'string');
    for (const v of new Set(seen))
      if (seen.filter((x) => x === v).length > 1) out.push(`${f} ${v} is held by two rows`);
  }
  return out;
}

const refused = tableRefusals(CONTRACT_TABLE);
if (refused.length > 0) throw new Error(`the contract table is malformed:\n  ${refused.join('\n  ')}`);

/** Each contract by its main file. */
export const CONTRACTS = Object.fromEntries(Object.entries(CONTRACT_TABLE).map(([k, c]) => [k, c.source]));

/** Each contract by the folder its compile writes. */
export const COMPILED_INTO = Object.fromEntries(Object.entries(CONTRACT_TABLE).map(([k, c]) => [k, c.compiled]));

/** The code with comments and spacing taken out. Strings are kept whole, so a // inside one stays. */
export function codeOf(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (text.startsWith('//', i)) {
      const j = text.indexOf('\n', i);
      i = j < 0 ? text.length : j;
    } else if (text.startsWith('/*', i)) {
      const j = text.indexOf('*/', i + 2);
      i = j < 0 ? text.length : j + 2;
      out += ' ';
    } else {
      out += c;
      i += 1;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Comments, and strings too when `strings` is set (quotes included), blanked to spaces; offsets and lines kept. */
export function blank(src, strings) {
  const out = src.split('');
  const wipe = (from, to) => {
    for (let k = from; k < to && k < out.length; k += 1) if (out[k] !== '\n') out[k] = ' ';
  };
  for (let i = 0; i < src.length;) {
    if (src.startsWith('/*', i)) {
      const e = src.indexOf('*/', i + 2);
      const end = e < 0 ? src.length : e + 2;
      wipe(i, end);
      i = end;
    } else if (src.startsWith('//', i)) {
      const e = src.indexOf('\n', i);
      const end = e < 0 ? src.length : e;
      wipe(i, end);
      i = end;
    } else if (src[i] === '"' || src[i] === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== src[i]) j += src[j] === '\\' ? 2 : 1;
      if (strings) wipe(i, Math.min(j + 1, src.length));
      i = j + 1;
    } else i += 1;
  }
  return out.join('');
}

const lineAt = (text, at) => text.slice(0, at).split('\n').length;

/** Every `import` and `include` statement in one file: `{ line, text, path? }`, or a refusal. */
export function statementsOf(text, file) {
  const code = blank(text, false);
  const bare = blank(text, true);
  const found = [];
  for (const m of bare.matchAll(/\b(import|include)\b/g)) {
    const at = m.index ?? 0;
    const end = bare.indexOf(';', at);
    const stmt = code
      .slice(at, end < 0 ? code.length : end + 1)
      .replace(/\s+/g, ' ')
      .trim();
    const line = lineAt(text, at);
    const byPath = /^(?:import|include) "([^"\\]*)" ?;$/.exec(stmt);
    if (byPath) found.push({ line, text: stmt, path: byPath[1] });
    else if (/^import CompactStandardLibrary ?;$/.test(stmt)) found.push({ line, text: stmt });
    else {
      throw new Error(
        `${file}:${line}: \`${stmt}\` brings a file in by a form the contract's source list does not read; ` +
          'write it as import "<path>"; (or include "<path>";), so every reader of the contract sees the file'
      );
    }
  }
  return found;
}

/** The main file, then every file it brings in, in the order they are reached, each once. */
export function contractSources(root, main) {
  const out = [];
  const walk = (file, chain) => {
    if (chain.includes(file))
      throw new Error(
        `${file} is brought in by a file it brings in (${[...chain, file].join(' -> ')}); break the cycle`
      );
    if (out.includes(file)) return;
    const abs = posix.join(root.split('\\').join('/'), file);
    if (!existsSync(abs)) {
      const by = chain.length ? ` (brought in by ${chain[chain.length - 1]})` : '';
      throw new Error(`${file} is not on disk${by}; restore it, or remove the statement that brings it in`);
    }
    out.push(file);
    for (const s of statementsOf(readFileSync(abs, 'utf8'), file)) {
      if (s.path === undefined) continue;
      const where = `${file}:${s.line}`;
      if (s.path.startsWith('/'))
        throw new Error(`${where}: \`${s.text}\` names an absolute path; name it from ${posix.dirname(file)}/`);
      const next = posix.normalize(posix.join(posix.dirname(file), `${s.path}.compact`));
      if (!next.startsWith('contracts/src/'))
        throw new Error(
          `${where}: \`${s.text}\` reaches ${next}, outside contracts/src/; keep every contract file under contracts/src/`
        );
      walk(next, [...chain, file]);
    }
  };
  walk(posix.normalize(main), []);
  return out;
}

/** What a file other than a main file must never do: the compiler makes a module's ledger fields, witnesses and money
 * circuits the contract's own, so nothing but this keeps a module a helper. */
export function moduleStateOf(text, file) {
  const code = blank(text, true);
  const said = [];
  const rule = [
    [/\b(?:export\s+)?(?:sealed\s+)?ledger\s+[A-Za-z_]/g, 'declares a ledger field'],
    [/\bwitness\s+[A-Za-z_]/g, 'declares a witness'],
    [/\bkernel\s*\./g, 'reaches the kernel'],
    [
      /\b(?:receiveUnshielded|sendUnshielded|mintUnshieldedToken|receiveShielded|sendShielded|sendImmediateShielded|mintShieldedToken|mergeCoin|mergeCoinImmediate|createZswapInput|createZswapOutput|ownPublicKey)\s*\(/g,
      'calls a circuit that moves money or reads the caller'
    ]
  ];
  for (const [re, what] of rule)
    for (const m of code.matchAll(re))
      said.push(`${file}:${lineAt(text, m.index ?? 0)}: ${what}; keep it in the main file`);
  return said;
}

/** Every file of the list, read and joined, for a reader that searches the contract's whole text. */
export const contractSourceText = (root, main) =>
  contractSources(root, main)
    .map((f) => readFileSync(posix.join(root.split('\\').join('/'), f), 'utf8'))
    .join('\n');

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--table') {
      for (const [k, c] of Object.entries(CONTRACT_TABLE)) {
        console.log([k, c.source, c.compiled, ...Object.entries(c.links).map(([f, to]) => `${f}=${to}`)].join('\t'));
      }
      process.exit(0);
    }
    if (args[0] === '--built-from') {
      const row = CONTRACT_TABLE[args[1]];
      if (!row) throw new Error(`no contract called "${args[1]}" in the table`);
      for (const p of row.builtFrom) {
        for (const f of p === 'witnesses' ? [WITNESSES] : contractSources(ROOT, CONTRACT_TABLE[p].source))
          console.log(f);
      }
      process.exit(0);
    }
    if (args[0] === '--built-on') {
      if (!CONTRACT_TABLE[args[1]]) throw new Error(`no contract called "${args[1]}" in the table`);
      for (const [k, c] of Object.entries(CONTRACT_TABLE)) if (c.builtFrom.includes(args[1])) console.log(k);
      process.exit(0);
    }
    const root = args[0] === '--root' ? args[1] : ROOT;
    const main = args[0] === '--root' ? args[2] : args[0];
    if (!main)
      throw new Error(
        'usage: node contracts/contract-sources.mjs [--root <folder>] <main.compact> | --table | --built-from <contract>'
      );
    for (const f of contractSources(root, main)) console.log(f);
  } catch (e) {
    console.error(`contract-sources: ${e.message}`);
    process.exit(1);
  }
}
