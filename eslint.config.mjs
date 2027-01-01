// The lint rules for every TypeScript and JavaScript file, loaded from lint/, the linter's own install with the
// TypeScript release its type-aware rules support.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { WALLET_SOURCE } from './apps/wallet/bundler-aliases.ts';
import boundaries from './lint/boundary-rules.mjs';
import code from './lint/code-rules.mjs';
import comments from './lint/comment-rules.mjs';
import { NOT_SHIPPED, TESTS } from './lint/shipped.mjs';
import { TYPED_BY_WALLET_CONFIG } from './lint/typed-by-wallet.mjs';
import { WALLET_WORKER_SIDE } from './lint/wallet-worker-side.mjs';
import { SOURCE_CONDITION } from './scripts/package-exports.ts';

const harness = JSON.parse(readFileSync(new URL('./lint/harness-reaches.json', import.meta.url), 'utf8'));
const lintPackages = createRequire(new URL('./lint/package.json', import.meta.url));
const { defineConfig } = lintPackages('eslint/config');
const js = lintPackages('@eslint/js');
const tseslint = lintPackages('typescript-eslint');
const prettierConfig = lintPackages('eslint-config-prettier');
const simpleImportSort = lintPackages('eslint-plugin-simple-import-sort');
const unusedImports = lintPackages('eslint-plugin-unused-imports');
const reactHooks = lintPackages('eslint-plugin-react-hooks');
const importX = lintPackages('eslint-plugin-import-x');
const globals = lintPackages('globals');

const root = import.meta.dirname;

// Typed by tsconfig.scripts.json: the scripts, the contracts and their tests, and the two Vitest files.
const TYPED_BY_SCRIPTS_CONFIG = ['scripts/**/*.ts', 'contracts/**/*.ts', 'vitest.config.ts', 'vitest.projects.ts'];
// In no TypeScript configuration: linted without type information, so the promise rules do not reach them.
const UNTYPED = ['**/*.mjs'];

// The root project's files and every member's.
const WORKSPACE = ['{src,scripts,contracts,packages,apps}/**/*.{ts,tsx,mts,mjs}', '*.config.ts'];

// `process.env` under its own name or as a property such as `globalThis.process`, through any cast, and taken apart or imported.
const NO_ENVIRONMENT_READ = [
  'MemberExpression:matches([property.name="env"], [property.value="env"]):matches([object.name="process"], [object.property.name="process"], [object.expression.name="process"], [object.expression.property.name="process"])',
  'VariableDeclarator[init.name="process"] > ObjectPattern > Property[key.name="env"]',
  'ImportDeclaration[source.value=/^(node:)?process$/] > ImportSpecifier[imported.name="env"]'
].map((selector) => ({
  selector,
  message: "A read of the process's environment; take the setting from src/settings.ts, and add it there."
}));

// A store of the browser reached as a property, through any cast, or taken apart.
const STORES_OF_THE_BROWSER = ['indexedDB', 'localStorage', 'sessionStorage', 'BroadcastChannel'];
const NO_STORE_OF_THE_BROWSER = [
  'MemberExpression:matches([property.name=/^(indexedDB|localStorage|sessionStorage|BroadcastChannel|caches)$/], [property.value=/^(indexedDB|localStorage|sessionStorage|BroadcastChannel|caches)$/])',
  'ObjectPattern > Property[key.name=/^(indexedDB|localStorage|sessionStorage|BroadcastChannel|caches)$/]',
  'MemberExpression[property.name="storage"]:matches([object.name="navigator"], [object.property.name="navigator"], [object.expression.name="navigator"], [object.expression.property.name="navigator"])',
  'VariableDeclarator:matches([init.name="navigator"], [init.property.name="navigator"]) > ObjectPattern > Property[key.name="storage"]'
].map((selector) => ({
  selector,
  message: 'The browser keeps things through the store of midnight-identity alone; declare a kind of record there.'
}));

