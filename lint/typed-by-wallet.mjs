// The tests outside the wallet that its TypeScript configuration types. It has a file of its own that runs nothing,
// because eslint.config.mjs reads it while run.mjs waits for ESLint to load that configuration.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The tests outside the wallet that reach into it: its configuration types them, and the scripts' leaves them out. */
export const TYPED_BY_WALLET_CONFIG = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'apps', 'wallet', 'tsconfig.json'), 'utf8').replace(/^\s*\/\/.*$/gmu, '')
)
  .include.filter((path) => path.startsWith('../../'))
  .map((path) => path.slice(6));
