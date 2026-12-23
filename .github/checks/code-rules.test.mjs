// The value and error rules refuse what they name and pass what they allow, through ESLint's own rule tester.
/* eslint-disable code/no-version-literal -- its cases are the versions the rule refuses */

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

import config from '../../eslint.config.mjs';
import rules from '../../lint/code-rules.mjs';

const lintPackages = createRequire(new URL('../../lint/package.json', import.meta.url));
const { RuleTester } = lintPackages('eslint');
const tseslint = lintPackages('typescript-eslint');
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The error rule reads types, so its cases are typed by a small program of their own outside the repository.
const dir = mkdtempSync(join(tmpdir(), 'code-rules-'));
writeFileSync(join(dir, 'file.ts'), '');
writeFileSync(join(dir, 'pinned.ts'), "export const REFUSED = 'failed assert: not enough approvals yet';\n");
writeFileSync(
  join(dir, 'Account.compact'),
  'circuit approve(): [] {\n  assert(hasApprovals(p, n), "not enough approvals yet");\n}\n'
);
// Two packages imported by name: one of this workspace, linked, and one installed.
const refused =
  "export class Refused extends Error {}\nexport const REFUSED = 'failed assert: not enough approvals yet';\n";
const manifest = (name) => JSON.stringify({ name, exports: './index.ts' });
for (const [folder, name] of [
  ['packages/ours', 'ours'],
  ['node_modules/theirs', 'theirs']
]) {
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, 'package.json'), manifest(name));
  writeFileSync(join(dir, folder, 'index.ts'), refused);
}
symlinkSync(join(dir, 'packages/ours'), join(dir, 'node_modules/ours'));
writeFileSync(
  join(dir, 'tsconfig.json'),
  JSON.stringify({
    compilerOptions: { strict: true, lib: ['es2022'], module: 'esnext', moduleResolution: 'bundler' },
    include: ['*.ts']
  })
);
const typed = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    // Each case gives the file new text, which a single-run program, chosen when CI is set, would never read.
    parserOptions: { project: './tsconfig.json', tsconfigRootDir: dir, disallowAutomaticSingleRunInference: true }
  }
});
const filename = join(dir, 'file.ts');
after(() => rmSync(dir, { recursive: true }));

// RED WHEN a version in a string or a template passes, or a plain number, an address, an amount or an import does not.
new RuleTester().run('no-version-literal', rules.rules['no-version-literal'], {
  valid: [
    "export const a = '1.5';",
    "export const a = '10.0.0.1';",
    "export const a = '1.000.000';",
    "export * from './v1.2.3.js';",
    'export const a = `${1}.2.3`;'
  ],
  invalid: [
    "export const a = '0.21.0';",
    "export const a = 'v1.2.3-rc.3';",
    'export const a = `compactc 0.36.1 or later`;',
    "export const a = { runtime: '9.0.1' };"
  ].map((code) => ({ code, errors: [{ messageId: 'typed' }] }))
});

// RED WHEN the environment is read in one of these spellings and passes, or another object's `env` is refused.
const configured = config.find((block) => block.rules?.['no-restricted-syntax'] !== undefined);
const [, ...selectors] = configured.rules['no-restricted-syntax'];
new RuleTester({ languageOptions: { parser: tseslint.parser } }).run(
  'the environment is read in one file',
  lintPackages('eslint/use-at-your-own-risk').builtinRules.get('no-restricted-syntax'),
  {
    valid: [
      'export const a = settings.PORT;',
      'export const a = import.meta.env.DEV;',
      'export const a = options.env.PATH;',
      'const { pid } = process;\nexport const a = pid;',
      "import { cwd } from 'node:process';\nexport const a = cwd();"
    ].map((code) => ({ code, options: selectors })),
    invalid: [
      'export const a = process.env.PORT;',
      "export const a = process['env'].PORT;",
      'export const a = (env = process.env) => env;',
      'export const a = globalThis.process?.env?.PORT;',
      'export const a = (globalThis as { process?: { env?: Record<string, string> } }).process!.env;',
      'const { env } = process;\nexport const a = env;',
      "import { env } from 'node:process';\nexport const a = env;"
    ].map((code) => ({ code, options: selectors, errors: 1 }))
  }
);

