/** Says which workspace packages' built `lib/` is not what their source builds. Run directly, it refuses when one is not;
 * run with `--folders`, it prints each such package's folder and checks nothing. */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SOURCE_CONDITION } from './package-exports.ts';
import { membersOnDisk } from './workspace-members.mjs';

const CONFIG = 'tsconfig.build.json';

/** The compiler this repository installs, or null where its packages are not installed. */
const compiler = (): string | null => {
  try {
    return join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc');
  } catch {
    return null;
  }
};

/** What is said where nothing is installed, so nothing can be checked. */
export const NOT_INSTALLED =
  'The packages are not installed, so the built libraries cannot be checked. Run `npm install`, then run this again.';

/** A workspace package that ships a built `lib/`. */
export interface BuiltPackage {
  readonly folder: string;
  readonly name: string;
  /** Whether its exports also name its source, which the tests and every tool that asks for the source load instead. */
  readonly sourceNamed: boolean;
}

/** Every workspace member with a `tsconfig.build.json`, as the root manifest lists them. */
export function builtPackages(root: string): BuiltPackage[] {
  return membersOnDisk(root)
    .filter(({ dir }) => existsSync(join(root, dir, CONFIG)))
    .map(({ dir, name, manifest }) => {
      const targets: unknown[] = Object.values(manifest['exports'] ?? {});
      const sourceNamed =
        targets.length > 0 && targets.every((t) => typeof t === 'object' && t !== null && SOURCE_CONDITION in t);
      return { folder: dir, name, sourceNamed };
    });
}

/** Each file of a package whose built copy is missing or older, by its path in `src`, and each built file with no source. */
export function staleFilesOf(packageRoot: string): string[] {
  const root = realpathSync(packageRoot);
  const [src, lib] = [join(root, 'src'), join(root, 'lib')];
  const tsc = compiler();
  if (tsc === null) throw new Error(NOT_INSTALLED);
  const inputs = execFileSync(process.execPath, [tsc, '-p', join(root, CONFIG), '--listFilesOnly'], {
    encoding: 'utf8'
  })
    .split('\n')
    .filter((file) => file.startsWith(src + sep) && !file.endsWith('.d.ts'))
    .map((file) => relative(src, file));
  const builtFrom = new Map(inputs.map((file) => [file.replace(/\.tsx?$/u, '.js'), file]));
  const stale = [...builtFrom].flatMap(([built, file]) => {
    const at = join(lib, built);
    return existsSync(at) && statSync(at).mtimeMs >= statSync(join(src, file)).mtimeMs ? [] : [file];
  });
  const held = existsSync(lib) ? readdirSync(lib, { recursive: true, encoding: 'utf8' }) : [];
  const orphans = held.filter((file) => /\.js(on)?$/u.test(file) && !builtFrom.has(file));
  return [...stale, ...orphans.map((file) => `lib/${file}, whose source is gone`)].sort();
}

/** Why the packages given cannot be loaded as built, naming each and what to run; null when they can. */
export function staleLibRefusal(root: string, packages = builtPackages(root)): string | null {
  if (packages.length > 0 && compiler() === null) return NOT_INSTALLED;
  const said = packages.flatMap(({ folder, name }) => {
    const stale = staleFilesOf(join(root, folder));
    if (stale.length === 0) return [];
    const some = `${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ', ...' : ''}`;
    return [
      `${folder}/lib is not what its source builds, for ${stale.length} file(s) (${some}), so what loads it would run ` +
        `other code than the source's. Build it with \`npm run build -w ${name}\`, then run this again.`
    ];
  });
  return said.length === 0 ? null : said.join('\n');
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  if (process.argv.includes('--folders')) {
    for (const { folder } of builtPackages(root)) console.log(folder);
  } else {
    const refusal = staleLibRefusal(root);
    if (refusal !== null) {
      console.error(refusal);
      process.exit(1);
    }
  }
}
