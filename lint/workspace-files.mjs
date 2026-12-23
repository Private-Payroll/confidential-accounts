// The one answer to which file of the workspace a name means: by its path, or through its package's exports.

import { globSync } from 'node:fs';
import { posix } from 'node:path';

import { exportTarget, SOURCE_CONDITION } from '../scripts/package-exports.ts';
import { fileNamed, packageOf } from './module-names.mjs';

const CONDITIONS = [SOURCE_CONDITION, 'import', 'default'];

/** The file a subpath of a member opens, from the root; a `*` in the subpath stays in the answer. */
export const opened = ({ dir, manifest }, subpath) => {
  const target = exportTarget(manifest.exports, subpath, CONDITIONS);
  return target === undefined ? undefined : posix.join(dir, target);
};

/**
 * A reader of the files names mean, each path from the root.
 *
 * @param {{ root: string, members: { dir: string, name: string, manifest: Record<string, unknown> }[], isFile: (path: string) => boolean }} tree
 */
export const workspaceFiles = ({ root, members, isFile }) => {
  /** The folder of the member that holds a file, or `.` for one of the root project. */
  const folderOf = (path) => members.find((m) => path.startsWith(`${m.dir}/`))?.dir ?? '.';
  /** The files one name means in the file that holds it: none for an installed package or a folder, many for a pattern. */
  const meant = (from, { name: written, form }) => {
    const [name] = written.split('?');
    if (form === 'glob')
      return name.startsWith('!') ? [] : globSync(posix.join(posix.dirname(from), name), { cwd: root }).filter(isFile);
    const beside = /^\.\.?\//u.test(name) || form === 'file' || form === 'worker';
    // `@/` is an application's own source folder.
    const own = name.startsWith('@/') ? posix.join(folderOf(from), 'src', name.slice(2)) : undefined;
    const member = members.find((m) => m.name === packageOf(name));
    const file = beside
      ? fileNamed(from, name, isFile)
      : own !== undefined
        ? fileNamed('.', own, isFile)
        : member && fileNamed('.', opened(member, `.${name.slice(member.name.length)}`) ?? '', isFile);
    return file === undefined ? [] : [file];
  };
  return { folderOf, meant };
};