const ours = 'class Refused extends Error {}\ndeclare const e: Refused;\n';
const theirs = 'declare const e: Error;\n';
// RED WHEN a library's message read by a regular expression, a search, a comparison or a switch passes, through
// String(), a fallback, a case change or a const; or when our own error class's text, or a message only shown, is refused.
typed.run('no-foreign-error-text', rules.rules['no-foreign-error-text'], {
  valid: [
    `${ours}export const a = e.message.includes('x');`,
    "import { Refused } from 'ours';\ndeclare const e: Refused;\nexport const a = e.message.includes('x');",
    `${theirs}export const a = 'refused: ' + e.message;`,
    `${theirs}console.log(e.message);`,
    `${theirs}const said = e.message;\nconsole.log(said);`
  ].map((code) => ({ code, filename })),
  invalid: [
    `${theirs}export const a = /no funds/u.test(e.message);`,
    `${theirs}export const a = e.message.includes('no funds');`,
    `${theirs}export const a = e.message === 'no funds';`,
    `${theirs}switch (e.message) { default: }`,
    "import { Refused } from 'theirs';\ndeclare const e: Refused;\nexport const a = e.message.includes('x');",
    'declare const e: unknown;\nexport const a = /x/u.test(String((e as Error)?.message ?? e));',
    "declare const e: unknown;\nexport const a = /x/u.test(String((e as { message?: unknown })?.message ?? ''));",
    `${theirs}export const a = e.message.toLowerCase().startsWith('no');`,
    `${theirs}const said = String(e.message);\nexport const a = /no funds/u.test(said);`,
    "interface WithMessage { message: string }\ndeclare const e: WithMessage;\nexport const a = e.message === 'x';",
    "type Failure = Error;\ndeclare const e: Failure;\nexport const a = e.message === 'x';"
  ].map((code) => ({ code, filename, errors: [{ messageId: 'text' }] }))
});

const contracts = [{ contracts: dir }];
const pinned = "const REFUSED = 'failed assert: not enough approvals yet';\n";
// RED WHEN a message compared with === or !== to a const of this repository holding the text the contract's runtime
// gives one of the contract's own asserts is refused; or any other text, form or comparison of it passes.
typed.run('no-foreign-error-text, the text the contract asserts', rules.rules['no-foreign-error-text'], {
  valid: [
    `${pinned}${theirs}export const a = e.message === REFUSED;`,
    `${pinned}${theirs}export const a = REFUSED !== e?.message;`,
    `import { REFUSED } from './pinned.js';\n${theirs}export const a = e.message === REFUSED;`,
    `import { REFUSED } from 'ours';\n${theirs}export const a = e.message === REFUSED;`
  ].map((code) => ({ code, filename, options: contracts })),
  invalid: [
    [`${pinned}${theirs}export const a = e.message === REFUSED;`, []],
    [`import { REFUSED } from 'theirs';\n${theirs}export const a = e.message === REFUSED;`, contracts],
    [`${theirs}export const a = e.message === 'failed assert: not enough approvals yet';`, contracts],
    [`${pinned}${theirs}export const a = e.message.includes(REFUSED);`, contracts],
    [`${pinned}${theirs}export const a = e.message.toLowerCase() === REFUSED;`, contracts],
    [`${pinned}${theirs}export const a = e.message == REFUSED;`, contracts],
    [`${pinned}${theirs}const said = e.message;\nexport const a = said === REFUSED;`, contracts],
    [`const REFUSED = 'not enough approvals yet';\n${theirs}export const a = e.message === REFUSED;`, contracts],
    [`const REFUSED = 'failed assert: no funds';\n${theirs}export const a = e.message === REFUSED;`, contracts],
    [
      `let REFUSED = 'failed assert: not enough approvals yet';\n${theirs}export const a = e.message === REFUSED;`,
      contracts
    ],
    [
      `${theirs}declare const REFUSED: 'failed assert: not enough approvals yet';\nexport const a = e.message === REFUSED;`,
      contracts
    ]
  ].map(([code, options]) => ({ code, filename, options, errors: [{ messageId: 'text' }] }))
});
