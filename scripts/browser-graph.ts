/** Walks what each browser build loads, file by file, through the bundler's own transform, and reports every static
 * import of a Node built-in, which stops a page or worker before its first line runs. */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { ASSERT_IN_A_BROWSER, WALLET_ALIASES } from 'vaults-wallet/bundler-aliases';
import { SERVED_TO_THE_WALLET } from 'vaults-wallet/this-builds-account-keys';
import { defaultClientConditions, parseSync, transformWithOxc } from 'vite';

import { exportTarget, SOURCE_CONDITION } from './package-exports.js';

/** One alias, with vite's own matching rule: a string matches exactly or as a prefix followed by `/`. */
export interface Alias {
  readonly find: string | RegExp;
  /** An absolute path, or the name of a module. */
  readonly replacement: string;
}

/** A module a build's plugin serves that no file on disk holds; the walk follows the source the plugin serves, never
 * the serving file's own imports, which run only when the build runs. */
export interface VirtualModule {
  id: string;
  /** The serving file, absolute or relative to the repository root. */
  servedBy: string;
  plugin: (root: string) => { resolveId(id: string): string | null; load(id: string): string | null };
}

/** One build that serves pages to a browser. Paths are relative to the repository root. */
export interface BrowserBuild {
  name: string;
  /** The build's config file, so the list of builds can be checked against the configs that exist. */
  config: string;
  /** The directory the build serves pages from. */
  root: string;
  /** Every page that build serves. */
  pages: string[];
  /** The build's `resolve.alias`. */
  alias: readonly Alias[];
  /** The modules the build's plugins serve, each read from the build's own declaration. */
  virtual?: VirtualModule[];
}

export interface NodeImport {
  /** The file the import is written in, relative to the repository root. */
  file: string;
  specifier: string;
  /** How a browser gets from its entry to `file`, entry first. */
  chain: string[];
}

export interface BuildGraph {
  build: string;
  /** The page scripts and the worker entries, relative to the repository root. */
  entries: string[];
  /** Every repository file reached, relative to the repository root. */
  files: string[];
  staticNode: NodeImport[];
  dynamicNode: NodeImport[];
  /** An import that names no file and no installed package. The graph is incomplete while this is non-empty. */
  unresolved: { file: string; specifier: string }[];
}

const CODE = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'];
const BUILTINS = new Set(builtinModules);

/** `part`, which what was just read must hold. @throws when it is missing, since a walk that went on would leave an import out. */
const mustHold = (part: string | undefined, missing: string): string => {
  if (part === undefined) throw new Error(`${missing}, so what the browser loads cannot be told`);
  return part;
};

/** The package a specifier begins with: its first part, or its first two under a scope. */
const packageNameOf = (specifier: string): string => {
  const [first, second] = specifier.split('/');
  const name = mustHold(first, `the import "${specifier}" has no first part`);
  return name.startsWith('@') && second !== undefined ? `${name}/${second}` : name;
};

/** True for `node:fs`, `fs`, `fs/promises` - anything Node provides and a browser does not. */
export const isNodeBuiltin = (specifier: string): boolean => {
  if (specifier.startsWith('node:')) return true;
  return BUILTINS.has(specifier) || BUILTINS.has(packageNameOf(specifier));
};

const applyAlias = (specifier: string, alias: readonly Alias[]): string => {
  for (const a of alias) {
    if (typeof a.find === 'string') {
      if (specifier === a.find || specifier.startsWith(`${a.find}/`)) {
        return a.replacement + specifier.slice(a.find.length);
      }
    } else if (a.find.test(specifier)) {
      return specifier.replace(a.find, a.replacement);
    }
  }
  return specifier;
};

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();

/** The file a path names, trying what the bundler tries: as written, the TypeScript source of a `.js` import, an added extension, an index. */
const resolveFile = (p: string): string | null => {
  const tries: string[] = [p];
  const ext = extname(p);
  if (ext === '.js') tries.push(p.slice(0, -3) + '.ts', p.slice(0, -3) + '.tsx');
  if (ext === '.jsx') tries.push(p.slice(0, -4) + '.tsx');
  if (ext === '.mjs') tries.push(p.slice(0, -4) + '.mts');
  for (const e of CODE) tries.push(p + e);
  for (const e of CODE) tries.push(join(p, `index${e}`));
  return tries.find(isFile) ?? null;
};

/** True when a package of this name is installed where `from` would find it, walking up the way Node resolution does. */
const installedFrom = (specifier: string, from: string): boolean => {
  const name = packageNameOf(specifier);
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    if (isFile(join(dir, 'node_modules', name, 'package.json'))) return true;
    if (dirname(dir) === dir) return false;
  }
};

