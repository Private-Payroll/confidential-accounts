/** Which files a development server of a web page here may serve: what it never does, and where an installed package's are. */
import { existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';

/* Refused as files and as folders, beyond the server's own list: seeds, key backups, wallet state, logs, the local chain database. */
export const REFUSED_NAMES = [
  '.env',
  '.env.*',
  '*.seed',
  '.keys-backup',
  '.midnight',
  'logs',
  'SAFE',
  '.data',
  '.wallet-state',
  '.pre-reset-*',
  'midnight-level-db',
  'db',
  '.git'
];

/** The patterns the server's refused list takes. */
export const REFUSED = ['**/*.{crt,pem}', ...REFUSED_NAMES.flatMap((name) => [`**/${name}`, `**/${name}/**`])];

/** Where a package really is, any link followed: the nearest modules folder that holds it, at or above the folder asked from. */
export function packageFolder(name: string, from: string): string {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir)
      throw new Error(
        `${name} is not installed, so the development server cannot be allowed to serve its files. Install the packages.`
      );
  }
}
