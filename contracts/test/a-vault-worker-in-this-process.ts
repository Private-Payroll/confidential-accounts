/** A vault worker answering in a test's own process, reached as the page's builder reaches the real one. */
import { NodeZkConfigProvider } from '@midnightntwrk/midnight-js-node-zk-config-provider';
import { VAULT_CIRCUITS } from 'vaults-core/midnight/vault-contract.js';
import {
  type VaultAnswer,
  type VaultAsk,
  type VaultBuilderClient,
  vaultBuilderOnWorkers,
  vaultBuilderOver
} from 'vaults-web-shared/vault-worker-client.js';
import { answerVaultAsk, startVaultWorker, type WorkerDeps } from 'vaults-web-shared/vault-worker-entry.js';

type Hears = (event: { data: unknown; message?: string }) => void;

/** The real worker's own handler answering from `deps`, with no thread: what it posts reaches whoever listens, until ended. */
const workerHere = (deps: () => Promise<WorkerDeps>) => {
  const asks: ((event: { readonly data: VaultAsk }) => void)[] = [];
  const hears: Hears[] = [];
  let ended = false;
  return {
    start: () =>
      startVaultWorker(
        {
          addEventListener: (_type, l) => {
            asks.push(l);
          },
          postMessage: (data) => {
            if (!ended) hears.forEach((l) => l({ data }));
          }
        },
        deps
      ),
    postMessage: (data: VaultAsk) => asks.forEach((l) => l({ data })),
    hear: (l: Hears) => {
      hears.push(l);
    },
    terminate: () => {
      ended = true;
    }
  };
};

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

/** The vault's compiled keys, with `account`'s answered for a circuit that is not the vault's: the two share no name. */
export const vaultKeysBeside = (account: NodeZkConfigProvider<string>): NodeZkConfigProvider<string> => {
  const isTheVaults = (c: string): boolean => VAULT_CIRCUITS.some((name) => name === c);
  return new (class extends NodeZkConfigProvider<string> {
    override getZKIR(c: string) {
      return isTheVaults(c) ? super.getZKIR(c) : account.getZKIR(c);
    }
    override getProverKey(c: string) {
      return isTheVaults(c) ? super.getProverKey(c) : account.getProverKey(c);
    }
    override getVerifierKey(c: string) {
      return isTheVaults(c) ? super.getVerifierKey(c) : account.getVerifierKey(c);
    }
  })(new URL('../managed-vault', import.meta.url).pathname);
};

/** The wallet's builder on `network`, which starts such a worker for its first ask and another once one was `ended`. */
export const workersInThisProcess = (
  deps: () => Promise<WorkerDeps>,
  network: string,
  ended: () => void
): VaultBuilderClient =>
  vaultBuilderOnWorkers(() => {
    const worker = workerHere(deps);
    queueMicrotask(worker.start);
    return {
      postMessage: worker.postMessage,
      addEventListener: (type: string, l: Hears) => {
        if (type === 'message') worker.hear(l);
      },
      removeEventListener: () => undefined,
      terminate: () => {
        worker.terminate();
        ended();
      }
    };
  }, network);
