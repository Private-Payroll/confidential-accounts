/** Nothing a browser loads may import a Node built-in: a test in Node passes with it, and the page stops as it loads. What an
 * installed package imports is not seen. The walker is first shown to see what it claims to, on a made-up repository. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NETWORK } from 'midnight-identity/network';
import { networkRecord } from 'vaults-core/core/networks.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { BROWSER_BUILDS, type BrowserBuild, type BuildGraph, pagesIn, scriptsOf, walkBuild } from './browser-graph.js';
import { SOURCE_CONDITION } from './package-exports.js';

/* Two build plugins load a native binary not every machine has, and neither changes what is read of a configuration here. */
vi.mock('@tailwindcss/vite', () => ({ default: () => ({ name: 'stand-in-for-tailwind' }) }));
vi.mock('vite-plugin-top-level-await', () => ({ default: () => ({ name: 'stand-in-for-top-level-await' }) }));

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** The source file the identity package exports at `subpath`, from the repository root, read off its own `exports`. */
const identitySource = (subpath: string): string => {
  const pkg: { exports: Record<string, Record<string, string>> } = JSON.parse(
    readFileSync(join(REPO, 'packages', 'identity', 'package.json'), 'utf8')
  );
  return join('packages', 'identity', pkg.exports[subpath]![SOURCE_CONDITION]!).split('\\').join('/');
};

