// The import rules, over every form the module-name reader sees: a package is declared where it is used, another package is
// reached by its name and never by path, and every name resolves. The plugin judges; the message says what to write here.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';

import { exportedName, SOURCE_CONDITION } from '../scripts/package-exports.ts';
import { membersOnDisk } from '../scripts/workspace-members.mjs';
import { fileNamed, moduleNames, NAMING_NODES, packageOf } from './module-names.mjs';
import { isTest } from './shipped.mjs';
import { workspaceFiles } from './workspace-files.mjs';

const { rules: plugin } = createRequire(new URL('./package.json', import.meta.url))('eslint-plugin-import-x');

const manifestAt = (folder) => JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
/** The nearest folder at or above a path that holds a named package. */
const packageAround = (path) => {
  for (let at = path; ; at = dirname(at)) {
    if (existsSync(join(at, 'package.json')) && manifestAt(at).name) return at;
    if (dirname(at) === at) return undefined;
  }
};
const beside = (context, name) => resolve(dirname(context.physicalFilename), name);

/** What to add, where: the version the other manifests hold, or the one installed. */
const declareIt = (context, { name }) => {
  const asked = packageOf(name);
  const own = packageAround(context.physicalFilename);
  const file = relative(context.cwd, join(own, 'package.json'));
  if (manifestAt(own).devDependencies?.[asked] !== undefined)
    return `${file} has ${asked} in devDependencies and this file ships: move that line to dependencies, then run npm install at the root.`;
  const folders = ['.', ...(manifestAt(context.cwd).workspaces ?? []), join('node_modules', asked)];
  const known = folders.map((f) => join(context.cwd, f)).filter((f) => existsSync(join(f, 'package.json')));
  const manifests = known.map(manifestAt);
  const declared = manifests.map((m) => ({ ...m.dependencies, ...m.devDependencies })[asked]);
  const version = declared.find((v) => v !== undefined) ?? manifests.find((m) => m.name === asked)?.version;
  return `${file} does not declare ${asked}: add "${asked}": "${version ?? 'its exact version'}" there, to dependencies, or to devDependencies when only tests and tools use it, then run npm install at the root.`;
};

/** The name to write for a path that leaves its package. */
const nameIt = (context, { name }) => {
  const at = beside(context, name);
  const theirs = packageAround(at);
  if (theirs === context.cwd)
    return 'The root project has no name to import it by: put what both use in a package under packages/.';
  const manifest = manifestAt(theirs);
  const folder = existsSync(at) && statSync(at).isDirectory();
  const known = folder
    ? undefined
    : exportedName(manifest, relative(theirs, at), [SOURCE_CONDITION, 'import', 'default']);
  return known === undefined
    ? `This path leads into the package ${manifest.name}, which exports no name for it: add one to the exports of ${relative(context.cwd, join(theirs, 'package.json'))}, or resolve the package by its name.`
    : `Another package is imported by its name: write ${known}.`;
};

const fixIt = (_context, { name }) =>
  `${name} names no file and no entry of an installed package: correct it, or export it from its package.`;

