/** Builds the wallet, the payroll page and, where it is served, the converter's page for whoever only uses them, and says what it is doing all the while. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';

import { applicationCommand, CONVERTER_SETTING, converterCommand, walletCommand } from './serve-rules.js';
import { postureOfTheDevScript } from './serve-with-wallets-rules.js';

const ROOT = join(import.meta.dirname, '..');
const SAY_EVERY_MS = 5_000;
const say = (line: string): void => console.log(`  ${line}`);

/** Runs one build with its own lines on the screen, and a line each few seconds while it has none. */
function built(what: string, [bin, ...args]: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const since = Date.now();
  const seconds = (): number => Math.round((Date.now() - since) / 1000);
  say(`Building ${what}.`);
  const saying = setInterval(() => say(`still building ${what}, ${seconds()} s`), SAY_EVERY_MS);
  return new Promise<void>((resolve, reject) => {
    const child = spawn(bin!, args, { cwd: ROOT, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${what} was not built (${signal ?? `exit ${code}`}). Why is in the lines above.`));
    });
  })
    .then(() => say(`Built ${what} in ${seconds()} s.`))
    .finally(() => clearInterval(saying));
}

async function main(): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...postureOfTheDevScript(ROOT),
    NODE_ENV: 'production'
  };
  await built('the wallet', walletCommand(['build']), env);
  await built('the payroll page', applicationCommand('web', ['build']), env);
  if (env[CONVERTER_SETTING]) await built("the converter's page", converterCommand(['build']), env);
}

main().catch((e: unknown) => {
  say('THE PAGES WERE NOT BUILT.');
  say(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
