/** A worker's message that carries an ask's number but not whether it answered is not taken as the answer. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_SETTINGS } from '../../../src/testing/served-state.js';
import { PROOF_CEILING_MS } from './proof-ceiling.js';
import { VaultAskFailed, vaultBuilderOnWorkers } from './vault-worker-client.js';

type Heard = (event: { data: unknown; message?: string }) => void;

/** A worker that says only what the test makes it say, and keeps what it is posted. */
class AWorkerThatSaysWhatItIsTold {
  readonly posted: unknown[] = [];
  private readonly heard: Heard[] = [];
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error' | 'messageerror', listener: (event: { message?: string }) => void): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: Heard): void {
    if (type === 'message') this.heard.push(listener);
  }
  removeEventListener(): void {
    /* Nothing is heard after the test ends, so nothing is taken off. */
  }
  terminate(): void {
    /* A worker of the test's own runs nothing that could be stopped. */
  }
  says(data: unknown): void {
    for (const hear of this.heard) hear({ data });
  }
}

const idOf = (message: unknown): unknown =>
  typeof message === 'object' && message !== null && 'id' in message ? message.id : undefined;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("A WORKER'S MESSAGE THAT DOES NOT SAY WHETHER IT ANSWERED", () => {
  it('is not taken as the answer, and the ask fails at its time limit', async () => {
    const worker = new AWorkerThatSaysWhatItIsTold();
    const outcome: { error?: unknown } = {};
    vaultBuilderOnWorkers(() => worker, TEST_SETTINGS.networkId)
      .companyWide()
      .catch((error: unknown) => {
        outcome.error = error;
      });
    await vi.advanceTimersByTimeAsync(0);
    worker.says({ kind: 'vault-worker-ready' });
    await vi.advanceTimersByTimeAsync(0);
    worker.says({ id: idOf(worker.posted[0]), ok: 'yes', ask: 'company-wide', value: 'not an answer' });
    await vi.advanceTimersByTimeAsync(PROOF_CEILING_MS);
    /* RED WHEN: a message is taken as an answer without saying whether it answered, or it drops the ask from the time limit. */
    expect(outcome.error instanceof VaultAskFailed && outcome.error.reason).toBe('took-too-long');
  });
});
