// Finds the key files and pins of circuits the wallet no longer serves, and moves them out only when asked.
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';

/* The served paths under the given folders that a pin or a file on disk still holds
 * but the compile no longer builds: `expected` is every path the run just walked. */
export function staleKeysOf({ keysDir, artefacts, folders, expected }) {
  const wanted = new Set(expected);
  const held = new Set();
  for (const folder of folders) {
    for (const served of Object.keys(artefacts)) if (served.startsWith(`${folder}/`)) held.add(served);
    const dir = path.join(keysDir, folder);
    // A hidden file, such as the one the macOS Finder leaves, is no key.
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (!name.startsWith('.')) held.add(`${folder}/${name}`);
  }
  return [...held].filter((served) => !wanted.has(served)).sort();
}

/* Moves each stale file into `graveyard` under a name that says where it came from, and
 * drops its pin. Nothing is deleted: the person who ran it empties the graveyard by hand. */
export function pruneStale({ keysDir, artefacts, stale, graveyard, stamp }) {
  mkdirSync(graveyard, { recursive: true });
  const moves = stale
    .map((served) => [served, path.join(keysDir, served), `vendor-keys-pruned-${stamp}-${served.replaceAll('/', '-')}`])
    .filter(([, from]) => existsSync(from));
  // A rename onto a taken name replaces that file, so every name is checked before anything moves.
  const taken = moves.filter(([, , to]) => existsSync(path.join(graveyard, to))).map(([, , to]) => to);
  if (taken.length > 0) throw new Error(`nothing was moved: ${taken.join(', ')} is already there, in ${graveyard}`);
  for (const [, from, to] of moves) renameSync(from, path.join(graveyard, to));
  for (const served of stale) delete artefacts[served];
  return moves.length;
}

/* A stale key is refused unless the run was told to prune; returns how many refusals to add. */
export function pruneOrRefuse({
  keysDir,
  artefacts,
  folders,
  expected,
  prune,
  graveyard,
  stamp,
  log = console.log,
  command = 'npm run vendor-keys:account -- --prune'
}) {
  const stale = staleKeysOf({ keysDir, artefacts, folders, expected });
  if (stale.length === 0) return 0;
  if (!prune) {
    log(`  !! REFUSED ${stale.length} key file(s) or pin(s) of circuits the wallet no longer serves:`);
    for (const served of stale) log(`     ${served}`);
    log('     The wallet would keep serving them. `--prune` moves the files into _to_delete/ and drops');
    log(`     their pins; run \`${command}\` once you have read the names above.`);
    return 1;
  }
  const moved = pruneStale({ keysDir, artefacts, stale, graveyard, stamp });
  log(
    `  PRUNED ${stale.length} pin(s), moved ${moved} file(s) into ${path.basename(graveyard)}/ (--prune, deliberate)`
  );
  return 0;
}
