/** How long each side waits for a fee payer. The limits are kept together because each rests on the one before. */

/** A payer that names no time of its own. */
export const A_PAYER_ANSWERS_WITHIN_MS = 60_000;

/** This application's own payer: time for its DUST view to catch up, then for a balance and a proof. */
export const OUR_PAYER_ANSWERS_WITHIN_MS = 140_000;

/** A person's wallet: longer than our service waits for its payer, with room for the checks the service makes first. */
export const A_WALLET_WAITS_FOR_ITS_FEE_MS = OUR_PAYER_ANSWERS_WITHIN_MS + 30_000;

/** How long to wait before asking the chain again about a booking it cannot settle yet. */
export const ASK_THE_CHAIN_AGAIN_MS = 30_000;

/**
 * Gives what `asked` answers. Once `ms` have passed it gives what `late` returns, or rejects with what `late` throws.
 * `asked` itself keeps running.
 */
export const withinItsTime = async <T, L = never>(asked: Promise<T>, ms: number, late: () => L): Promise<T | L> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const passed = new Promise<L>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(late());
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    }, ms);
  });
  try {
    return await Promise.race([asked, passed]);
  } finally {
    clearTimeout(timer);
  }
};
