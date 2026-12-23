#!/usr/bin/env node
// The workspace members the root package.json lists, and what each manifest declares: the one reader of that list.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** A member list that cannot be read as an explicit list of folders, each with a manifest that names it. */
export class MemberListError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'MemberListError';
  }
}

const ROOT_MANIFEST = 'package.json';
const GLOB = /[*?[\]{}!]/u;

const parsed = (text, file) => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new MemberListError(`${file} is not valid JSON: ${error.message}`, { cause: error });
  }
};

/**
 * Every workspace member the root package.json lists, with its folder, its name and its manifest.
 * @param {(rel: string) => string | undefined} read the text of a file relative to the root, or undefined when there is none
 * @returns {{ dir: string, name: string, manifest: Record<string, unknown> }[]}
 * @throws {MemberListError} when package.json lists no members, lists a glob, lists a folder with no package.json or a member with no name
 */
export function membersOf(read) {
  const text = read(ROOT_MANIFEST);
  if (text === undefined)
    throw new MemberListError('package.json is missing, so the workspace members cannot be read.');
  const listed = parsed(text, ROOT_MANIFEST).workspaces;
  if (!Array.isArray(listed) || listed.length === 0) {
    throw new MemberListError('package.json lists no workspaces; write each member folder by name in "workspaces".');
  }
  return listed.map((entry) => {
    if (typeof entry !== 'string' || GLOB.test(entry)) {
      throw new MemberListError(
        `the workspaces entry ${JSON.stringify(entry)} in package.json is not one folder; write each member folder by name, no glob.`
      );
    }
    const dir = entry.replace(/^\.\//u, '').replace(/\/$/u, '');
    const own = read(`${dir}/package.json`);
    if (own === undefined)
      throw new MemberListError(`the workspaces entry ${dir} in package.json names a folder with no package.json.`);
    const manifest = parsed(own, `${dir}/package.json`);
    if (typeof manifest.name !== 'string' || manifest.name === '') {
      throw new MemberListError(`${dir}/package.json has no name, so the member ${dir} cannot be told apart.`);
    }
    return { dir, name: manifest.name, manifest };
  });
}

const readOn = (root) => (rel) => {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
};

/** The members of the tree at `root`, read from disk. */
export const membersOnDisk = (root) => membersOf(readOn(root));

/**
 * The root manifest and every member of the tree at `root`, read from disk.
 * @returns {{ root: Record<string, unknown>, members: { dir: string, name: string, manifest: Record<string, unknown> }[] }}
 */
export const treeOnDisk = (root) => {
  const read = readOn(root);
  const members = membersOf(read);
  return { root: JSON.parse(read(ROOT_MANIFEST)), members };
};

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];

/**
 * Every package a manifest declares, as one record per package and section.
 * @param {Record<string, unknown>} manifest
 * @param {string} file the manifest's path, for the sentence
 * @returns {{ name: string, spec: string, file: string }[]}
 */
export const declaredIn = (manifest, file) =>
  SECTIONS.flatMap((section) =>
    Object.entries(manifest[section] ?? {}).map(([name, spec]) => ({ name, spec: String(spec), file }))
  );

/**
 * Every package the root and every member declare, each record with the file that names it.
 * @param {Record<string, unknown>} root the root manifest
 * @param {{ dir: string, manifest: Record<string, unknown> }[]} members
 * @returns {{ name: string, spec: string, file: string }[]}
 */
export const declaredEverywhere = (root, members) => [
  ...declaredIn(root, ROOT_MANIFEST),
  ...members.flatMap((m) => declaredIn(m.manifest, `${m.dir}/package.json`))
];

if (import.meta.main) {
  try {
    for (const m of membersOnDisk(resolve(process.argv[2] ?? '.'))) console.log(m.name);
  } catch (error) {
    if (!(error instanceof MemberListError)) throw error;
    console.error(`the workspace list in ${ROOT_MANIFEST} could not be read: ${error.message}`);
    process.exit(1);
  }
}
