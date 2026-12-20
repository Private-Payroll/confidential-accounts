// Where the vendoring scripts read and write: the wallet, the repository and the folder the wallet serves its keys from.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* One level up is the wallet, whose public folder is served at /keys/; two more is the repository with the compiled
 * contracts. */
export const WALLET_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_ROOT = path.resolve(WALLET_DIR, '..', '..');
export const KEYS_DIR = path.join(WALLET_DIR, 'public', 'keys');
