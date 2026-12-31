/** The wallet's worker in this process, over a channel that copies every word as a worker's does. */
import { openWalletCache } from 'midnight-identity/store';
import { vi } from 'vitest';

import { doorsHere, type WalletHere } from './a-wallet-on-a-stand-in.test-support.js';
import type { WalletDoors } from './opened-wallet.js';
import type { ToTheWorker } from './wallet-asks.js';
import { startWalletWorker } from './wallet-worker.js';
import type { WalletWorkerLike } from './wallet-worker-client.js';

/** A worker in this process, and what it was sent as it got it. */
export interface WorkerHere extends WalletWorkerLike {
  readonly got: ToTheWorker[];
  readonly terminate: ReturnType<typeof vi.fn<() => void>>;
  fail(message: string): void;
}

/** Starts one over the wallet and the browser given, or one whose code never loads. */
export function aWorkerHere(
  here: WalletHere,
  { starts = true, services = {} }: { readonly starts?: boolean; readonly services?: WalletDoors['services'] } = {}
): WorkerHere {
  const { port1: screen, port2: scope } = new MessageChannel();
  const got: ToTheWorker[] = [];
  const failed: ((event: { message?: string }) => void)[] = [];
  const worker: WorkerHere = {
    got,
    postMessage: (word) => screen.postMessage(word),
    addEventListener: (type: string, listener: (event: { data: unknown; message?: string }) => void) => {
      if (type === 'error') failed.push(({ message }) => listener({ data: null, ...(message && { message }) }));
      if (type !== 'message') return;
      screen.addEventListener('message', listener);
      screen.start();
    },
    terminate: vi.fn(() => {
      screen.close();
      scope.close();
    }),
    fail: (message) => {
      for (const listener of failed) listener({ message });
    }
  };
  if (starts)
    startWalletWorker(
      {
        postMessage: (word) => scope.postMessage(word),
        addEventListener: (_type, listener) => {
          scope.addEventListener('message', (event) => {
            got.push(event.data);
            listener(event);
          });
          scope.start();
        }
      },
      doorsHere(services),
      () => openWalletCache([], () => here.browser.factory)
    );
  return worker;
}