describe('THE WALKER SEES A NODE IMPORT WHERE A BROWSER WOULD MEET ONE, AND ONLY THERE', () => {
  let root = '';
  let graph: BuildGraph;
  let broken: BuildGraph;

  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'browser-graph-')));
    put('node_modules/buffer/package.json', '{"name":"buffer"}');
    put('site/index.html', '<!doctype html><script type="module" src="./main.ts"></script>');
    put(
      'site/main.ts',
      [
        "import type { Stats } from 'node:fs';",
        "import { type Dirent } from 'node:fs';",
        "import { StatsFs } from 'node:fs';",
        "import { Buffer } from 'buffer';",
        "import { leaf } from './leaf.js';",
        "import secondWorker from './second-worker.ts?worker&url';",
        "import { own } from 'own-package/part';",
        "import { deep } from 'own-package/deep/x';",
        "export { host } from './passed-on.js';",
        'export let used: Stats | Dirent | StatsFs | undefined;',
        "export const worker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });",
        "export const later = () => import('node:fs/promises');",
        'console.log(leaf, Buffer, secondWorker, own, deep);'
      ].join('\n')
    );
    put('site/leaf.ts', "import { readFileSync } from 'node:fs';\nexport const leaf = () => readFileSync;\n");
    put('site/passed-on.ts', "import { hostname } from 'node:os';\nexport const host = hostname;\n");
    put('site/second-worker.ts', "import { gzip } from 'node:zlib';\nexport const z = gzip;\n");
    put(
      'packages/own/package.json',
      JSON.stringify({
        name: 'own-package',
        type: 'module',
        exports: {
          './part': { types: './lib/part.d.ts', import: './lib/part.js', browser: './lib/clean.js' },
          './*': './lib/wrong/*.js',
          './deep/*': './lib/deep/*.js'
        }
      })
    );
    put('packages/own/lib/part.js', "import { createHash } from 'node:crypto';\nexport const own = createHash;\n");
    put('packages/own/lib/clean.js', 'export const own = 1;\n');
    put('packages/own/lib/deep/x.js', "import { lookup } from 'node:dns';\nexport const deep = lookup;\n");
    put('packages/own/lib/wrong/deep/x.js', 'export const deep = 1;\n');
    symlinkSync('../packages/own', join(root, 'node_modules/own-package'));
    put('site/worker.ts', "import { join } from 'node:path';\nexport const j = join;\n");
    put('broken/index.html', '<script type="module" src="./main.ts"></script>');
    put(
      'broken/main.ts',
      [
        "import { gone } from './missing.js';",
        "import { nowhere } from 'not-installed';",
        "import { Buffer } from 'node:buffer';",
        'console.log(gone, nowhere, Buffer);'
      ].join('\n')
    );
    const build = (name: string): BrowserBuild => ({
      name,
      config: '',
      root: name,
      pages: [`${name}/index.html`],
      alias: []
    });
    graph = await walkBuild(build('site'), root);
    broken = await walkBuild(build('broken'), root);
  });

  afterAll(() => {
    if (root !== '') rmSync(root, { recursive: true, force: true });
  });

  it('REPORTS A STATIC NODE IMPORT ONE FILE AWAY AND ONE WORKER AWAY, WITH THE WAY THERE', () => {
    /* RED WHEN: any of the ways there stops being followed: a relative import, a worker, a re-export, or a linked package read
     * by its `exports`, its conditions in the map's own order and the longest `*` pattern first. */
    expect(graph.staticNode).toEqual([
      { file: 'site/leaf.ts', specifier: 'node:fs', chain: ['site/main.ts', 'site/leaf.ts'] },
      { file: 'site/second-worker.ts', specifier: 'node:zlib', chain: ['site/main.ts', 'site/second-worker.ts'] },
      {
        file: 'packages/own/lib/part.js',
        specifier: 'node:crypto',
        chain: ['site/main.ts', 'packages/own/lib/part.js']
      },
      {
        file: 'packages/own/lib/deep/x.js',
        specifier: 'node:dns',
        chain: ['site/main.ts', 'packages/own/lib/deep/x.js']
      },
      { file: 'site/passed-on.ts', specifier: 'node:os', chain: ['site/main.ts', 'site/passed-on.ts'] },
      { file: 'site/worker.ts', specifier: 'node:path', chain: ['site/main.ts', 'site/worker.ts'] }
    ]);
    /* RED WHEN: a worker is followed as an ordinary import rather than recorded as an entry of its own. */
    expect(graph.entries).toEqual(['site/main.ts', 'site/second-worker.ts', 'site/worker.ts']);
  });

  it('DOES NOT COUNT A TYPE, AN INSTALLED PACKAGE OR A DYNAMIC IMPORT AS A STATIC NODE IMPORT', () => {
    /* RED WHEN: imports are read before the transform drops the type-only ones, or an installed `buffer` is taken for Node's. */
    expect(graph.staticNode.map((n) => n.file)).not.toContain('site/main.ts');
    /* RED WHEN: a dynamic import is filed as static, or is dropped instead of reported. */
    expect(graph.dynamicNode).toEqual([
      { file: 'site/main.ts', specifier: 'node:fs/promises', chain: ['site/main.ts'] }
    ]);
  });

  it('REPORTS WHAT IT CANNOT FOLLOW, AND READS node: AS NODE EVEN WHERE A PACKAGE OF THAT NAME EXISTS', () => {
    /* RED WHEN: an import that names no file, or a bare name that is not installed, is skipped silently -
     * which is how an alias the walker did not know would hide the files behind it. */
    expect(broken.unresolved).toEqual([
      { file: 'broken/main.ts', specifier: './missing.js' },
      { file: 'broken/main.ts', specifier: 'not-installed' }
    ]);
    /* RED WHEN: a `node:` specifier is looked up as the package of the bare name - `buffer` is installed in
     * this fixture, so `node:buffer` would then be taken for it. The bundler never does that. */
    expect(broken.staticNode.map((n) => n.specifier)).toEqual(['node:buffer']);
  });
});