/** The directory of the package `specifier` names, found the way Node resolution finds it, or null. */
const packageDirFrom = (specifier: string, from: string): string | null => {
  const name = packageNameOf(specifier);
  for (let dir = dirname(from); ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (isFile(join(candidate, 'package.json'))) return candidate;
    if (dirname(dir) === dir) return null;
  }
};

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
/** The conditions a browser build matches: this repository's own, the bundler's for a page, and those of every import. */
const BROWSER_CONDITIONS = [
  SOURCE_CONDITION,
  ...defaultClientConditions.flatMap((condition) => condition.split('|')),
  'import',
  'default'
];

/** A package linked back into this repository, resolved as the bundler does: `exports`, else `module` or `main`.
 * @returns the file, `unresolved` when the subpath is not exported, or null for a package outside the repository */
const resolveWorkspacePackage = (specifier: string, from: string, repo: string): string | 'unresolved' | null => {
  const dir = packageDirFrom(specifier, from);
  if (dir === null) return null;
  const real = realpathSync(dir);
  const inside = relative(repo, real);
  if (inside.startsWith('..') || inside.split(sep).includes('node_modules')) return null;
  const pkg: unknown = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8'));
  if (!isRecord(pkg)) return 'unresolved';
  const name = String(pkg.name ?? '');
  const sub = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
  let target: string | undefined;
  if (pkg.exports !== undefined && pkg.exports !== null) target = exportTarget(pkg.exports, sub, BROWSER_CONDITIONS);
  else target = sub === '.' ? String(pkg.module ?? pkg.main ?? './index.js') : sub;
  if (target === undefined) return 'unresolved';
  return resolveFile(join(real, target)) ?? 'unresolved';
};

type Resolved =
  | { kind: 'file'; path: string; worker: boolean }
  | { kind: 'virtual'; module: VirtualModule }
  | { kind: 'asset' }
  | { kind: 'node' }
  | { kind: 'package' }
  | { kind: 'unresolved' };

const resolveSpecifier = (raw: string, from: string, build: BrowserBuild, repo: string): Resolved => {
  const [path, query = ''] = raw.split('?');
  const bare = mustHold(path, `the import "${raw}" in ${from} names nothing before its "?"`);
  const worker = /(^|&)(worker|sharedworker)(&|$)/.test(query);
  if (!worker && /(^|&)(url|raw|inline)(&|$)/.test(query)) return { kind: 'asset' };
  const served = (build.virtual ?? []).find((v) => v.id === bare);
  if (served !== undefined) return { kind: 'virtual', module: served };
  const aliased = applyAlias(bare, build.alias);
  let target: string | null = null;
  if (aliased.startsWith('./') || aliased.startsWith('../')) target = resolve(dirname(from), aliased);
  else if (aliased.startsWith(repo + sep) || aliased === repo) target = aliased;
  else if (aliased.startsWith('/')) target = join(repo, build.root, aliased);
  if (target === null) {
    // The bundler tries an installed package before a built-in; a bare name not installed is an unknown alias or a
    // missing dependency, which the walk cannot see past, so it is reported rather than skipped.
    if (!isNodeBuiltin(aliased)) {
      const own = resolveWorkspacePackage(aliased, from, repo);
      if (own === 'unresolved') return { kind: 'unresolved' };
      if (own !== null) return CODE.includes(extname(own)) ? { kind: 'file', path: own, worker } : { kind: 'asset' };
      return installedFrom(aliased, from) ? { kind: 'package' } : { kind: 'unresolved' };
    }
    return !aliased.startsWith('node:') && installedFrom(aliased, from) ? { kind: 'package' } : { kind: 'node' };
  }
  const file = resolveFile(target);
  if (file === null) return { kind: 'unresolved' };
  if (!CODE.includes(extname(file))) return { kind: 'asset' };
  return { kind: 'file', path: file, worker };
};

const WORKER = /new\s+(?:Shared)?Worker\s*\(\s*new\s+URL\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*import\.meta\.url\s*\)/g;

interface Edge {
  specifier: string;
  dynamic: boolean;
  worker: boolean;
}

