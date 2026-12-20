/** The compiled vault with no witnesses bound, as a vault client is handed it: each call binds its own. */
import { fileURLToPath } from 'node:url';

import { make, withCompiledFileAssets } from '@midnightntwrk/compact-js/effect/CompiledContract';

import { Contract as Vault } from '../../contracts/managed-vault/contract/index.js';

export const UNBOUND_VAULT = make<Vault<unknown>>('Vault', Vault).pipe(
  withCompiledFileAssets(fileURLToPath(new URL('../../contracts/managed-vault', import.meta.url)))
);
