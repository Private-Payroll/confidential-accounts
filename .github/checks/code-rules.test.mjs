// The value and error rules refuse what they name and pass what they allow, through ESLint's own rule tester.
/* eslint-disable code/no-version-literal -- its cases are the versions the rule refuses */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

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
writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, lib: ['es2022'] } }));
const typed = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { project: './tsconfig.json', tsconfigRootDir: dir } }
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

const ours = 'class Refused extends Error {}\ndeclare const e: Refused;\n';
const theirs = 'declare const e: Error;\n';
// RED WHEN a library's message read by a regular expression, a search, a comparison or a switch passes, through
// String(), a fallback, a case change or a const; or when our own error class's text, or a message only shown, is refused.
typed.run('no-foreign-error-text', rules.rules['no-foreign-error-text'], {
  valid: [
    `${ours}export const a = e.message.includes('x');`,
    `${theirs}export const a = 'refused: ' + e.message;`,
    `${theirs}console.log(e.message);`,
    `${theirs}const said = e.message;\nconsole.log(said);`
  ].map((code) => ({ code, filename })),
  invalid: [
    `${theirs}export const a = /no funds/u.test(e.message);`,
    `${theirs}export const a = e.message.includes('no funds');`,
    `${theirs}export const a = e.message === 'no funds';`,
    `${theirs}switch (e.message) { default: }`,
    'declare const e: unknown;\nexport const a = /x/u.test(String((e as Error)?.message ?? e));',
    "declare const e: unknown;\nexport const a = /x/u.test(String((e as { message?: unknown })?.message ?? ''));",
    `${theirs}export const a = e.message.toLowerCase().startsWith('no');`,
    `${theirs}const said = String(e.message);\nexport const a = /no funds/u.test(said);`,
    "interface WithMessage { message: string }\ndeclare const e: WithMessage;\nexport const a = e.message === 'x';",
    "type Failure = Error;\ndeclare const e: Failure;\nexport const a = e.message === 'x';"
  ].map((code) => ({ code, filename, errors: [{ messageId: 'text' }] }))
});
