/** How long a fee payer is waited for, by each side that waits, in one place because each limit rests on the one before. */

/** A payer that names no time of its own. */
export const A_PAYER_ANSWERS_WITHIN_MS = 60_000;

/** This application's own payer: its wait for the view, then a balance and a proof. */
export const OUR_PAYER_ANSWERS_WITHIN_MS = 140_000;

/** A person's wallet: longer than our service waits for its payer, with room for the checks the service makes first. */
export const A_WALLET_WAITS_FOR_ITS_FEE_MS = OUR_PAYER_ANSWERS_WITHIN_MS + 30_000;

/** How long a booking the chain cannot yet speak for waits before the chain is asked again. */
export const ASK_THE_CHAIN_AGAIN_MS = 30_000;

/** What `asked` answers, or what `late` answers or throws once `ms` have passed; the asking itself is not stopped. */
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
