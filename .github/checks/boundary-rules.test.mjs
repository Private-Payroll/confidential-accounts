// The import rules as eslint.config.mjs sets them, over a small workspace made in a temporary folder.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

import config from '../../eslint.config.mjs';
import { SOURCE_CONDITION } from '../../scripts/package-exports.ts';

const lint = createRequire(new URL('../../lint/package.json', import.meta.url));
const { ESLint } = lint('eslint');
const { parser } = lint('typescript-eslint');

const PINNED = 'the-pinned-one';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'boundary-rules-')));
after(() => rmSync(root, { recursive: true, force: true }));
const put = (path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
};
const packaged = (path, name, more = {}) => {
  put(`${path}/package.json`, {
    name,
    version: PINNED,
    exports: { './*': { [SOURCE_CONDITION]: './src/*', default: './lib/*' } },
    ...more
  });
  put(`${path}/src/index.ts`, 'export const a = 1;\n');
  put(`${path}/inner/kept.ts`, 'export const a = 1;\n');
  for (const file of ['testing/x', 'kit/x.test-support', 'kit/x.fixtures'])
    put(`${path}/src/${file}.ts`, 'export const a = 1;\n');
};
const folders = ['packages/core', 'packages/other', 'apps/one'];
put('package.json', { name: 'the-root', workspaces: folders, dependencies: { 'a-core': PINNED } });
put('src/service.ts', 'export const s = 1;\n');
packaged('packages/core', 'a-core', { devDependencies: { 'a-tool': PINNED } });
packaged('packages/other', 'an-other', { dependencies: { 'a-core': PINNED } });
packaged('apps/one', 'an-app', { devDependencies: { 'a-tool': PINNED } });
for (const name of ['a-tool', 'a-stranger']) {
  put(`node_modules/${name}/package.json`, { name, version: PINNED, main: 'index.js', types: 'index.d.ts' });
  put(`node_modules/${name}/index.js`, '');
  put(`node_modules/${name}/index.d.ts`, 'export type T = 1;\n');
}
symlinkSync(join(root, 'packages/core'), join(root, 'node_modules/a-core'));
symlinkSync(join(root, 'packages/other'), join(root, 'node_modules/an-other'));

const OURS = /^boundaries\//u;
const blocks = config.filter((b) => Object.keys(b.rules ?? {}).some((rule) => OURS.test(rule)));
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [{ files: ['**/*.{ts,mjs}'], languageOptions: { parser } }, ...blocks]
});
const found = async (filePath, code) => (await eslint.lintText(code, { filePath: join(root, filePath) }))[0].messages;
/** The rules that refuse one line, written in the file named. */
const refused = async (filePath, code) => (await found(filePath, code)).map((m) => m.ruleId);

const DECLARED = 'boundaries/names-declared-packages';
const BY_NAME = 'boundaries/names-no-other-package-by-path';
const RESOLVES = 'boundaries/names-resolve';
const NO_TEST = 'boundaries/names-no-test-file';
const NO_BROWSER = 'boundaries/names-no-browser-code';

/** Every way a file names a module, with the name put where the name goes. */
const forms = (name) => [
  `import '${name}';`,
  `import type { T } from '${name}';`,
  `export * from '${name}';`,
  `void import('${name}');`,
  `void import(\`${name}\`);`,
  `type T = import('${name}').T;`,
  `vi.mock('${name}');`,
  `void vi.importActual('${name}');`,
  `import.meta.resolve('${name}');`,
  `createRequire(import.meta.url)('${name}');`,
  `const load = createRequire(import.meta.url); load('${name}');`,
  `createRequire(import.meta.url).resolve('${name}');`,
  `export const alias = [{ find: 'x', replacement: '${name}' }];`
];

