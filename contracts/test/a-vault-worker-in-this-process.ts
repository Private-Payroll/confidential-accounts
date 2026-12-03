/** A vault worker answering in a test's own process, reached as the page's builder reaches the real one. */
import {
  type VaultAnswer,
  type VaultAsk,
  type VaultBuilderClient,
  vaultBuilderOver
} from 'vaults-web-shared/vault-worker-client.js';
import { answerVaultAsk, type WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';

/** The page's builder on `network`, over a worker here answering from `deps` as the worker loads them. */
export const aWorkerInThisProcess = (deps: () => Promise<WorkerDeps>, network: string): VaultBuilderClient => {
  const listeners: ((e: { data: unknown }) => void)[] = [];
  return vaultBuilderOver(
    {
      addEventListener: (_t, l) => {
        listeners.push(l);
      },
      postMessage: (message: VaultAsk) => {
        /* A worker answers by a message to its listeners, never by a return, so nothing waits on the post. */
        void answerVaultAsk(deps, message).then(
          (a: VaultAnswer) => listeners.forEach((l) => l({ data: a })),
          (e: Error) => listeners.forEach((l) => l({ data: { id: message.id, ok: false, error: e.message } }))
        );
      }
    },
    network
  );
};
