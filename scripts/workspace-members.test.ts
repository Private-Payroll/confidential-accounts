/** The member reader refuses each way a member list can go blind, on made-up manifests, and reads this repository's. */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MemberListError, membersOf, membersOnDisk } from './workspace-members.mjs';

const HOME = join(import.meta.dirname, '..');
const json = (v: unknown): string => JSON.stringify(v);
const tree =
  (files: Record<string, string>) =>
  (rel: string): string | undefined =>
    files[rel];

describe('the workspace members', () => {
  const good = {
    'package.json': json({ workspaces: ['packages/a', './apps/b/'] }),
    'packages/a/package.json': json({ name: 'pkg-a' }),
    'apps/b/package.json': json({ name: 'app-b' })
  };

  /* RED WHEN: a member is dropped, or named by its folder instead of by its own package.json. */
  it('names each listed folder by its own manifest', () => {
    expect(membersOf(tree(good)).map((m) => [m.dir, m.name])).toEqual([
      ['packages/a', 'pkg-a'],
      ['apps/b', 'app-b']
    ]);
  });

  /* RED WHEN: an empty list, or none at all, reads as no members instead of a refusal. */
  it('refuses an empty list and a missing one', () => {
    expect(() => membersOf(tree({ ...good, 'package.json': json({ workspaces: [] }) }))).toThrow(/lists no workspaces/);
    expect(() => membersOf(tree({ ...good, 'package.json': json({}) }))).toThrow(/lists no workspaces/);
    expect(() => membersOf(tree({}))).toThrow(MemberListError);
  });

  /* RED WHEN: a glob entry is accepted, so a later folder joins the members unseen. */
  it('refuses a glob entry', () => {
    expect(() => membersOf(tree({ ...good, 'package.json': json({ workspaces: ['packages/*'] }) }))).toThrow(/no glob/);
  });

  /* RED WHEN: a listed folder with no package.json is skipped. */
  it('refuses a listed folder with no manifest', () => {
    const { 'apps/b/package.json': _gone, ...rest } = good;
    expect(() => membersOf(tree(rest))).toThrow(/entry apps\/b in package\.json names a folder with no package\.json/);
  });

  /* RED WHEN: a member with no name is accepted, or given its folder's name. */
  it('refuses a member with no name', () => {
    expect(() => membersOf(tree({ ...good, 'apps/b/package.json': json({ version: '*' }) }))).toThrow(
      /apps\/b\/package.json has no name/
    );
  });
});

describe('the folders of this repository that hold a package.json', () => {
  /* RED WHEN: a package.json is added under apps/, packages/ or contracts/ and left out of workspaces, so nothing that reads the members sees it. */
  it('are each a listed member, or the folder is not one the layout names', () => {
    const listed = new Set(membersOnDisk(HOME).map((m) => m.dir));
    const holding = ['apps', 'packages'].flatMap((top) =>
      readdirSync(join(HOME, top), { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(HOME, top, e.name, 'package.json')))
        .map((e) => `${top}/${e.name}`)
    );
    if (existsSync(join(HOME, 'contracts', 'package.json'))) holding.push('contracts');
    expect(holding.filter((dir) => !listed.has(dir))).toEqual([]);
  });
});
