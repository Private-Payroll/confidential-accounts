import { ensureBuffer } from 'midnight-identity/browser';
import { startVaultWorker } from 'vaults-web-shared/vault-worker-entry.js';

import { vaultBuilderDeps } from './vault-builder.js';

/* The wallet's vault builder as a module worker, on the wallet's own keys and prover; the contract runtime is given Node's
   Buffer before anything loads. */
ensureBuffer();
startVaultWorker(self, vaultBuilderDeps());
