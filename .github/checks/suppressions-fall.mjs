// Refuses an eslint-suppressions.json that records more than the base branch's copy, or a promise entry not listed below.
// Usage: node .github/checks/suppressions-fall.mjs <base copy, or a missing path> <this copy> [--config-before <path>]

import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PROMISE_RULES = new Set([
  '@typescript-eslint/no-floating-promises',
  '@typescript-eslint/no-misused-promises',
  '@typescript-eslint/await-thenable'
]);

// Awaits of store calls that become correct when those calls become asynchronous, and two deliberate waits of one turn
// in a test of ordering. Each entry goes when its count reaches zero; none may be added.
export const PROMISE_ENTRIES_ALLOWED = new Set([]);

const totals = (record) => {
  const out = new Map();
  for (const rules of Object.values(record)) {
    for (const [rule, { count }] of Object.entries(rules)) out.set(rule, (out.get(rule) ?? 0) + count);
  }
  return out;
};

/** Every rule a flat configuration turns on in any of its blocks. */
export const enabledRules = (config) =>
  new Set(
    config.flatMap((block) =>
      Object.entries(block.rules ?? {})
        .filter(([, setting]) => ![0, 'off'].includes(Array.isArray(setting) ? setting[0] : setting))
        .map(([rule]) => rule)
    )
  );

/**
 * What paths new in `head` record under each rule, beside what paths gone from `base` held there: a new path may take only
 * what gone ones held, so a split or a rename passes and a move of a violation to a path that stays does not.
 * @returns {{ rule: string, total: number, gone: number }[]}
 */
export const takenByNewPaths = (base, head) => {
  const gone = totals(Object.fromEntries(Object.entries(base).filter(([file]) => !(file in head))));
  const added = totals(Object.fromEntries(Object.entries(head).filter(([file]) => !(file in base))));
  return [...added].map(([rule, total]) => ({ rule, total, gone: gone.get(rule) ?? 0 }));
};

/** Every reason `head` records more than `base` allows; empty when it may land. `turnedOn` are rules this change turns on. */
export const rises = (base, fullHead, turnedOn = new Set()) => {
  const out = [];
  const head = Object.fromEntries(
    Object.entries(fullHead).map(([file, rules]) => [
      file,
      Object.fromEntries(Object.entries(rules).filter(([rule]) => !turnedOn.has(rule) || PROMISE_RULES.has(rule)))
    ])
  );
  const before = totals(base);
  for (const [rule, total] of totals(head)) {
    if (total > (before.get(rule) ?? 0)) out.push(`${rule}: ${total} recorded, ${before.get(rule) ?? 0} before`);
  }
  for (const { rule, total, gone } of takenByNewPaths(base, head))
    if (total > gone) out.push(`${rule}: ${total} recorded on new paths, ${gone} on paths gone`);
  for (const [file, rules] of Object.entries(head)) {
    for (const [rule, { count }] of Object.entries(rules)) {
      if (PROMISE_RULES.has(rule) && !PROMISE_ENTRIES_ALLOWED.has(file))
        out.push(`${file}: ${rule} may not be recorded`);
      const was = base[file]?.[rule]?.count;
      if (was !== undefined ? count > was : base[file] !== undefined) {
        out.push(`${file}: ${rule} ${count} recorded, ${was ?? 0} before`);
      }
    }
  }
  return out;
};

export const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);

if (import.meta.main) {
  const [basePath, headPath, flag, configBefore] = process.argv.slice(2);
  const head = read(headPath) ?? {};
  const base = read(basePath);
  if (base === null) {
    console.log('no recorded violations on the base branch: this change sets the first record');
    process.exit(0);
  }
  // A rule the base's configuration does not turn on may take its first record: the violations the code already held.
  let turnedOn = new Set();
  if (flag === '--config-before') {
    const rulesOf = async (path) => enabledRules((await import(pathToFileURL(path).href)).default);
    const was = await rulesOf(configBefore);
    const now = await rulesOf('eslint.config.mjs');
    turnedOn = new Set([...now].filter((rule) => !was.has(rule)));
    // A rule renamed would read as one turned off and one turned on, and its new name could record anything.
    const turnedOff = [...was].filter((rule) => !now.has(rule));
    if (turnedOn.size > 0 && turnedOff.length > 0) {
      console.error(`turns off ${turnedOff.join(', ')} and records a rule for the first time: make each change alone`);
      process.exit(1);
    }
    if (turnedOn.size > 0) console.log(`turned on here, recorded for the first time: ${[...turnedOn].join(', ')}`);
  }
  const found = rises(base, head, turnedOn);
  for (const line of found) console.error(line);
  process.exit(found.length === 0 ? 0 : 1);
}