/** The imports a browser would actually be served for one file, after the bundler's own TypeScript transform. */
export const importsOf = async (file: string, source: string): Promise<Edge[]> => {
  const ext = extname(file);
  const lang = ext === '.tsx' ? 'tsx' : ext === '.jsx' ? 'jsx' : ext === '.ts' || ext === '.mts' ? 'ts' : 'js';
  const { code } = await transformWithOxc(source, file, { lang, jsx: { runtime: 'automatic' } });
  const parsed = parseSync(file.replace(/\.(m?ts|tsx|jsx)$/, '.js'), code);
  const [wrong] = parsed.errors;
  if (wrong !== undefined) throw new Error(`${file} did not parse after transform: ${wrong.message}`);
  const edges: Edge[] = [];
  for (const i of parsed.module.staticImports)
    edges.push({ specifier: i.moduleRequest.value, dynamic: false, worker: false });
  for (const e of parsed.module.staticExports) {
    for (const entry of e.entries) {
      if (entry.moduleRequest !== null)
        edges.push({ specifier: entry.moduleRequest.value, dynamic: false, worker: false });
    }
  }
  for (const d of parsed.module.dynamicImports) {
    const text = code.slice(d.moduleRequest.start, d.moduleRequest.end).trim();
    const literal = /^(['"`])([^'"`$]+)\1$/.exec(text);
    // A computed specifier cannot be followed; it is reported as itself so it is never silently skipped.
    const specifier = literal === null ? text : mustHold(literal[2], `a dynamic import in ${file} names no file`);
    edges.push({ specifier, dynamic: true, worker: false });
  }
  for (const m of code.matchAll(WORKER))
    edges.push({ specifier: mustHold(m[2], `a worker in ${file} names no file`), dynamic: false, worker: true });
  return edges;
};

/** The page scripts a page loads. */
export const scriptsOf = (html: string): string[] =>
  [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/g)].map((m) =>
    mustHold(m[1], 'a page has a script that names no file')
  );

/** What a build's plugin serves for one of its declared modules, by the same two calls the bundler makes. */
const servedSource = (v: VirtualModule, repo: string): string | null => {
  const plugin = v.plugin(repo);
  const id = plugin.resolveId(v.id);
  return id === null ? null : plugin.load(id);
};

/** Walks one build's whole browser graph, from every page and every worker. */
export const walkBuild = async (build: BrowserBuild, repoGiven: string): Promise<BuildGraph> => {
  // Normalised once, so a root given with a trailing separator compares equal to the paths built from it.
  const repo = resolve(repoGiven);
  /* A served module is known by its id, and its own imports are read as the serving file's would be. */
  const served = new Map<string, { source: string; from: string }>();
  const rel = (p: string): string => (served.has(p) ? p : relative(repo, p).split(sep).join('/'));
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  const entries: string[] = [];
  const unresolved: BuildGraph['unresolved'] = [];
  const staticNode: NodeImport[] = [];
  const dynamicNode: NodeImport[] = [];

  const chainOf = (file: string): string[] => {
    const out: string[] = [];
    for (let at: string | null | undefined = file; at; at = parent.get(at)) out.unshift(rel(at));
    return out;
  };
  const enqueue = (file: string, from: string | null, entry: boolean): void => {
    if (entry && !entries.includes(rel(file))) entries.push(rel(file));
    if (parent.has(file)) return;
    parent.set(file, from);
    queue.push(file);
  };

  for (const page of build.pages) {
    const html = join(repo, page);
    for (const src of scriptsOf(readFileSync(html, 'utf8'))) {
      const r = resolveSpecifier(src, html, build, repo);
      if (r.kind !== 'file') {
        unresolved.push({ file: page, specifier: src });
        continue;
      }
      enqueue(r.path, null, true);
    }
  }

  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    const own = served.get(file);
    for (const edge of await importsOf(file, own?.source ?? readFileSync(file, 'utf8'))) {
      const r = resolveSpecifier(edge.specifier, own?.from ?? file, build, repo);
      if (r.kind === 'node') {
        (edge.dynamic ? dynamicNode : staticNode).push({
          file: rel(file),
          specifier: edge.specifier,
          chain: chainOf(file)
        });
      } else if (r.kind === 'unresolved') {
        unresolved.push({ file: rel(file), specifier: edge.specifier });
      } else if (r.kind === 'file') {
        enqueue(r.path, file, edge.worker || r.worker);
      } else if (r.kind === 'virtual') {
        if (!served.has(r.module.id)) {
          const source = servedSource(r.module, repo);
          if (source === null) {
            unresolved.push({ file: rel(file), specifier: edge.specifier });
            continue;
          }
          served.set(r.module.id, {
            source,
            from: isAbsolute(r.module.servedBy) ? r.module.servedBy : join(repo, r.module.servedBy)
          });
        }
        enqueue(r.module.id, file, edge.worker);
      }
    }
  }

  return { build: build.name, entries, files: [...parent.keys()].map(rel).sort(), staticNode, dynamicNode, unresolved };
};

/** Every HTML page directly inside a build's root, so the page list cannot fall behind the files. */
export const pagesIn = (root: string, repo: string): string[] =>
  readdirSync(join(repo, root))
    .filter((n) => n.endsWith('.html'))
    .map((n) => `${root}/${n}`)
    .sort();

/** Every build in this repository that serves a browser. */
export const BROWSER_BUILDS: BrowserBuild[] = [
  { name: 'web', config: 'apps/web/vite.config.ts', root: 'apps/web', pages: ['apps/web/index.html'], alias: [] },
  {
    name: 'converter',
    config: 'apps/converter/vite.config.ts',
    root: 'apps/converter',
    pages: ['apps/converter/index.html'],
    alias: [ASSERT_IN_A_BROWSER]
  },
  {
    name: 'wallet',
    config: 'apps/wallet/vite.config.ts',
    root: 'apps/wallet',
    pages: ['apps/wallet/index.html'],
    alias: WALLET_ALIASES,
    virtual: [SERVED_TO_THE_WALLET]
  }
];
