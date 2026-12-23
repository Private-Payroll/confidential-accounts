// Whether somebody who installs this package can load it: packs it as npm publishes it, unpacks it into a folder outside the
// repository with only its declared dependencies beside it, and imports every entry by name with plain Node.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const root = join(import.meta.dirname, '..');
const { name, exports, dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

/** A common name another repository may give its own workspace's condition: a consumer that sets it gets the built library too. */
const ANOTHER_PROJECTS_CONDITION = 'source';

/** The entries kept to this repository, listed and not read off the map: one that only lost its built file is still public. */
const INTERNAL = JSON.parse(readFileSync(join(import.meta.dirname, 'internal-entries.json'), 'utf8'));
const specifierOf = (subpath) => name + subpath.slice(1);
const published = Object.keys(exports)
  .filter((subpath) => !INTERNAL.includes(subpath))
  .map(specifierOf);
const internal = INTERNAL.map(specifierOf);

const refuse = (why) => {
  console.error(`REFUSED: ${why}`);
  process.exitCode = 1;
};

/** The folder an installed copy of the dependency sits in, found from this package as Node finds it. */
const installed = (dependency) => {
  for (let at = root; ; at = dirname(at)) {
    const folder = join(at, 'node_modules', dependency);
    if (existsSync(join(folder, 'package.json'))) return folder;
    if (dirname(at) === at) throw new Error(`${dependency} is not installed; run npm install`);
  }
};

/** Packs the package and unpacks it where `npm install` would put it. Returns the files it carries. */
const install = (consumer) => {
  const pack = ['pack', '--ignore-scripts', '--json', '--pack-destination', consumer];
  const [{ filename, files }] = JSON.parse(execFileSync('npm', pack, { cwd: root, encoding: 'utf8' }));
  const modules = join(consumer, 'node_modules');
  mkdirSync(join(modules, name), { recursive: true });
  execFileSync('tar', ['-xzf', join(consumer, filename), '--strip-components=1', '-C', join(modules, name)]);
  for (const dependency of Object.keys(dependencies)) {
    mkdirSync(dirname(join(modules, dependency)), { recursive: true });
    symlinkSync(installed(dependency), join(modules, dependency), 'dir');
  }
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'a-consumer', private: true, type: 'module' }));
  return files.map((f) => f.path);
};

const PROBE = `const answers = [];
for (const specifier of JSON.parse(process.argv[2]))
  answers.push([specifier, await import(specifier).then((m) => Object.keys(m).length, (e) => e.code ?? String(e))]);
console.log(JSON.stringify(answers));`;

const consumer = mkdtempSync(join(tmpdir(), 'identity-consumer-'));
try {
  const files = install(consumer);
  const tests = files.filter((path) => /\.(test|fixtures|test-support)\./u.test(path));
  if (tests.length > 0) refuse(`the package carries test files: ${tests.join(', ')}`);
  for (const [subpath, { types }] of Object.entries(exports))
    if (!INTERNAL.includes(subpath) && !(types && files.includes(types.slice(2))))
      refuse(`${specifierOf(subpath)} gives its readers no type declarations`);
  writeFileSync(join(consumer, 'probe.mjs'), PROBE);
  for (const flags of [[], [`--conditions=${ANOTHER_PROJECTS_CONDITION}`]]) {
    const probe = [...flags, 'probe.mjs', JSON.stringify([...published, ...internal])];
    const said = execFileSync(process.execPath, probe, { cwd: consumer, encoding: 'utf8' });
    for (const [specifier, answer] of JSON.parse(said.trim().split('\n').at(-1))) {
      if (published.includes(specifier) && !(answer > 0)) refuse(`${specifier} does not load ${flags}: ${answer}`);
      if (internal.includes(specifier) && answer !== 'ERR_PACKAGE_PATH_NOT_EXPORTED')
        refuse(`${specifier} is internal, and an installed copy answered ${answer} ${flags}`);
    }
  }
  if (process.exitCode !== 1)
    console.log(`${name}: ${published.length} entry points load, ${internal.length} internal ones are refused.`);
} finally {
  rmSync(consumer, { recursive: true, force: true });
}
