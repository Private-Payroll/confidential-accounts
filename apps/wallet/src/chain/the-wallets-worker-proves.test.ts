// @vitest-environment node
/** What the wallet's worker is started with: a prover whose proofs run in threads of their own. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import { afterEach, expect, it, vi } from 'vitest';

import type { WalletDoors } from './opened-wallet.js';

const started = vi.hoisted(() => vi.fn<(scope: unknown, doors: WalletDoors) => void>());
vi.mock('./wallet-worker.js', () => ({ startWalletWorker: started }));

afterEach(() => vi.unstubAllGlobals());

it('is a prover that starts a proving thread from inside the worker', async () => {
  const threads: string[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      constructor(at: URL) {
        threads.push(at.pathname);
      }
      addEventListener(): void {
        /* It never says that it is ready. */
      }
    }
  );
  await import('./wallet-worker-entry.js');
  const proving = started.mock.calls[0]?.[1].proving;
  const asksForOne: Pick<Transaction<never, never, never>, 'prove'> = Object.create(Transaction.prototype, {
    prove: {
      value: (provider: { prove: (preimage: Uint8Array, at: string) => unknown }) =>
        provider.prove(new Uint8Array(1), 'midnight/zswap/spend')
    }
  });
  if (proving !== undefined) void Reflect.apply(proving.prove, proving, [asksForOne]);
  /* RED WHEN: the worker is given no prover, so every payment is refused as soon as its proof is begun. */
  await vi.waitFor(() => expect(threads).toEqual([expect.stringMatching(/\/proving-worker\.ts$/u)]));
});