test('a package its package.json does not declare is refused in every form that names a module', async () => {
  const at = 'packages/other/src/x.ts';
  for (const line of forms('a-stranger')) assert.deepEqual(await refused(at, line), [DECLARED], line);
  for (const line of [...forms('a-core/index.js'), "import 'node:fs';", "import './index.js';", 'f(`a-stranger`);'])
    assert.deepEqual(await refused(at, line), [], line);
});

test('a sibling is held as any package is, and the root as a member is', async () => {
  assert.deepEqual(await refused('packages/core/src/x.ts', "import 'an-other/index.js';"), [DECLARED]);
  assert.deepEqual(await refused('src/x.ts', "import 'an-other/index.js';"), [DECLARED]);
  assert.deepEqual(await refused('src/x.ts', "import 'a-core/index.js';"), []);
});

test('a devDependency is enough for a test, a script and what stands beside a build, never for what ships', async () => {
  const line = "import 'a-tool';";
  assert.deepEqual(await refused('packages/core/src/x.ts', line), [DECLARED]);
  for (const at of ['packages/core/src/x.test.ts', 'packages/core/scripts/x.mjs', 'apps/one/helper.ts'])
    assert.deepEqual(await refused(at, line), [], at);
  assert.deepEqual(await refused('apps/one/src/x.ts', line), [DECLARED]);
});

test('no path leads into another package, nor from a member into the root', async () => {
  const at = 'packages/other/src/x.ts';
  for (const to of ['../../core/src/index.js', '../../../src/service.js'])
    for (const line of [
      ...forms(to),
      `new Worker(new URL('${to}', import.meta.url), { type: 'module' });`,
      `export const at = new URL('${to}', import.meta.url);`,
      `import.meta.glob('${to.replace('index', '*')}');`
    ])
      assert.deepEqual(await refused(at, line), [BY_NAME], line);
  assert.deepEqual(await refused(at, "import.meta.glob(['./*.ts', '../../core/src/*.ts']);"), [BY_NAME]);
  assert.deepEqual(await refused('src/x.ts', "import '../packages/core/src/index.js';"), [BY_NAME]);
  const folder = "export const at = new URL('../../../node_modules/a-stranger', import.meta.url);";
  assert.deepEqual(await refused(at, folder), [BY_NAME]);
  for (const own of ["import './index.js';", "new URL('../..', import.meta.url);", "import.meta.glob('./*.ts');"])
    assert.deepEqual(await refused(at, own), [], own);
});

test('a test may read a file of another package by its path, and start no worker from one', async () => {
  const at = 'packages/other/src/x.test.ts';
  const url = "new URL('../../core/src/index.ts', import.meta.url)";
  assert.deepEqual(await refused(at, `readFileSync(${url});`), []);
  assert.deepEqual(await refused(at, `new Worker(${url});`), [BY_NAME]);
});

test('a name that resolves to nothing is refused, in a script no typecheck reads as well', async () => {
  for (const name of ['left-out', 'a-core/nope/none.js', './none.js'])
    for (const at of ['packages/other/src/x.ts', 'packages/other/scripts/x.mjs'])
      assert.deepEqual(await refused(at, `import '${name}';`), [RESOLVES], `${name} in ${at}`);
  assert.deepEqual(await refused('packages/other/src/x.ts', "import 'virtual:made-by-the-build';"), []);
});

test('a refusal says what to write, and where', async () => {
  const said = async (at, line) => (await found(at, line))[0].message;
  const at = 'packages/other/src/x.ts';
  assert.match(
    await said(at, "import 'a-tool';"),
    new RegExp(`^packages/other/package.json does not declare a-tool: add "a-tool": "${PINNED}" there`, 'u')
  );
  assert.match(await said('packages/core/src/x.ts', "import 'a-tool';"), /move that line to dependencies/u);
  assert.match(await said(at, "import '../../core/src/index.js';"), /write a-core\/index\.js\.$/u);
  assert.match(await said(at, "import '../../core/inner/kept.js';"), /a-core, which exports no name for it: add one/u);
  assert.match(await said(at, "import '../../../src/service.js';"), /put what both use in a package under packages/u);
});

