/** The device's worker as a test runs it: its own handler answering the page's own client on one thread, no worker started. */
import type { VaultAnswer, VaultAsk } from '../../packages/web-shared/src/vault-worker-client.js';
import type { WorkerDeps } from '../../packages/web-shared/src/vault-worker-deps.js';
import { answerVaultAsk } from '../../packages/web-shared/src/vault-worker-entry.js';

type Listener = (event: { data: unknown }) => void;

/** Whether what the page posted carries the fields every ask carries, as the worker checks before it answers one. */
const isAnAsk = (message: unknown): message is VaultAsk =>
  typeof message === 'object' &&
  message !== null &&
  'id' in message &&
  typeof message.id === 'number' &&
  'network' in message &&
  typeof message.network === 'string' &&
  'ask' in message &&
  typeof message.ask === 'string';

/**
 * A channel for `vaultBuilderOver`: each ask is answered by the worker's own handler built with `deps`, and a failure is
 * answered as the worker answers one. @throws when the page posts something that is not an ask.
 */
export const aWorkerOnThePageThread = (
  deps: () => Promise<WorkerDeps>
): { addEventListener(type: 'message', listener: Listener): void; postMessage(message: unknown): void } => {
  const listeners: Listener[] = [];
  const tell = (data: VaultAnswer): void => listeners.forEach((l) => l({ data }));
  return {
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
    postMessage: (message) => {
      if (!isAnAsk(message)) throw new Error('the page posted something that is not an ask');
      void answerVaultAsk(deps, message).then(tell, (e: unknown) =>
        tell({ id: message.id, ok: false, error: e instanceof Error ? e.message : String(e) })
      );
    }
  };
};
