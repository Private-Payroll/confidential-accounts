/** The wallet's proving worker as a thread, for the wallet's chain tests. */
import { Worker as ThreadWorker } from 'node:worker_threads';

import type { ProvingWorkerLike } from './proving.js';

/** The two listener types a proving worker takes, as `ProvingWorkerLike` declares them. */
type Listeners = ProvingWorkerLike['addEventListener'] extends {
  (type: 'message', listener: infer M): void;
  (type: 'error', listener: infer E): void;
}
  ? { message: M; error: E }
  : never;

/** The wallet's proving worker, started as a thread with the browser's two calls given to it. */
export class ProverThread implements ProvingWorkerLike {
  private readonly worker: ThreadWorker;
  constructor() {
    const entry = JSON.stringify(new URL('./proving-worker.ts', import.meta.url).href);
    this.worker = new ThreadWorker(
      `const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
globalThis.addEventListener = (type, l) => { if (type === 'message') parentPort.on('message', (data) => l({ data })); };
import('tsx/esm/api').then(({ register }) => { register(); return import(${entry}); });`,
      { eval: true }
    );
  }
  postMessage(message: unknown): void {
    this.worker.postMessage(message);
  }
  addEventListener(type: 'message', listener: Listeners['message']): void;
  addEventListener(type: 'error', listener: Listeners['error']): void;
  addEventListener(type: 'message' | 'error', listener: Listeners['message'] & Listeners['error']): void {
    if (type === 'message') this.worker.on('message', (data) => listener({ data }));
    else this.worker.on('error', (e: Error) => listener({ message: e.message }));
  }
  terminate(): void {
    void this.worker.terminate();
  }
}
