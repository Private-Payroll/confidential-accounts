/** The vault worker's sign of life: a word as a proof starts and as it ends, by which its asks are not given up on. */
import type { WorkerDeps } from './vault-worker-deps.js';

/** Posts a word to the page; a word that cannot be posted is dropped, since a word is never an answer. */
export const toldThePage = (scope: { postMessage(m: unknown): void }, word: unknown): void => {
  try {
    scope.postMessage(word);
  } catch {
    /* the next word or the answer still reaches the page */
  }
};

/** `deps`, with a word said as each proof starts and as it ends: the time an ask has is counted from the last one. */
export const provingToldOf =
  (deps: () => Promise<WorkerDeps>, say: (word: unknown) => void): (() => Promise<WorkerDeps>) =>
  () =>
    deps().then((d) => ({
      ...d,
      prove: async (unproven, circuit) => {
        say({ kind: 'vault-proof' });
        try {
          return await d.prove(unproven, circuit);
        } finally {
          say({ kind: 'vault-proof' });
        }
      }
    }));
