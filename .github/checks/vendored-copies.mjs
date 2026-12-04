// Refuses a shipped file byte for byte the same as a file an install put in node_modules: it is a dependency's file,
// to be imported from there. Usage: node .github/checks/vendored-copies.mjs [file ...]   or   --list -

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..', '..');
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

// Every installed file, at any depth under any node_modules folder below `dir`.
const installed = function* (dir, inside = false) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== '.git' && (inside || entry.name === 'node_modules'))
      yield* installed(path, true);
    else if (entry.isDirectory() && entry.name !== '.git') yield* installed(path, false);
    else if (inside && entry.isFile()) yield path;
  }
};

/**
 * Each of `files` (relative to `top`) with the same bytes as an installed file, and that file, empty files aside; and how
 * many installed files were read.
 */
export const copies = (top, files) => {
  const bySize = new Map();
  for (const f of files) {
    const size = statSync(join(top, f)).size;
    if (size > 0) bySize.set(size, [...(bySize.get(size) ?? []), f]);
  }
  const wanted = new Map();
  const out = [];
  let read = 0;
  for (const path of installed(top)) {
    read += 1;
    const candidates = bySize.get(statSync(path).size);
    if (!candidates) continue;
    for (const f of candidates) if (!wanted.has(f)) wanted.set(f, sha256(join(top, f)));
    const hash = sha256(path);
    for (const f of candidates) if (wanted.get(f) === hash) out.push([f, relative(top, path)]);
  }
  return { found: out, read };
};

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const files = (args[0] === '--list' ? readFileSync(0, 'utf8').split('\n') : args).filter(Boolean);
  const { found, read } = copies(root, files);
  for (const [f, theirs] of found) console.error(`${f} is the same file as ${theirs}`);
  console.log(`${files.length} files read against ${read} installed, ${found.length} copied from an install`);
  // With nothing installed, or nothing to read, the check has compared nothing.
  process.exit(found.length === 0 && files.length > 0 && read > 0 ? 0 : 1);
}
