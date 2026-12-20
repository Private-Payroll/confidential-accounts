// Holds comments in shipped configuration, shell scripts and contracts to the rules for code: two lines a block at most,
// and no date or work id. Usage: node .github/checks/config-comments.mjs [file ...]   or   --list -

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { NOT_IN_A_COMMENT } from '../../lint/comment-rules.mjs';

const root = join(import.meta.dirname, '..', '..');
const ts = createRequire(join(root, 'lint', 'package.json'))('typescript');

// Comments start a line with # in these; a # later in a line is pattern or string text to some of their readers.
const HASH = /\.(ya?ml|sh)$|(^|\/)\.(gitignore|prettierignore|editorconfig|npmrc)$/;
// These two also take ; for a comment.
const SEMICOLON = /(^|\/)\.(editorconfig|npmrc)$/;
// TypeScript reads its configuration with comments.
const JSONC = /(^|\/)tsconfig[^/]*\.json$/;
// A contract's comments and one-line quoted strings read as TypeScript's scanner reads them; a string broken across
// lines ends at the line's end there, so its later lines are refused as comments, never passed.
const COMPACT = /\.compact$/;
const DIRECTIVE = /^\s*(?:shellcheck\s|prettier-ignore\b)/;
// A file's opening licence block is exempt, as it is for code.
const LICENCE = /licen[cs]e|copyright|SPDX/i;

export const isChecked = (path) => HASH.test(path) || JSONC.test(path) || COMPACT.test(path);

// Each block of comments as [first line, its text lines]; lines next to each other join one block.
const hashBlocks = (path, text) => {
  const blocks = [];
  text.split('\n').forEach((line, i) => {
    const m = (SEMICOLON.test(path) ? /^\s*[#;](.*)$/ : /^\s*#(.*)$/).exec(line);
    if (!m || (i === 0 && line.startsWith('#!')) || DIRECTIVE.test(m[1])) return;
    const said = m[1].replace(/^#*/, '').trim();
    const last = blocks.at(-1);
    if (last && last.end === i - 1) Object.assign(last, { end: i, lines: [...last.lines, said] });
    else blocks.push({ start: i + 1, end: i, lines: [said] });
  });
  return blocks;
};

const scannedBlocks = (text) => {
  const blocks = [];
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const lineOf = (pos) => text.slice(0, pos).split('\n').length;
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    const single = kind === ts.SyntaxKind.SingleLineCommentTrivia;
    if (!single && kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
    const said = scanner
      .getTokenText()
      .replace(/^\/[/*]|\*\/$/g, '')
      .split('\n')
      .map((l) => l.replace(/^\s*\*?/, '').trim());
    const start = lineOf(scanner.getTokenStart());
    const last = blocks.at(-1);
    if (single && last?.single && last.end === start - 1)
      Object.assign(last, { end: start, lines: [...last.lines, ...said] });
    else blocks.push({ start, end: start + said.length - 1, single, lines: said });
  }
  return blocks;
};

/** Every comment in `text` that breaks the rules, as `line: what`; empty when the file may ship. */
export const problems = (path, text) => {
  const out = [];
  const blocks = JSONC.test(path) || COMPACT.test(path) ? scannedBlocks(text) : hashBlocks(path, text);
  for (const [i, { start, lines }] of blocks.entries()) {
    if (i === 0 && LICENCE.test(lines.join('\n'))) continue;
    const said = lines.filter(Boolean);
    if (said.length > 2) out.push(`${start}: a comment block of ${said.length} lines; keep it to two`);
    for (const [what, re] of NOT_IN_A_COMMENT)
      if (re.test(said.join('\n'))) out.push(`${start}: a comment carrying ${what}`);
  }
  return out;
};

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const files = (args[0] === '--list' ? readFileSync(0, 'utf8').split('\n') : args).filter(isChecked);
  let bad = 0;
  for (const f of files) {
    for (const p of problems(f, readFileSync(join(root, f), 'utf8'))) {
      console.error(`${f}:${p}`);
      bad += 1;
    }
  }
  console.log(`${files.length} files read, ${bad} comments to fix`);
  process.exit(bad === 0 && files.length > 0 ? 0 : 1);
}
