// Rules for values and errors in shipped code: a version is read from where it is published, and a library's error is
// told apart by its type or code, never by its text.

import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const { NodeFlags, SymbolFlags, TypeFlags, isStringLiteral, isVariableDeclaration } = createRequire(
  new URL('./package.json', import.meta.url)
)('typescript');

// Three numbered parts, an optional leading v and pre-release, not inside a longer dotted number such as an address.
const VERSION = /(?<![\w.])v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?(?!\.?\d)/;
const TEXT_SEARCHES = new Set(['includes', 'startsWith', 'endsWith', 'match', 'matchAll', 'search', 'indexOf']);
const COMPARISONS = new Set(['===', '!==', '==', '!=']);
const WRAPPERS = new Set(['ChainExpression', 'TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression']);
const KEEPS_THE_TEXT = new Set(['toLowerCase', 'toUpperCase', 'trim', 'toString']);

const memberName = (node) => (node?.type === 'MemberExpression' && !node.computed ? node.property.name : undefined);

const outerOf = (node) => {
  let n = node;
  while (WRAPPERS.has(n.parent?.type)) n = n.parent;
  return n;
};

// The outermost expression that is still the message's text: through a fallback, String(), a case change or a template.
const textOf = (node) => {
  let n = outerOf(node);
  for (;;) {
    const p = n.parent;
    const member = p?.type === 'MemberExpression' && p.object === n ? outerOf(p) : undefined;
    if (p?.type === 'LogicalExpression' || (p?.type === 'ConditionalExpression' && p.test !== n)) n = outerOf(p);
    else if (p?.type === 'CallExpression' && p.callee.type === 'Identifier' && p.callee.name === 'String')
      n = outerOf(p);
    else if (p?.type === 'TemplateLiteral') n = outerOf(p);
    else if (KEEPS_THE_TEXT.has(memberName(p)) && member.parent?.type === 'CallExpression') n = outerOf(member.parent);
    else return n;
  }
};

// How the message is read as text, here or through a const it is kept in, or undefined when it is only passed on.
const textUse = (message, sourceCode) => {
  const node = textOf(message);
  const parent = node.parent;
  if (parent?.type === 'VariableDeclarator' && parent.init === node && parent.parent.kind === 'const') {
    const [kept] = sourceCode.getDeclaredVariables(parent);
    for (const ref of kept?.references ?? []) {
      const how = textUse(ref.identifier, sourceCode);
      if (how) return how;
    }
    return undefined;
  }
  if (parent?.type === 'MemberExpression' && parent.object === node && TEXT_SEARCHES.has(memberName(parent)))
    return outerOf(parent).parent?.type === 'CallExpression' ? `.${memberName(parent)}()` : undefined;
  if (parent?.type === 'CallExpression' && parent.arguments.includes(node)) {
    if (['test', 'exec'].includes(memberName(parent.callee))) return 'a regular expression';
  }
  if (parent?.type === 'BinaryExpression' && COMPARISONS.has(parent.operator)) return 'a comparison';
  if (parent?.type === 'SwitchStatement' && parent.discriminant === node) return 'a switch';
  return undefined;
};

// An error class declared in this repository's own files; a library's, a built-in's, any other shape, or no type at
// all is not ours.
const declaredHere = (type, program) => {
  const parts = (type.isUnion() ? type.types : [type]).filter(
    (t) => !(t.flags & (TypeFlags.Null | TypeFlags.Undefined))
  );
  return (
    parts.length > 0 &&
    parts.every((t) => {
      const symbol = t.getSymbol();
      const declarations = symbol?.declarations ?? [];
      return (
        Boolean(symbol && symbol.flags & SymbolFlags.Class) &&
        declarations.length > 0 &&
        declarations.every((d) => {
          const file = d.getSourceFile();
          return !program.isSourceFileFromExternalLibrary(file) && !program.isSourceFileDefaultLibrary(file);
        })
      );
    })
  );
};

// The texts the contract runtime gives the asserts in the contract sources under `dir`, read once per directory.
const ASSERT = /\bassert\s*\([^;]*?,\s*"([^"\\]*)"\s*\)\s*;/gu;
const asserted = new Map();
const assertedIn = (dir) => {
  if (!asserted.has(dir)) {
    const sources = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.compact'));
    const texts = sources.flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(ASSERT)]);
    asserted.set(dir, new Set(texts.map((m) => `failed assert: ${m[1]}`)));
  }
  return asserted.get(dir);
};

// `message === NAME` or `!==`, where NAME is a string const of this repository holding exactly the text one of the
// contract's own asserts is refused with: that text is the contract's, so the comparison is not on foreign text.
const comparedToAnAssert = (message, services, texts) => {
  const node = outerOf(message);
  const p = node.parent;
  if (p?.type !== 'BinaryExpression' || !['===', '!=='].includes(p.operator)) return false;
  const other = p.left === node ? p.right : p.left;
  if (other.type !== 'Identifier') return false;
  const checker = services.program.getTypeChecker();
  let symbol = checker.getSymbolAtLocation(services.esTreeNodeToTSNodeMap.get(other));
  if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const [d, ...more] = symbol?.declarations ?? [];
  if (!d || more.length > 0 || !isVariableDeclaration(d) || !(d.parent.flags & NodeFlags.Const)) return false;
  const file = d.getSourceFile();
  if (services.program.isSourceFileFromExternalLibrary(file) || services.program.isSourceFileDefaultLibrary(file))
    return false;
  return Boolean(d.initializer && isStringLiteral(d.initializer) && texts.has(d.initializer.text));
};

export default {
  rules: {
    'no-version-literal': {
      meta: {
        type: 'problem',
        messages: {
          typed: 'A version typed in ({{version}}); read it from the package metadata or the compiled artifacts.'
        }
      },
      create(context) {
        const check = (node, text) => {
          const found = typeof text === 'string' && VERSION.exec(text);
          if (found) context.report({ node, messageId: 'typed', data: { version: found[0] } });
        };
        return {
          Literal(node) {
            const p = node.parent;
            const isSource = [
              'ImportDeclaration',
              'ExportNamedDeclaration',
              'ExportAllDeclaration',
              'ImportExpression'
            ];
            if (!(isSource.includes(p?.type) && p.source === node)) check(node, node.value);
          },
          TemplateElement(node) {
            check(node, node.value.cooked);
          }
        };
      }
    },
    'no-foreign-error-text': {
      meta: {
        type: 'problem',
        messages: {
          text: "A library's error told apart by its text ({{how}}); use its class, its code or its type."
        },
        schema: [
          {
            type: 'object',
            properties: { contracts: { type: 'string', description: 'The directory of the contract sources.' } },
            additionalProperties: false
          }
        ]
      },
      create(context) {
        const services = context.sourceCode.parserServices;
        const typed = Boolean(services?.program);
        const dir = context.options[0]?.contracts;
        const texts = dir ? assertedIn(dir) : new Set();
        return {
          'MemberExpression[computed=false][property.name="message"]'(node) {
            const how = textUse(node, context.sourceCode);
            if (!how) return;
            if (typed && declaredHere(services.getTypeAtLocation(node.object), services.program)) return;
            if (typed && comparedToAnAssert(node, services, texts)) return;
            context.report({ node, messageId: 'text', data: { how } });
          }
        };
      }
    }
  }
};
