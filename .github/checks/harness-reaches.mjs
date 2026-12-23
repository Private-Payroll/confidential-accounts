// Holds lint/harness-reaches.json, the tests that start the service by its folder path, and every package's entries.
// Usage: node .github/checks/harness-reaches.mjs [<the base branch's copy, or a missing path>]

import { globSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { namesIn } from '../../lint/module-names.mjs';
import { ships } from '../../lint/shipped.mjs';
import { opened, workspaceFiles } from '../../lint/workspace-files.mjs';
import { membersOnDisk } from '../../scripts/workspace-members.mjs';
import { read as readBase, takenByNewPaths } from './suppressions-fall.mjs';

export const LIST = 'lint/harness-reaches.json';
const ROOT = join(import.meta.dirname, '..', '..');

/** The service's own code: what ships from a folder of src/. A file beside those folders is a setting, and no part of it. */
const isService = (path) => /^src\/[^/]+\//u.test(path) && ships(path);

/**
 * The tree as the list is judged against it.
 * @param {{ folderOf: (path: string) => string, meant: (from: string, name: object) => string[] }} files what a name means
 * @param {(path: string) => { name: string, form: string, types: boolean }[]} namesOf the names one file holds
 */
export const reader = ({ folderOf, meant }, namesOf) => {
  const to = (path, taken) => [
    ...new Set(
      namesOf(path)
        .filter(taken)
        .flatMap((n) => meant(path, n))
    )
  ];
  /** The files a file leads to by the names `taken` keeps, itself first, until one `found` answers for. */
  const leadsTo = (path, found, taken) => {
    const seen = new Set([path]);
    for (const at of seen) {
      if (found(at)) return at;
      for (const next of to(at, taken)) seen.add(next);
    }
    return undefined;
  };
  // A path read as a file runs nothing, and a type is gone before anything runs.
  const startsService = (path) => leadsTo(path, isService, (n) => !n.types && n.form !== 'file') !== undefined;
  const byPath = (taken) => (path) =>
    to(path, (n) => taken(n) && (n.name.startsWith('.') || n.form !== 'module'))
      .filter((file) => folderOf(file) !== folderOf(path))
      .sort();
  return {
    startsService,
    reaches: byPath(() => true),
    runs: byPath((n) => !n.types),
    rootReached: (path) =>
      leadsTo(
        path,
        (at) => folderOf(at) === '.',
        (n) => n.form !== 'file'
      )
  };
};

/** Every reason the list does not describe the tree. */
export const faults = (list, isFile, { reaches, runs, startsService }) => {
  const out = [];
  const harness = new Set();
  for (const [file, listed] of Object.entries(list.tests)) {
    if (!isFile(file)) {
      out.push(`${file}: listed, and no file is there`);
      continue;
    }
    const found = reaches(file);
    const service = found.filter(startsService);
    for (const to of service) harness.add(to);
    if (!runs(file).some(startsService)) out.push(`${file}: listed, and starts no harness module`);
    for (const to of service.filter((t) => !listed.includes(t)))
      out.push(`${file}: reaches ${to}, which is not listed`);
    for (const to of listed.filter((t) => !found.includes(t)))
      out.push(`${file}: lists ${to}, which it no longer reaches`);
    for (const to of found.filter((t) => !startsService(t)))
      out.push(`${file}: reaches ${to}, which starts no service: import it by its package's name`);
  }
  for (const to of [...harness].filter((t) => !list.harness.includes(t)))
    out.push(`${to}: a harness module not listed`);
  for (const to of list.harness.filter((t) => !harness.has(t)))
    out.push(`${to}: listed as a harness module, and none is`);
  return out;
};

/**
 * Every published entry that leads into the root project, which no name reaches, so that a test importing the entry
 * would start the service unlisted. A test itself is nobody's entry, though a pattern matches its file.
 * @param {{ dir: string, name: string, manifest: Record<string, any> }[]} members
 */
export const entriesIntoTheRoot = (members, filesOf, { rootReached }) =>
  members.flatMap((member) =>
    Object.keys(member.manifest.exports ?? {}).flatMap((key) =>
      filesOf(opened(member, key) ?? '')
        .filter((file) => !/\.test\.tsx?$/u.test(file))
        .flatMap((file) => {
          const at = rootReached(file);
          return at === undefined ? [] : [`${member.dir}/package.json exports ${file}, which leads to ${at}`];
        })
    )
  );

/**
 * What `head` lists that `base` does not: a path new to the list may take only what paths gone from the tree held there,
 * a rename or a split. A base branch with no list yet takes the first one.
 * @param {(path: string) => boolean} isFile whether a path is in the tree now
 */
export const added = (base, head, isFile) => {
  if (base === null) return [];
  const goneModules = (reaches) => reaches.filter((to) => !isFile(to));
  const fresh = (to) => !base.harness.includes(to);
  const record = (tests) =>
    Object.fromEntries(
      Object.entries(tests).map(([file, reaches]) => [
        file,
        Object.fromEntries(['a listed test', ...reaches].map((to) => [to, { count: 1 }]))
      ])
    );
  const before = Object.fromEntries(Object.entries(base.tests).filter(([file]) => file in head.tests || !isFile(file)));
  const taken = takenByNewPaths(record(before), record(head.tests));
  const held = new Set(taken.filter(({ gone }) => gone > 0).map(({ rule }) => rule));
  const gone = Object.entries(before).filter(([file]) => !(file in head.tests));
  const movedInGone = gone.some(([, reaches]) => goneModules(reaches).length > 0);
  return Object.entries(head.tests).flatMap(([file, listed]) => {
    const was = base.tests[file];
    if (was === undefined && !held.has('a listed test')) return [`${file}: added to the list`];
    const kept = (to) =>
      was === undefined
        ? held.has(to) || (fresh(to) && movedInGone)
        : was.includes(to) || (fresh(to) && goneModules(was).length > 0);
    return listed.filter((to) => !kept(to)).map((to) => `${file}: the reach ${to} is added`);
  });
};

const WHAT_TO_DO = `
A test outside the service imports what it needs by a package's name. If no package holds it yet, move it into one under
packages/; a test that has to start the service itself belongs in src/. If you renamed or split a file, take the old path
out of ${LIST} and write the new one in its place: that passes once the old file is gone.`;

if (import.meta.main) {
  const text = (path) => readFileSync(join(ROOT, path), 'utf8');
  const isFile = (path) => statSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile() ?? false;
  const kept = new Map();
  const namesOf = (path) => {
    if (!/\.(ts|tsx|mts|mjs|js)$/u.test(path) || /(^|\/)managed[\w-]*\//u.test(path)) return [];
    if (!kept.has(path)) kept.set(path, namesIn(text(path), path));
    return kept.get(path);
  };
  const members = membersOnDisk(ROOT);
  const tree = reader(workspaceFiles({ root: ROOT, members, isFile }), namesOf);
  const filesOf = (path) =>
    (path.includes('*') ? globSync(path.replace('*', '**/*'), { cwd: ROOT }) : [path]).filter(isFile);
  const list = JSON.parse(text(LIST));
  const base = process.argv[2];
  const listed = [...faults(list, isFile, tree), ...(base === undefined ? [] : added(readBase(base), list, isFile))];
  const entries = entriesIntoTheRoot(members, filesOf, tree);
  if (listed.length > 0) console.error(`${listed.join('\n')}\n${WHAT_TO_DO}`);
  if (entries.length > 0)
    console.error(
      `${entries.join('\n')}\nA package is used by name, and never reaches the root project: move what it needs into a package.`
    );
  process.exit(listed.length + entries.length === 0 ? 0 : 1);
}
