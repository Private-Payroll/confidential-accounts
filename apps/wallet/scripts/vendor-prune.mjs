// Finds the key files the wallet no longer serves, and moves them out only when asked.
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT } from './vendor-places.mjs';

/** Every file under `folders` of the keys folder that is not one of `expected`, the paths the run walked. */
export function staleKeysOf({ keysDir, folders, expected }) {
  const wanted = new Set(expected);
  return folders
    .filter((folder) => existsSync(path.join(keysDir, folder)))
    .flatMap((folder) =>
      readdirSync(path.join(keysDir, folder), { recursive: true, withFileTypes: true })
        // A hidden file, such as the one the macOS Finder leaves, is no key.
        .filter((f) => !f.isDirectory() && !f.name.startsWith('.'))
        .map((f) => path.relative(keysDir, path.join(f.parentPath, f.name)).split(path.sep).join('/'))
    )
    .filter((served) => !wanted.has(served))
    .sort();
}

/** Moves each stale file into `graveyard` under a name that says where it came from; nothing is deleted. */
export function pruneStale({ keysDir, stale, graveyard, stamp }) {
  mkdirSync(graveyard, { recursive: true });
  const moves = stale.map((served) => [
    path.join(keysDir, served),
    `vendor-keys-pruned-${stamp}-${served.replaceAll('/', '-')}`
  ]);
  // A rename onto a taken name replaces that file, so every name is checked before anything moves.
  const taken = moves.filter(([, to]) => existsSync(path.join(graveyard, to))).map(([, to]) => to);
  if (taken.length > 0) throw new Error(`nothing was moved: ${taken.join(', ')} is already there, in ${graveyard}`);
  for (const [from, to] of moves) renameSync(from, path.join(graveyard, to));
}

/** How many of `stale` sit in each folder, a line each. */
const byFolder = (stale) =>
  [...Map.groupBy(stale, (served) => path.posix.dirname(served))].map(
    ([folder, files]) => `${folder}: ${files.length} file(s)`
  );

/**
 * Refuses the run when stale key files are left, or moves them out when told to prune; does neither once anything else
 * in the run was refused.
 * @returns the number of refusals so far, one more when stale files were left
 */
export function pruneOrRefuse({
  keysDir,
  folders,
  expected,
  prune,
  graveyard,
  stamp,
  command,
  refused = 0,
  log = console.log
}) {
  if (refused > 0) return refused;
  const aside = `${path.relative(REPO_ROOT, graveyard)}/`;
  const stale = staleKeysOf({ keysDir, folders, expected });
  if (stale.length === 0) return 0;
  if (!prune) {
    log(`  !! ${stale.length} key file(s) are no longer read where they are: the keys folder's layout moved,`);
    log('     and the wallet keeps these files elsewhere in it now.');
    for (const line of byFolder(stale)) log(`     ${line}`);
    log(`     Nothing has been moved. \`${command}\` moves them into ${aside} and does nothing else.`);
    return 1;
  }
  pruneStale({ keysDir, stale, graveyard, stamp });
  log(`  PRUNED: moved ${stale.length} file(s) into ${aside}`);
  return 0;
}