/** Whether a path leaves the file's package for another, or for a file of the root project. */
const leaves = (context, name) => {
  const at = beside(context, name);
  if (context.physicalFilename.startsWith(at)) return false;
  const file = fileNamed(context.physicalFilename, name, (p) => existsSync(p) && statSync(p).isFile());
  return packageAround(file ?? at) !== packageAround(context.physicalFilename);
};
/** The folder a pattern starts in. */
const startOf = (pattern) => pattern.replace(/^!/u, '').replace(/[^/]*[*{[?].*$/u, '');

/** The visitors that hand each name a file holds to `each`. */
const visiting = (each) => {
  const read = moduleNames();
  const visit = (node) => read(node).forEach(each);
  return Object.fromEntries(NAMING_NODES.map((type) => [type, visit]));
};

/** One rule of the plugin over every module a file names, with a message of our own. */
const over = (rule, say, takes = () => true) => ({
  meta: { ...rule.meta, fixable: undefined, messages: { said: '{{ said }}' } },
  create(context) {
    let named;
    const report = () => context.report({ node: named.node, messageId: 'said', data: { said: say(context, named) } });
    const answers = rule.create(Object.create(context, { report: { value: report } }));
    return visiting((found) => {
      const [name] = found.name.split('?');
      if (found.form !== 'module' || !takes(name)) return;
      named = { ...found, name };
      const { loc, range } = found.node;
      const source = { type: 'Literal', value: name, loc, range };
      answers.ImportExpression({ type: 'ImportExpression', source, loc, range });
    });
  }
});

const trees = new Map();
/** The workspace the linter runs over, its members read once. */
const treeAt = (root) => {
  if (!trees.has(root)) {
    const isFile = (path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() ?? false;
    trees.set(root, workspaceFiles({ root, members: membersOnDisk(root), isFile }));
  }
  return trees.get(root);
};

/** The package only the two web applications load. */
const BROWSER_CODE = 'vaults-web-shared';

/** The wallet SDK's packages that load none of its wallets: its address formats, its indexer client and its seeds. */
const NO_WALLET_IN = /^@midnightntwrk\/wallet-sdk(?:\/|-)(?:address-format|indexer-client|hd)(?:\/|$)/u;
/** Our own modules, outside the wallet, that load the SDK's wallets. */
const LOADS_ONE = /^vaults-core\/midnight\/(?:dust-registration|node-refusal|projections-dust-wallet|sponsor)\.js$/u;
const loadsAWallet = (name) =>
  LOADS_ONE.test(name) || (/^@midnightntwrk\/wallet-sdk(?![a-z])/u.test(name) && !NO_WALLET_IN.test(name));

const byPath = plugin['no-relative-packages'];
const modulesByPath = over(byPath, nameIt);

export default {
  rules: {
    // `@/` is the wallet's own source folder.
    'names-declared-packages': over(plugin['no-extraneous-dependencies'], declareIt, (name) => !name.startsWith('@/')),
    // A module the build serves has no file.
    'names-resolve': over(plugin['no-unresolved'], fixIt, (name) => !name.startsWith('virtual:')),
    // What only tests use is left out of a built library, and a bundler would send it to the browser.
    'names-no-test-file': {
      meta: { ...modulesByPath.meta, schema: [] },
      create(context) {
        const from = relative(context.cwd, context.physicalFilename);
        return visiting((found) => {
          const file = treeAt(context.cwd).meant(from, found).find(isTest);
          if (file === undefined) return;
          const said = `${found.name} is ${file}, which only tests use: move what both need out of it, into a file that ships.`;
          context.report({ node: found.node, messageId: 'said', data: { said } });
        });
      }
    },
    // The service runs with none of the browser's code installed.
    'names-no-browser-code': {
      meta: { ...modulesByPath.meta, schema: [] },
      create: (context) =>
        visiting((found) => {
          if (found.form !== 'module' || packageOf(found.name) !== BROWSER_CODE) return;
          const said = `${found.name} is the browser's code, which the service runs without: move what both need into packages/core.`;
          context.report({ node: found.node, messageId: 'said', data: { said } });
        })
    },
    // The wallet SDK's wallets hold the thread they run in, so the wallet's worker alone loads them: `worker` names its files.
    'names-no-wallet-of-the-sdk': {
      meta: {
        ...modulesByPath.meta,
        schema: [
          {
            type: 'object',
            properties: { worker: { type: 'array', items: { type: 'string' } } },
            additionalProperties: false
          }
        ]
      },
      create(context) {
        const ofTheWorker = new Set(context.options[0].worker);
        if (ofTheWorker.has(relative(context.cwd, context.physicalFilename))) return {};
        const isFile = (path) => existsSync(path) && statSync(path).isFile();
        return visiting(({ form, types, name, node }) => {
          if (form !== 'module' || types) return;
          const file = /^\.\.?\//u.test(name) ? fileNamed(context.physicalFilename, name, isFile) : undefined;
          if (!loadsAWallet(name) && (file === undefined || !ofTheWorker.has(relative(context.cwd, file)))) return;
          const said = `${name} loads the wallet SDK's wallets, which freeze the screen: ask the wallet's worker for what it does, and take types alone from here.`;
          context.report({ node, messageId: 'said', data: { said } });
        });
      }
    },
    'names-no-other-package-by-path': {
      meta: {
        ...modulesByPath.meta,
        schema: [{ type: 'object', properties: { files: { type: 'boolean' } }, additionalProperties: false }]
      },
      create(context) {
        const reported = (found, name) => {
          if (/^\.\.?\//u.test(name) && leaves(context, name))
            context.report({
              node: found.node,
              messageId: 'said',
              data: { said: nameIt(context, { ...found, name }) }
            });
        };
        const modules = modulesByPath.create(context);
        const others = visiting((found) => {
          if (found.form === 'worker' || (found.form === 'file' && context.options[0]?.files))
            reported(found, found.name);
          if (found.form === 'glob') reported(found, startOf(found.name));
        });
        return Object.fromEntries(
          NAMING_NODES.map((type) => [
            type,
            (node) => {
              modules[type](node);
              others[type](node);
            }
          ])
        );
      }
    }
  }
};
