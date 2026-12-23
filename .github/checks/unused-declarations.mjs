// Holds each package.json, the root's and every member's, to what its files, its scripts and the workflows use, and its
// exports to what is imported. The linter refuses an import that is not declared. Usage: node .github/checks/unused-declarations.mjs

import { existsSync, globSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { namesIn, packageOf } from '../../lint/module-names.mjs';
import { ships } from '../../lint/shipped.mjs';
import { exportTarget } from '../../scripts/package-exports.ts';
import { treeOnDisk } from '../../scripts/workspace-members.mjs';

const ROOT = join(import.meta.dirname, '..', '..');
const CODE = /\.(ts|tsx|mts|mjs|cjs|js|jsx)$/u;
const COMMANDS = /\.(sh|ya?ml)$/u;
const NOT_READ = /(^|\/)(node_modules|dist|public|managed[\w-]*|fixtures)\/|^packages\/(core|identity)\/lib\//u;
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

/** Declared by the root for a package that loads it at run time and does not declare it. */
export const LOADED_BY_ANOTHER = new Map([['rollup', 'vite-plugin-top-level-await']]);

/** Declared by the root and used by no file here. */
export const DECLARED_UNUSED = new Set([
  '@midnightntwrk/midnight-js-level-private-state-provider',
  '@midnightntwrk/wallet-sdk-hd',
  '@midnightntwrk/wallet-sdk-unshielded-wallet',
  '@scure/bip39',
  'buffer',
  'esbuild',
  'vite-plugin-wasm'
]);

/** The root's scripts that run the service itself, which an install without development packages must still start. */
export const RUNS_THE_SERVICE = ['api', 'migrate'];

/**
 * The root's installed commands a shell script or a workflow runs, and the packages it loads into Node: by `npx`, from
 * `node_modules/.bin`, by `--import`. The linter's own install, under lint/, is another one.
 */
export const commandsIn = (text) =>
  [
    ...text
      .replace(/^\s*#.*$/gmu, '')
      .matchAll(/\bnpx\s+(?:-\S+\s+)*([\w@/.-]+)|(?<!lint\/)\bnode_modules\/\.bin\/([\w-]+)|--import[ =](\S+)/gu)
  ].map((m) => m[1] ?? m[2] ?? m[3]);

/** The packages a file asks for the types of, by a reference at its head. */
export const referencesIn = (text) => [...text.matchAll(/^\/\/\/\s*<reference types="([^"]+)"/gmu)].map((m) => m[1]);

/** The commands one script runs and the packages it loads into Node: `A=1 tsx x.ts && node --import tsx y.mjs`. */
export const toolsOf = (script) => [
  ...commandsIn(script),
  ...script.split(/&&|\|\||[;|]/u).flatMap(
    (part) =>
      part
        .trim()
        .split(/\s+/u)
        .find((word) => !/^\w+=/u.test(word)) ?? []
  )
];

/** The packages a list of ambient `types` asks for: a package's own, or its `@types/` one. */
const typesAsked = (types, holds) => types.map((t) => (holds(packageOf(t)) ? packageOf(t) : `@types/${t}`));

/**
 * What one manifest declares wrongly, or leaves out.
 * @param {Record<string, any>} member the manifest, and what uses it, each field said below
 */
export const faultsOf = ({
  manifest,
  // The packages its shipped files name, and all its files do.
  shipped,
  named,
  // The ambient types its typechecks ask for, and the names declared that no file uses.
  types,
  elsewhere = new Set(),
  // The commands its shell scripts and the workflows run.
  commands = [],
  // The installed package a command comes from, and whether a package is installed.
  ownerOf,
  holds
}) => {
  const declared = SECTIONS.flatMap((section) => Object.keys(manifest[section] ?? {}));
  /** @type {[string, string[]][]} */
  const scripts = Object.entries(manifest.scripts ?? {}).map(([name, script]) => [
    name,
    toolsOf(script).flatMap((tool) => ownerOf(tool) ?? [])
  ]);
  const tools = [...scripts.flatMap(([, owners]) => owners), ...commands.flatMap((command) => ownerOf(command) ?? [])];
  const needed = [...tools, ...typesAsked(types, holds)];
  const used = (name) =>
    named.has(name) ||
    needed.includes(name) ||
    elsewhere.has(name) ||
    (name.startsWith('@types/') && named.has(name.slice(7))) ||
    declared.includes(LOADED_BY_ANOTHER.get(name));
  const running = scripts.filter(([name]) => RUNS_THE_SERVICE.includes(name)).flatMap(([, owners]) => owners);
  const atRunTime = (name) => shipped.has(name) || running.includes(name);
  const run = Object.keys(manifest.dependencies ?? {});
  return [
    ...declared.filter((name) => !used(name)).map((name) => `declares ${name}, which nothing there names: take it out`),
    ...run
      .filter((name) => used(name) && !atRunTime(name))
      .map((name) => `has ${name} in dependencies, which only tests and tools use: move it to devDependencies`),
    ...[...new Set(running)]
      .filter((name) => !run.includes(name))
      .map((name) => `starts the service with ${name}, so it belongs in dependencies`),
    ...[...new Set(needed)]
      .filter((name) => !declared.includes(name) && !running.includes(name))
      .map((name) => `needs ${name} for a script or a typecheck: add it to devDependencies`)
  ];
};

/**
 * The entries of a member's `exports` that no file imports, where the member is not published or an installed copy refuses it.
 * @param {Record<string, any>} manifest
 * @param {Set<string>} imported every name the workspace's files hold, a member's own name for itself included
 */
export const unusedEntries = ({ name, private: unpublished, exports = {} }, imported) =>
  Object.keys(exports)
    .filter((key) => unpublished || exportTarget(exports, key, ['types', 'import', 'default']) === undefined)
    .filter((key) => {
      const [head, tail = null] = (name + key.slice(1)).split('*');
      return ![...imported].some((n) => (tail === null ? n === head : n.startsWith(head) && n.endsWith(tail)));
    })
    .map((key) => `exports ${key}, which nothing imports: take it out`);

const read = (path) => readFileSync(join(ROOT, path), 'utf8');

/** The package an installed command comes from. */
const ownerOf = (command) => {
  const link = join(ROOT, 'node_modules', '.bin', command);
  if (command === '' || command.includes('/') || !existsSync(link)) return undefined;
  for (let at = dirname(realpathSync(link)); ; at = dirname(at))
    if (existsSync(join(at, 'package.json'))) {
      const { name } = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'));
      if (name) return name;
    }
};

/** Each file of a folder of the workspace, with the names it holds, the types it asks for and the commands it runs. The root's folder is what no member holds. */
const filesOf = (folder) => {
  const globs =
    folder === '.' ? ['{src,scripts}/**/*.*', '*.config.ts', '.github/**/*.{yml,yaml,mjs}'] : [`${folder}/**/*.*`];
  return globs
    .flatMap((glob) => globSync(glob, { cwd: ROOT }))
    .filter((path) => !NOT_READ.test(path) && (CODE.test(path) || COMMANDS.test(path) || path.endsWith('.css')))
    .map((path) => {
      const text = read(path);
      if (COMMANDS.test(path)) return { path, names: [], types: [], commands: commandsIn(text) };
      const names = CODE.test(path)
        ? namesIn(text, path).map((n) => n.name)
        : [...text.matchAll(/@import\s+["']([^"']+)["']/gu)].map((m) => m[1]);
      return { path, names: names.filter((n) => !n.startsWith('.')), types: referencesIn(text), commands: [] };
    });
};

const ambientTypes = (folder) =>
  globSync('tsconfig*.json', { cwd: join(ROOT, folder) }).flatMap((config) => {
    const listed = /"types":\s*\[([^\]]*)\]/u.exec(read(join(folder, config)))?.[1] ?? '';
    return [...listed.matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
  });

if (import.meta.main) {
  // Without them every command and ambient type would read as one no package gives.
  if (!existsSync(join(ROOT, 'node_modules', '.bin'))) {
    console.error(
      'The packages are not installed, so what the manifests declare cannot be judged: run npm ci at the root.'
    );
    process.exit(1);
  }
  const { root, members } = treeOnDisk(ROOT);
  const all = [{ dir: '.', manifest: root }, ...members].map((m) => ({ ...m, files: filesOf(m.dir) }));
  const imported = new Set(all.flatMap((m) => m.files.flatMap((f) => f.names)));
  const refused = all.flatMap(({ dir, manifest, files }) => {
    const packages = (list) => new Set(list.flatMap((f) => f.names.map(packageOf)));
    const holds = (name) => existsSync(join(ROOT, 'node_modules', name, 'package.json'));
    const shipped = packages(files.filter((f) => ships(f.path)));
    const elsewhere = dir === '.' ? DECLARED_UNUSED : new Set();
    const faults = faultsOf({
      manifest,
      shipped,
      named: packages(files),
      types: [...ambientTypes(dir), ...files.flatMap((f) => f.types)],
      elsewhere,
      commands: files.flatMap((f) => f.commands),
      ownerOf,
      holds
    });
    const entries = dir === '.' ? [] : unusedEntries(manifest, imported);
    return [...faults, ...entries].map((fault) => `${relative(ROOT, join(ROOT, dir, 'package.json'))} ${fault}`);
  });
  if (refused.length > 0) {
    console.error(`${refused.join('\n')}\nThen run npm install at the root.`);
    process.exit(1);
  }
}
