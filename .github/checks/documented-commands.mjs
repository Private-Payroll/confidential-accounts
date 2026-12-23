// Holds what the README and CONTRIBUTING tell a reader to run to what package.json has: the quick start's commands, and
// the install-scripts table with each entry's reason. Usage: node .github/checks/documented-commands.mjs
import { readFileSync } from 'node:fs';

/** The text under one `## ` heading, up to the next; null when the page has no such heading. */
const section = (page, heading) => {
  const found = page.split(/^## /mu).find((part) => part.startsWith(`${heading}\n`));
  return found === undefined ? null : found.slice(heading.length + 1);
};

/**
 * The commands of the README's quick start: the first `bash` block under "## Quick start", comments left out.
 * @param {string} readme
 * @returns {string[]} empty when there is no such block
 */
export const quickStart = (readme) => {
  const block = /^```bash\n([\s\S]*?)^```$/mu.exec(section(readme, 'Quick start') ?? '')?.[1] ?? '';
  return block
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/u, '').trim())
    .filter((line) => line !== '');
};

/** The script an `npm` command runs, or null when it runs none. */
const scriptOf = (command) =>
  /^npm (?:run(?: -s)? ([\w:-]+)|(test|start))(?: |$)/u.exec(command)?.slice(1).find(Boolean) ?? null;

/**
 * @param {string} readme @param {Record<string, string>} scripts
 * @returns {string[]} each thing wrong with the quick start, none when it can be followed
 */
export const quickStartProblems = (readme, scripts) => {
  const commands = quickStart(readme);
  if (commands.length === 0) return ['README.md has no commands in a bash block under "## Quick start"'];
  return commands
    .map(scriptOf)
    .filter((name) => name !== null && !(name in scripts))
    .map((name) => `README.md says to run "${name}", and package.json has no such script`);
};

const ROW = /^\| `([^`]+)`\s*\| (yes|no)\s*\| (.*?)\s*\|$/gmu;

/**
 * @param {string} contributing @param {Record<string, boolean>} allowScripts
 * @returns {string[]} each way the table under "## Install scripts" differs from the field, none when they agree
 */
export const tableProblems = (contributing, allowScripts) => {
  const rows = new Map(
    [...(section(contributing, 'Install scripts') ?? '').matchAll(ROW)].map(([, entry, runs, why]) => [
      entry,
      { allowed: runs === 'yes', why }
    ])
  );
  const out = [];
  for (const [entry, allowed] of Object.entries(allowScripts)) {
    const row = rows.get(entry);
    if (row === undefined) out.push(`CONTRIBUTING.md's install-scripts table has no row for ${entry}`);
    else if (row.allowed !== allowed) out.push(`CONTRIBUTING.md says the opposite of package.json about ${entry}`);
    else if (row.why === '') out.push(`CONTRIBUTING.md gives no reason for ${entry}`);
  }
  for (const entry of rows.keys()) {
    if (!(entry in allowScripts))
      out.push(`CONTRIBUTING.md lists ${entry}, which package.json's allowScripts does not`);
  }
  return out;
};

if (import.meta.main) {
  const read = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
  const { scripts, allowScripts } = JSON.parse(read('package.json'));
  const wrong = [
    ...quickStartProblems(read('README.md'), scripts),
    ...tableProblems(read('CONTRIBUTING.md'), allowScripts)
  ];
  for (const line of wrong) console.error(line);
  if (wrong.length > 0) process.exit(1);
  console.log('the quick start and the install-scripts table agree with package.json');
}
