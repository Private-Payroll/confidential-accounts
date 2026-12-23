/** The folders the product's code lives in, and the one reader of them that every census of the source uses. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const CODE = /(?<!\.d)\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/u;

/** What a package's build writes, beside its package.json: a folder of the same name deeper in its source is source. */
const isBuilt = (dir: string, name: string): boolean =>
  /^(?:lib|dist|build|public|managed.*)$/u.test(name) && existsSync(join(dir, 'package.json'));

/** Every folder that holds product code, and the one script beside the contracts' folders, as paths from `root`. */
export const productRoots = (root: string): string[] => {
  const { workspaces }: { workspaces: string[] } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  return [
    'src',
    'scripts',
    ...workspaces.map((member) => `${member}/src`),
    'contracts/scripts',
    'contracts/contract-sources.mjs'
  ];
};

const filesUnder = (root: string, at: string): string[] => {
  const here = join(root, at);
  if (!statSync(here).isDirectory()) return [at];
  return readdirSync(here)
    .filter((name) => name !== 'node_modules' && !isBuilt(here, name))
    .flatMap((name) => filesUnder(root, `${at}/${name}`));
};

/**
 * Every file under `roots` whose path `takes` matches, tests included, as sorted paths from `root`. A census that reads
 * fewer folders than `productRoots` says why where it names them.
 * @throws when a root is not there or gives no file, so a folder that moved is never read as one with nothing to find
 */
export const productFiles = (
  root: string,
  roots: readonly string[] = productRoots(root),
  takes: RegExp = CODE
): string[] => {
  const found = roots.flatMap((at) => {
    const files = existsSync(join(root, at)) ? filesUnder(root, at).filter((file) => takes.test(file)) : [];
    if (files.length === 0)
      throw new Error(`${at} gave no file to read: if the code in it moved, name the folder it is in now.`);
    return files;
  });
  return [...new Set(found)].sort();
};
