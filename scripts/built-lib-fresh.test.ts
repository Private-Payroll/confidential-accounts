import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { sharedPackageNotBuilt } from 'vaults-web-shared/shared-package-not-built';
import { describe, expect, it } from 'vitest';

import { builtPackages, staleFilesOf, staleLibRefusal } from './built-lib-fresh.js';
import { SOURCE_CONDITION } from './package-exports.js';

const CHECKOUT = join(import.meta.dirname, '..');
const BUILD = join(CHECKOUT, 'scripts', 'build-library.mjs');

const write = (path: string, text = 'export const a = 1;\n', seconds = 1000): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  utimesSync(path, seconds, seconds);
};
/** A repository with one package named by its built files alone, and one whose exports name its source too. */
const aRepository = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'built-lib-'));
  const settings = {
    compilerOptions: {
      outDir: 'lib',
      rootDir: 'src',
      module: 'ESNext',
      target: 'ES2022',
      resolveJsonModule: true,
      types: []
    },
    include: ['src/**/*.ts', 'src/**/*.json'],
    exclude: ['src/**/*.test.ts']
  };
  for (const [name, target] of [
    ['built', './lib/*'],
    ['both', { [SOURCE_CONDITION]: './src/*', default: './lib/*' }]
  ] as const) {
    write(join(root, name, 'package.json'), JSON.stringify({ name: `a-${name}`, exports: { './*': target } }));
    write(join(root, name, 'tsconfig.build.json'), JSON.stringify(settings));
    write(join(root, name, 'src', 'index.ts'));
    write(join(root, name, 'lib', 'index.js'), '', 2000);
  }
  write(join(root, 'plain', 'package.json'), JSON.stringify({ name: 'a-plain' }));
  write(join(root, 'package.json'), JSON.stringify({ workspaces: ['built', 'both', 'plain'] }));
  return root;
};
const build = (packageRoot: string) =>
  spawnSync(process.execPath, [BUILD], {
    cwd: packageRoot,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(CHECKOUT, 'node_modules', '.bin')}${delimiter}${process.env.PATH ?? ''}` }
  });

describe("a package's built library is what its source builds", () => {
  it('names a source file whose built file is older or missing, and a built file whose source is gone, and nothing else', () => {
    const at = join(aRepository(), 'built');
    write(join(at, 'src', 'index.test.ts'), undefined, 3000);
    write(join(at, 'src', 'data.json'), '{}');
    write(join(at, 'lib', 'data.json'), '{}', 2000);
    /* RED WHEN: a file the build's own settings leave out is asked for, so every run is refused. */
    expect(staleFilesOf(at)).toEqual([]);
    write(join(at, 'src', 'index.ts'), undefined, 3000);
    write(join(at, 'src', 'data.json'), '{}', 3000);
    write(join(at, 'src', 'never-built.ts'));
    write(join(at, 'lib', 'renamed.js'), '');
    /* RED WHEN: a changed, new, renamed or deleted source file is passed over, so what loads the library runs other code. */
    expect(staleFilesOf(at)).toEqual([
      'data.json',
      'index.ts',
      'lib/renamed.js, whose source is gone',
      'never-built.ts'
    ]);
  });

  it('reads the built packages off the manifests, and refuses by name with the command that builds each', () => {
    const root = aRepository();
    /* RED WHEN: a member that builds a library is left out, or one that builds none is asked for one. */
    expect(builtPackages(root)).toEqual([
      { folder: 'built', name: 'a-built', sourceNamed: false },
      { folder: 'both', name: 'a-both', sourceNamed: true }
    ]);
    expect(staleLibRefusal(root)).toBeNull();
    write(join(root, 'both', 'src', 'index.ts'), undefined, 3000);
    /* RED WHEN: the refusal names neither the package, the file nor what builds it. */
    expect(staleLibRefusal(root)).toMatch(/^both\/lib .*\(index\.ts\).*`npm run build -w a-both`/u);
  });

  it('prints the folder of each built package, for what builds them all', () => {
    const run = spawnSync(process.execPath, [join(CHECKOUT, 'scripts', 'built-lib-fresh.ts'), '--folders'], {
      encoding: 'utf8'
    });
    /* RED WHEN: the step that builds the libraries is told of others than the ones a stale copy is refused for. */
    expect(run.stdout.trim().split('\n')).toEqual(builtPackages(CHECKOUT).map((p) => p.folder));
  });

  it('stops a test run only for a package the tests load built', async () => {
    const { default: setup } = await import('./built-lib-fresh.globalSetup.js');
    const root = aRepository();
    write(join(root, 'both', 'src', 'index.ts'), undefined, 3000);
    /* RED WHEN: a run is refused for a package its tests read from source, for a reason that is not true. */
    expect(() => {
      setup(undefined, root);
    }).not.toThrow();
    write(join(root, 'built', 'src', 'index.ts'), undefined, 3000);
    /* RED WHEN: tests run a library from before the last change to its source. */
    expect(() => {
      setup(undefined, root);
    }).toThrow(/built\/lib/u);
  });

  it('is asked before any test runs, and before anything starts whose configuration loads a library', async () => {
    const config = (await import('../vitest.config.ts')).default;
    /* RED WHEN: the check is not wired in before the tests. */
    expect([config.test?.globalSetup].flat()).toContain('./scripts/built-lib-fresh.globalSetup.ts');
    const { scripts }: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(join(CHECKOUT, 'package.json'), 'utf8')
    );
    const vite = Object.keys(scripts).filter((n) => /(^|\s)vite /u.test(scripts[n]!) || n === 'dev');
    expect(vite.sort()).toEqual(['dev', 'wallet', 'wallet:build']);
    for (const name of vite) expect(scripts[`pre${name}`], name).toBe('node scripts/built-lib-fresh.ts');
    /* RED WHEN: a script runs the service's code from the built files, which may be from before a change. */
    const tsx = Object.values(scripts).filter((s) => /\btsx\b/u.test(s));
    expect(tsx.length).toBeGreaterThan(3);
    expect(tsx.filter((s) => !s.includes(`--conditions=${SOURCE_CONDITION} `))).toEqual([]);
  });

  /* RED WHEN: this checkout's own libraries are not what their source builds, and the check says nothing. */
  it('answers for this checkout as a program', () => {
    const refusal = staleLibRefusal(CHECKOUT);
    const run = spawnSync(process.execPath, [join(CHECKOUT, 'scripts', 'built-lib-fresh.ts')], { encoding: 'utf8' });
    expect([run.status, run.stderr.trim()]).toEqual(refusal === null ? [0, ''] : [1, refusal]);
  });
});

describe('the build leaves in the library only what it wrote', () => {
  it('takes out what a renamed source left, and leaves the library as it was when it fails', () => {
    const at = join(aRepository(), 'built');
    expect(build(at).status).toBe(0);
    write(join(at, 'lib', 'renamed.js'), '');
    write(join(at, 'lib', '.DS_Store'), '');
    /* RED WHEN: a module whose source is gone stays in the library and goes on loading by name. */
    expect([build(at).status, existsSync(join(at, 'lib', 'renamed.js'))]).toEqual([0, false]);
    expect([existsSync(join(at, 'lib', 'index.js')), existsSync(join(at, 'lib', '.DS_Store'))]).toEqual([true, true]);
    write(join(at, 'src', 'index.ts'), 'export const a: = 2;\n');
    const failed = build(at);
    /* RED WHEN: a failed build empties or rewrites the library, or says nothing of why. */
    expect([failed.status === 0, failed.stderr.includes('index.ts')]).toEqual([false, true]);
    expect(readFileSync(join(at, 'lib', 'index.js'), 'utf8')).toContain('a = 1');
  });

  it('does the same where lib/ is a link to another folder', () => {
    const at = join(aRepository(), 'built');
    const real = join(dirname(at), 'real-lib');
    mkdirSync(real);
    renameSync(join(at, 'lib'), join(at, 'lib-before'));
    symlinkSync(real, join(at, 'lib'));
    write(join(real, 'renamed.js'), '');
    const run = build(at);
    /* RED WHEN: a linked lib/ is refused as written to nowhere, or keeps the module whose source is gone. */
    expect([run.status, existsSync(join(real, 'index.js')), existsSync(join(real, 'renamed.js'))]).toEqual([
      0,
      true,
      false
    ]);
  });

  it('refuses a build that wrote nothing into the library, and takes nothing out of it', () => {
    const at = join(aRepository(), 'built');
    const settings = JSON.parse(readFileSync(join(at, 'tsconfig.build.json'), 'utf8'));
    settings.compilerOptions.outDir = 'elsewhere';
    write(join(at, 'tsconfig.build.json'), JSON.stringify(settings));
    const run = build(at);
    /* RED WHEN: settings that build elsewhere empty the library and pass for a build. */
    expect([run.status === 0, existsSync(join(at, 'elsewhere', 'index.js'))]).toEqual([false, true]);
    expect(run.stderr).toMatch(/wrote nothing into lib\//u);
    expect(existsSync(join(at, 'lib', 'index.js'))).toBe(true);
  });
});

describe('a configuration that loads the shared package before it is built', () => {
  it('says how to build it, and passes any other failure on', () => {
    for (const folder of ['core', 'identity']) {
      const url = pathToFileURL(join(CHECKOUT, 'packages', folder, 'lib', 'x.js')).href;
      const missing = Object.assign(new Error('Cannot find module'), { code: 'ERR_MODULE_NOT_FOUND', url });
      const { name } = JSON.parse(readFileSync(join(CHECKOUT, 'packages', folder, 'package.json'), 'utf8'));
      /* RED WHEN: a person meets the loader's own error, or is told to build another library than the missing one. */
      expect(() => sharedPackageNotBuilt(missing)).toThrow(`npm run build -w ${name}\``);
    }
    /* RED WHEN: a fault in a library, or a package not installed, is reported as a build that was not run. */
    for (const other of [new Error('something else'), Object.assign(new Error('x'), { code: 'ERR_MODULE_NOT_FOUND' })])
      expect(() => sharedPackageNotBuilt(other)).toThrow(other);
  });

  /* RED WHEN: either configuration file asks for the package where its absence cannot be caught. */
  it.each(['this-builds-account-keys', 'project-token'])('%s.ts says so where the package has no library', (file) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'no-core-lib-')));
    mkdirSync(join(root, 'node_modules', 'vaults-core'), { recursive: true });
    write(
      join(root, 'node_modules', 'vaults-core', 'package.json'),
      JSON.stringify({ name: 'vaults-core', type: 'module', exports: { './*': './lib/*' } })
    );
    symlinkSync(join(CHECKOUT, 'contracts'), join(root, 'node_modules', 'vaults-contracts'));
    symlinkSync(join(CHECKOUT, 'packages', 'web-shared'), join(root, 'node_modules', 'vaults-web-shared'));
    write(join(root, 'package.json'), '{"type":"module"}');
    write(join(root, `${file}.ts`), readFileSync(join(CHECKOUT, 'apps', 'wallet', `${file}.ts`), 'utf8'));
    const run = spawnSync(process.execPath, [join(root, `${file}.ts`)], { encoding: 'utf8' });
    expect(run.stderr).toMatch(/npm run build -w vaults-core/u);
  });

  /* RED WHEN: a browser build's configuration imports a built library at its top, so its absence says nothing to do. */
  it.each(['web', 'wallet'])('the configuration of the %s build catches every library it loads', (app) => {
    const text = readFileSync(join(CHECKOUT, 'apps', app, 'vite.config.ts'), 'utf8');
    const built = builtPackages(CHECKOUT).map((p) => p.name);
    const quoted = [...text.matchAll(/'([^'\n]+)'/gu)].map((m) => m[1]!);
    const loaded = quoted.filter((name) => built.some((library) => name.startsWith(`${library}/`)));
    expect(loaded.length).toBeGreaterThan(0);
    const unspaced = text.replace(/\s+/gu, '');
    for (const name of loaded) expect(unspaced).toContain(`awaitimport('${name}').catch(sharedPackageNotBuilt)`);
  });
});