describe('EVERY BROWSER BUILD IN THIS REPOSITORY', () => {
  const graphs = new Map<string, BuildGraph>();

  beforeAll(async () => {
    for (const b of BROWSER_BUILDS) graphs.set(b.name, await walkBuild(b, REPO));
  });

  const byName = (name: string): BuildGraph => {
    const g = graphs.get(name);
    if (g === undefined) throw new Error(`no build named ${name}`);
    return g;
  };

  it.each(BROWSER_BUILDS.map((b) => b.name))('%s REACHES NO STATIC IMPORT OF A NODE BUILT-IN', (name) => {
    /* RED WHEN: any file a page or worker of this build reaches imports a Node built-in as a value. */
    const found = byName(name).staticNode.map((n) => `${n.specifier} in ${n.chain.join(' -> ')}`);
    expect(found).toEqual([]);
  });

  it.each(BROWSER_BUILDS.map((b) => b.name))('%s REACHES NOTHING THE WALK COULD NOT FOLLOW', (name) => {
    /* RED WHEN: a script or an import names nothing the walk can find, so the refusal above answers for part of the graph. */
    expect(byName(name).unresolved).toEqual([]);
  });

  it.each(BROWSER_BUILDS.map((b) => b.name))('%s READS THE SHARED PACKAGE FROM ITS SOURCE', (name) => {
    /* RED WHEN: the walk takes the package's built files, which the bundler never serves, so what it finds is not the page's. */
    const shared = byName(name).files.filter((f) => f.startsWith('packages/core/'));
    expect(shared.length).toBeGreaterThan(0);
    expect(shared.filter((f) => !f.startsWith('packages/core/src/'))).toEqual([]);
  });

  it('NO BROWSER BUILD REACHES THE SERVER-SIDE LEDGER ADAPTER', () => {
    const ADAPTER = 'packages/core/src/midnight/ledger.ts';
    /* RED WHEN: the adapter moves and this goes on looking for it where it was, so it can find nothing. */
    expect(existsSync(join(REPO, ADAPTER))).toBe(true);
    /* RED WHEN: a browser file imports a value from the adapter, which is built for a server and may reach Node. */
    const reaching = BROWSER_BUILDS.filter((b) => byName(b.name).files.includes(ADAPTER)).map((b) => b.name);
    expect(reaching).toEqual([]);
  });

  it("THE APPLICATION'S PAGE IS WALKED THROUGH EVERY WORKER IT STARTS AND INTO THE VAULT BUILDER", () => {
    /* RED WHEN: workers stop being followed, so the refusals above answer for the page alone. */
    const g = byName('web');
    expect(g.entries).toEqual([
      'apps/web/src/main.ts',
      'packages/web-shared/src/vault-worker-entry.ts',
      /* The vault worker starts one of its own for each proof of a private deposit. */
      'packages/web-shared/src/vault-proof-worker-entry.ts'
    ]);
    expect(g.files).toEqual(
      expect.arrayContaining([
        'packages/web-shared/src/vault-builder.ts',
        'packages/core/src/midnight/vault-committee.ts',
        'packages/core/src/midnight/authority-replacement.ts'
      ])
    );
    /* RED WHEN: `midnight-identity`, linked into `node_modules` from this repository, stops being followed -
     * or is read from its built files, which no page is served - so its source would go unexamined. */
    expect(g.files).toEqual(
      expect.arrayContaining([identitySource('./profile/company-label'), identitySource('./network')])
    );
  });

  it('THE ONLY DYNAMIC NODE IMPORTS ARE THE TWO BEHIND THE DISK-BACKED KEY SOURCE', () => {
    /* RED WHEN: a dynamic import of a Node built-in enters the web app or the wallet besides these two, which sit inside
     * `fileKeyMaterialSource`, called by nothing a browser loads; or these two move. */
    for (const name of ['web', 'wallet']) {
      expect(byName(name).dynamicNode.map((n) => `${n.file} ${n.specifier}`)).toEqual([
        'packages/core/src/midnight/wasm-proving.ts node:fs/promises',
        'packages/core/src/midnight/wasm-proving.ts node:path'
      ]);
    }
  });

  it('THE LIST OF BUILDS IS EVERY VITE CONFIG, AND EACH LISTS EVERY PAGE IN ITS ROOT', () => {
    /* RED WHEN: a vite config is added at the root or under `apps/` without a line in `BROWSER_BUILDS`, or a
     * page is added to a build's root without being listed - its graph would otherwise never be walked. */
    const configs = [
      ...readdirSync(REPO).filter((n) => /^vite(\..+)?\.config\.ts$/.test(n)),
      ...readdirSync(join(REPO, 'apps'), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .flatMap((d) =>
          readdirSync(join(REPO, 'apps', d.name))
            .filter((n) => /^vite(\..+)?\.config\.ts$/.test(n))
            .map((n) => `apps/${d.name}/${n}`)
        )
    ].sort();
    expect(BROWSER_BUILDS.map((b) => b.config).sort()).toEqual(configs);
    for (const b of BROWSER_BUILDS) expect(b.pages).toEqual(pagesIn(b.root, REPO));
  });

  /** The scripts a build's pages name, relative to the repository root. */
  const pageScriptsOf = (build: BrowserBuild): string[] =>
    build.pages.flatMap((p) =>
      scriptsOf(readFileSync(join(REPO, p), 'utf8')).map((s) =>
        relative(REPO, join(REPO, dirname(p), s))
          .split('\\')
          .join('/')
      )
    );

  /** What a build's development server must pre-scan: its pages, and every worker entry its pages do not name. */
  const scanFor = (build: BrowserBuild, graph: BuildGraph): string[] =>
    [
      ...build.pages.map((p) => relative(build.root, p)),
      ...graph.entries.filter((e) => !pageScriptsOf(build).includes(e)).map((e) => relative(build.root, e))
    ].sort();

  /** The builds whose pages start a worker. */
  const withWorkers = (): BrowserBuild[] =>
    BROWSER_BUILDS.filter((b) => {
      const pageScripts = pageScriptsOf(b);
      return byName(b.name).entries.some((e) => !pageScripts.includes(e));
    });

  /* Builds whose pre-scan does not name a worker their pages start, each with why; an entry no longer true is refused below. */
  const LEFT_UNSCANNED: Record<string, string> = {
    wallet:
      "its configuration is the wallet's own and names no worker; the page reload this guards against is open there"
  };

  it('EVERY BUILD WHOSE PAGES START A WORKER IS HELD TO ITS PRE-SCAN, OR LISTED WITH WHY IT IS NOT', () => {
    /* RED WHEN: a build listed as left unscanned starts no worker any more - its entry would be excusing nothing.
     * And the application's page must still be seen to start workers, or the test below would be pinning nothing. */
    const names = withWorkers().map((b) => b.name);
    expect(Object.keys(LEFT_UNSCANNED).filter((n) => !names.includes(n))).toEqual([]);
    expect(names).toContain('web');
  });

  it.each(BROWSER_BUILDS.map((b) => b.name))(
    '%s: THE DEVELOPMENT SERVER PRE-SCANS EVERY PAGE AND EVERY WORKER IT STARTS',
    async (name) => {
      /* RED WHEN: a page or worker is left out of the pre-scan, so the development server finds its dependencies late and
       * reloads the page; or the configuration serves another root than the one listed. */
      const build = BROWSER_BUILDS.find((b) => b.name === name);
      if (build === undefined) throw new Error(`no browser build is named ${name}`);
      const { default: made } = await import(/* @vite-ignore */ join(REPO, build.config));
      /* A configuration given as a function is asked for its development settings. A network reached through a project
       * token has that setting read while it is made, so the process is given a stand-in value for the test. */
      const token = networkRecord(NETWORK).endpoints?.projectToken;
      if (token !== null && token !== undefined) vi.stubEnv(token.setting, 'a value only a test knows');
      const config = typeof made === 'function' ? await made({ command: 'serve', mode: 'development' }) : made;
      vi.unstubAllEnvs();
      expect(
        relative(REPO, resolve(REPO, config.root ?? '.'))
          .split('\\')
          .join('/')
      ).toBe(build.root);
      /* RED WHEN: a build answers a name with a module the walk does not follow. */
      expect(config.resolve?.alias ?? []).toEqual(build.alias);
      const entries: string[] | undefined = config.optimizeDeps?.entries;
      const scanned = [...(entries ?? [])].sort();
      if (!withWorkers().includes(build)) {
        if (entries !== undefined) expect(scanned).toEqual(build.pages.map((p) => relative(build.root, p)).sort());
        return;
      }
      if (Object.hasOwn(LEFT_UNSCANNED, name)) expect(scanned).not.toEqual(scanFor(build, byName(name)));
      else expect(scanned).toEqual(scanFor(build, byName(name)));
    }
  );
});
