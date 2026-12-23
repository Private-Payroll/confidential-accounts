// The one reader of how a file names a module: every import form, and each call that loads or resolves one by a string.
// The lint rules hand it the nodes the linter visits; the checks hand it a file's text.

import { createRequire } from 'node:module';
import { posix } from 'node:path';

const { parser } = createRequire(new URL('./package.json', import.meta.url))('typescript-eslint');

const IMPORTS = new Set(['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression']);
const MOCKS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock']);
const WORKERS = new Set(['Worker', 'SharedWorker']);

/** The node types a name can sit at, in the order a walk meets them. */
export const NAMING_NODES = [
  ...IMPORTS,
  'TSImportType',
  'TSExternalModuleReference',
  'VariableDeclarator',
  'CallExpression',
  'NewExpression',
  'ObjectExpression'
];

/** The text of a string, or of a template with nothing computed in it. */
const textOf = (node) => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  return node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;
};

const property = (node) => (node?.type === 'MemberExpression' && !node.computed ? node.property.name : undefined);
const onMeta = (node, name) => property(node) === name && node.object.type === 'MetaProperty';
const ofThisFile = (node) => onMeta(node, 'url');
const makesRequire = (node) =>
  node?.type === 'CallExpression' && node.callee.name === 'createRequire' && ofThisFile(node.arguments[0]);

/** Whether an import or an export takes types alone, which leaves nothing of it in what runs. */
const takesTypes = (node) => {
  if (node.type === 'TSImportType') return true;
  if (!/^(Import|Export)\w*Declaration$/u.test(node.type)) return false;
  const kinds = (node.specifiers ?? []).map((s) => s.importKind ?? s.exportKind);
  return [node.importKind, node.exportKind].includes('type') || (kinds.length > 0 && kinds.every((k) => k === 'type'));
};

/**
 * A reader of one file's nodes, given in the order they are written: for each, the names it holds and where each is written.
 *
 * @returns `form`: `module` for a module loaded or resolved, `worker` for one a worker starts from, `glob` for a pattern of
 *   modules, `file` for a path beside this one; and `types`, whether only types are taken, so that nothing is loaded
 */
export const moduleNames = () => {
  const requires = new Set(['require']);
  const inWorkers = new WeakSet();
  const requiring = (node) => requires.has(node?.name) || makesRequire(node);
  const called = (callee) => {
    if (requiring(callee) || onMeta(callee, 'resolve')) return 'module';
    if (property(callee) === 'resolve' && requiring(callee.object)) return 'module';
    if (property(callee) !== undefined && callee.object.name === 'vi' && MOCKS.has(property(callee))) return 'module';
    return onMeta(callee, 'glob') ? 'glob' : undefined;
  };
  const constructed = (node) => {
    if (WORKERS.has(node.callee.name) && node.arguments[0]) inWorkers.add(node.arguments[0]);
    if (node.callee.name !== 'URL' || !ofThisFile(node.arguments[1])) return undefined;
    return inWorkers.has(node) ? 'worker' : 'file';
  };
  const strings = (node) => {
    if (IMPORTS.has(node.type)) return [node.source, 'module'];
    if (node.type === 'TSImportType') return [node.source ?? node.argument?.literal, 'module'];
    if (node.type === 'TSExternalModuleReference') return [node.expression, 'module'];
    if (node.type === 'CallExpression') return [node.arguments[0], called(node.callee)];
    if (node.type === 'NewExpression') return [node.arguments[0], constructed(node)];
    if (node.type !== 'ObjectExpression') return [];
    // A bundler's alias stands one module in for another by its name.
    const valueOf = (key) => node.properties.find((p) => p.key?.name === key)?.value;
    return valueOf('find') === undefined ? [] : [valueOf('replacement'), 'module'];
  };
  return (node) => {
    if (node.type === 'VariableDeclarator' && makesRequire(node.init) && node.id.name) requires.add(node.id.name);
    const [held, form] = strings(node);
    if (!held || form === undefined) return [];
    const all = held.type === 'ArrayExpression' ? held.elements : [held];
    return all.flatMap((at) =>
      textOf(at) === undefined ? [] : [{ node: at, name: textOf(at), form, types: takesTypes(node) }]
    );
  };
};

/**
 * The names one code file holds, each with its form; `environment` is the test environment a test file asks for.
 *
 * @param {string} text @param {string} path which language it is read as
 * @returns {{ name: string, form: string, types: boolean }[]}
 */
export const namesIn = (text, path) => {
  const read = moduleNames();
  const out = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node?.type !== 'string') return;
    out.push(...read(node).map(({ name, form, types }) => ({ name, form, types })));
    for (const [key, value] of Object.entries(node))
      if (key !== 'parent' && value !== null && typeof value === 'object') visit(value);
  };
  visit(parser.parseForESLint(text, { ecmaFeatures: { jsx: /\.(tsx|jsx|js)$/u.test(path) }, range: false }).ast.body);
  const environment = /@vitest-environment (\w[\w-]*)/u.exec(text)?.[1];
  return environment === undefined ? out : [...out, { name: environment, form: 'environment', types: false }];
};

/** The package a name asks for: the first part of it, or the first two of a scoped one. */
export const packageOf = (name) =>
  name
    .split('/')
    .slice(0, name.startsWith('@') ? 2 : 1)
    .join('/');

/** The file a relative name means from the file that writes it, its source where it spells a built one; undefined for none. */
export const fileNamed = (from, name, isFile) => {
  const at = posix.join(posix.dirname(from), name);
  const source = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'] }[posix.extname(at)] ?? [];
  const stem = at.slice(0, at.length - posix.extname(at).length);
  return [at, ...source.map((ext) => stem + ext), `${at}.ts`, `${at}.tsx`, `${at}/index.ts`].find(isFile);
};