export default defineConfig(
  {
    // A stale disable comment hides nothing but says it does.
    linterOptions: { reportUnusedDisableDirectives: 'error' }
  },
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/*.d.ts',
      // Built output, generated code and compiler output that the tests read as it was written.
      'packages/identity/lib/**',
      'packages/core/lib/**',
      'contracts/managed*/**',
      'contracts/fixtures/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...tseslint.configs.stylistic,
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.mts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      // A cast the compiler cannot check, such as one that narrows a type.
      '@typescript-eslint/no-unsafe-type-assertion': 'error'
    }
  },
  {
    files: TYPED_BY_SCRIPTS_CONFIG,
    languageOptions: {
      parserOptions: { projectService: false, project: 'tsconfig.scripts.json', tsconfigRootDir: root }
    }
  },
  {
    files: TYPED_BY_WALLET_CONFIG,
    languageOptions: {
      parserOptions: { projectService: false, project: 'apps/wallet/tsconfig.json', tsconfigRootDir: root }
    }
  },
  {
    files: UNTYPED,
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: globals.node }
  },
  {
    plugins: { 'simple-import-sort': simpleImportSort, 'unused-imports': unusedImports, comments, code },
    rules: {
      'code/no-version-literal': 'error',
      'code/no-foreign-error-text': ['error', { contracts: `${root}/contracts/src` }],
      'comments/at-most-two-lines': 'error',
      'comments/no-dates-or-ids': 'error',
      'comments/disable-needs-reason': 'error',
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'error',
        { vars: 'all', varsIgnorePattern: '^_', args: 'after-used', argsIgnorePattern: '^_' }
      ],
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-require-imports': 'error',
      // A function declaration and a type are hoisted, so using one above its line is safe; a const, a let or a
      // class read before its line throws.
      'no-use-before-define': 'off',
      '@typescript-eslint/no-use-before-define': [
        'error',
        { functions: false, classes: true, variables: true, typedefs: false }
      ],
      'no-shadow': 'off',
      '@typescript-eslint/no-shadow': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }]
    }
  },
  {
    // The root project and every member import what their own package.json declares, and another package by name.
    files: WORKSPACE,
    plugins: { boundaries },
    settings: {
      'import-x/resolver-next': [
        importX.createNodeResolver({
          extensions: ['.ts', '.tsx', '.mts', '.mjs', '.js', '.json'],
          extensionAlias: { '.js': ['.ts', '.tsx', '.js'], '.mjs': ['.mts', '.mjs'] },
          conditionNames: [SOURCE_CONDITION, 'types', 'import', 'node', 'default'],
          alias: { [WALLET_SOURCE.find]: [WALLET_SOURCE.replacement] }
        })
      ]
    },
    rules: {
      'boundaries/names-declared-packages': [
        'error',
        { devDependencies: NOT_SHIPPED, optionalDependencies: false, includeInternal: true, includeTypes: true }
      ],
      'boundaries/names-resolve': ['error', { includeTypes: true }]
    }
  },
  {
    // Nothing reaches another package by path, but the tests listed as starting the service by its folder.
    files: WORKSPACE,
    ignores: Object.keys(harness.tests),
    rules: { 'boundaries/names-no-other-package-by-path': 'error' }
  },
  {
    // A test reads another package's artifacts from disk; what ships, builds or starts the product finds them by name.
    files: WORKSPACE,
    ignores: TESTS,
    rules: { 'boundaries/names-no-other-package-by-path': ['error', { files: true }] }
  },
  {
    // Nothing that is not itself a test takes a file only tests use, by name, by path, or by an import made as it runs.
    files: WORKSPACE,
    ignores: TESTS,
    rules: { 'boundaries/names-no-test-file': 'error' }
  },
  {
    // What a screen loads never holds the wallet SDK's wallets: they run in the wallet's worker.
    files: ['apps/wallet/src/**/*.{ts,tsx}'],
    ignores: TESTS,
    rules: { 'boundaries/names-no-wallet-of-the-sdk': ['error', { worker: WALLET_WORKER_SIDE }] }
  },
  {
    // The service, what it runs and the scripts that start it take what they share with the browser from packages/core.
    files: ['{src,scripts,contracts,packages/core,packages/identity}/**/*.{ts,mts,mjs}'],
    ignores: TESTS,
    rules: { 'boundaries/names-no-browser-code': 'error' }
  },
  {
    // The service's settings are parsed in one file, which every other shipped file takes them from.
    files: ['{src,packages/*/src,apps/*/src}/**/*.{ts,tsx,mts,mjs}'],
    ignores: [...TESTS, 'src/settings.ts'],
    rules: { 'no-restricted-syntax': ['error', ...NO_ENVIRONMENT_READ] }
  },
  {
    // What the browser keeps is kept by the wallet's store, so that a forget and a full browser reach all of it.
    files: ['{apps/*,packages/identity,packages/web-shared}/src/**/*.{ts,tsx}'],
    ignores: [
      ...TESTS,
      'packages/identity/src/store/**',
      // Plain choices of how a page looks, read while it is drawn.
      'apps/wallet/src/shell/prefs.ts',
      'apps/web/src/preferences.ts',
      'apps/web/src/adapters/kept-{folds,skips}.ts',
      // The converter's page keeps its payments at an address of its own, where there is no wallet and nothing to forget.
      'apps/converter/src/kept.ts'
    ],
    rules: {
      'no-restricted-globals': ['error', ...STORES_OF_THE_BROWSER, 'caches'],
      'no-restricted-syntax': ['error', ...NO_ENVIRONMENT_READ, ...NO_STORE_OF_THE_BROWSER]
    }
  },
  {
    // Public key files alone, which the browser may lose: the wallet's store empties them when it needs the room.
    files: ['apps/wallet/src/chain/keys-kept-by-the-browser.ts'],
    rules: { 'no-restricted-globals': ['error', ...STORES_OF_THE_BROWSER] }
  },
  {
    // The toolchain's versions are pinned in this one file, and read from it everywhere else.
    files: ['.github/checks/toolchain.mjs'],
    rules: { 'code/no-version-literal': 'off' }
  },
  {
    files: ['apps/**/*.ts', 'apps/**/*.tsx', 'packages/ui/**/*.ts', 'packages/ui/**/*.tsx'],
    ...reactHooks.configs.flat.recommended,
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      // A missing dependency leaves an effect reading a stale value, so it is an error, not a warning.
      'react-hooks/exhaustive-deps': 'error'
    }
  },
  prettierConfig
);