test('what ships takes a file only tests use by no name, no path and no form of import, and a test takes it', async () => {
  const at = 'packages/other/src/x.ts';
  const theirs = 'a-core/testing/x.js';
  const own = './testing/x.js';
  for (const name of [theirs, own, './kit/x.test-support.js', './kit/x.fixtures.js'])
    for (const line of [...forms(name), `new Worker(new URL('${name}', import.meta.url));`].filter(
      (l) => !(name === theirs && l.startsWith('new Worker'))
    )) {
      assert.deepEqual(await refused(at, line), [NO_TEST], line);
      assert.deepEqual(await refused('packages/other/src/x.test.ts', line), [], line);
    }
  assert.deepEqual(await refused(at, "import.meta.glob('./testing/*.ts');"), [NO_TEST]);
  assert.deepEqual(await refused(at, `readFileSync(new URL('${own}', import.meta.url));`), [NO_TEST]);
  assert.ok((await refused('apps/one/src/x.ts', "void import('@/testing/x');")).includes(NO_TEST));
  assert.match(
    (await found(at, `void import('${theirs}');`))[0].message,
    /^a-core\/testing\/x\.js is packages\/core\/src\/testing\/x\.ts, which only tests use: move/u
  );
});

test('the service, its scripts and the packages it runs take the browser code in no form of import, and tests take it', async () => {
  const theirs = 'vaults-web-shared/x.js';
  const held = async (at, line) => (await refused(at, line)).includes(NO_BROWSER);
  for (const line of forms(theirs)) {
    for (const at of [
      'src/x.ts',
      'scripts/x.mjs',
      ...['core', 'identity'].map((p) => `packages/${p}/src/x.ts`),
      'contracts/src/x.ts'
    ])
      assert.ok(await held(at, line), `${line} in ${at}`);
    for (const at of ['src/x.test.ts', 'packages/core/src/testing/x.ts', 'packages/other/src/x.ts'])
      assert.ok(!(await held(at, line)), `${line} in ${at}`);
  }
  assert.ok(!(await held('src/x.ts', "import 'a-core/index.js';")));
});

test("the wallet SDK's wallets are loaded by the files of the wallet's worker alone", async () => {
  const NO_WALLET = 'boundaries/names-no-wallet-of-the-sdk';
  const refuses = async (path, code) => (await refused(path, code)).filter((rule) => rule === NO_WALLET);
  put('apps/wallet/package.json', { name: 'a-wallet', version: PINNED });
  put('apps/wallet/src/chain/running-wallet.ts', 'export const a = 1;\n');
  const screen = 'apps/wallet/src/screens/x.ts';
  for (const code of [
    "import { WalletFacade } from '@midnightntwrk/wallet-sdk';",
    "import { type A, b } from '@midnightntwrk/wallet-sdk-facade';",
    "export * from '@midnightntwrk/wallet-sdk/shielded';",
    "await import('@midnightntwrk/wallet-sdk/capabilities/submission');",
    "import { a } from 'vaults-core/midnight/dust-registration.js';",
    "import { a } from '../chain/running-wallet.js';"
  ])
    assert.deepEqual(await refuses(screen, code), [NO_WALLET], code);
  for (const code of [
    "import type { WalletFacade } from '@midnightntwrk/wallet-sdk';",
    "import { DustAddress } from '@midnightntwrk/wallet-sdk-address-format';",
    "import { QueryRunner } from '@midnightntwrk/wallet-sdk-indexer-client/effect';",
    "import type { A } from '../chain/running-wallet.js';"
  ])
    assert.deepEqual(await refuses(screen, code), [], code);
  const worker = 'apps/wallet/src/chain/wallet-worker.ts';
  assert.deepEqual(await refuses(worker, "import { a } from './running-wallet.js';"), []);
});
