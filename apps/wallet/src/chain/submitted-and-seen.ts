/** One submission, and how it ended as the chain says. */
import { redactSecrets } from 'vaults-core/core/redact-secrets.js';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';
import type { PoolRefusal } from 'vaults-core/midnight/pool-refusal.js';
import { causesOf, submissionRejectionOf } from 'vaults-core/midnight/wallet-sdk-failure.js';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';

import { said } from './fee-refused.js';
import { type AskedAbout, type Ended, FailedOnTheChain, type OwnWalletDoors } from './own-wallet.js';
import { seenLanded } from './seen-landed.js';
import { LOOK_EVERY_MS, SHOWN_ONCE_FINAL_MS, watchedOnTheChain } from './seen-on-the-chain.js';

/** What a send is watched by. */
export type ReadBesideASend = Pick<OwnWalletDoors, 'chain' | 'pace'>;

/** A send with no answer is waited for this long before the person is told it may still land. */
const PACE = { lookEveryMs: LOOK_EVERY_MS, noAnswerAfterMs: 10 * 60_000 };

/** Why a send ended: the last cause beneath what was thrown, since the library's own words name none, with no address in it. */
export const whySending = (e: unknown): string =>
  redactSecrets(
    said(causesOf(submissionRejectionOf(e)).at(-1) ?? e).replace(/\b(?:wss?|https?):\/\/\S+/gu, 'the node')
  );

/** How long the chain is still watched once sending has ended in an error that does not say whether it was sent. */
const WATCHED_AFTER_AN_ERROR_MS = 90_000;

/** What the chain shows of the call within the time the indexer needs, or null while it shows nothing. */
const shownWithin = (shown: Promise<'landed' | 'failed'>, waitMs: number): Promise<'landed' | 'failed' | null> =>
  withinItsTime(shown, Math.min(SHOWN_ONCE_FINAL_MS, waitMs), () => null);

/**
 * When the node calls it final, the fee was taken, but the call's own part may still have failed. The indexer shows
 * that a moment later.
 */
const finalisedAndSeen = async (shown: Promise<'landed' | 'failed'>, waitMs: number): Promise<Ended> => {
  if ((await shownWithin(shown, waitMs)) === 'failed') throw new FailedOnTheChain();
  return { landed: true };
};

/**
 * A refusal, once the chain had time to show the call. The node lets go of one copy of a call while another, carrying the
 * same call with another fee, is on its way into a block; a call it never took in is refused at once.
 */
const refusedUnlessSeen = async (
  refusal: PoolRefusal,
  shown: Promise<'landed' | 'failed'>,
  waitMs: number
): Promise<Ended> => {
  if (refusal.when === 'at-the-door') return { refusal };
  const seen = await shownWithin(shown, waitMs);
  if (seen === 'failed') throw new FailedOnTheChain();
  return seen === 'landed' ? { landed: true } : { refusal };
};

const isEnded = (answer: unknown): answer is Ended =>
  typeof answer === 'object' && answer !== null && ('landed' in answer || 'refusal' in answer);

/**
 * One submission, the chain read beside it, as the SDK waits for finality with no limit; after a failure the chain is read
 * first, since a node refuses a call that already landed. Whoever `submit` hands it to may answer how it ended itself.
 *
 * @param refusalOf Reads the network's refusal out of what `submit` threw, or null when it holds none.
 */
export async function submittedAndSeen(
  o: ReadBesideASend,
  mine: AskedAbout,
  submit: () => Promise<unknown>,
  refusalOf: (error: unknown) => PoolRefusal | null
): Promise<Ended> {
  const { lookEveryMs, noAnswerAfterMs } = o.pace ?? PACE;
  const submitted = submit().then(
    (answer) => ({ ok: true, answer }) as const,
    (error: unknown) => ({ ok: false, error }) as const
  );
  const watch = watchedOnTheChain(
    () =>
      seenLanded(o, mine).then(
        (landed) => (landed ? ('landed' as const) : null),
        () => 'failed' as const
      ),
    lookEveryMs
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (late: 'late') => void = () => undefined;
  const late = new Promise<'late'>((resolve) => {
    stopWatching = resolve;
    timer = setTimeout(() => resolve('late'), noAnswerAfterMs);
  });
  try {
    const first = await Promise.race([submitted, watch.answered, late]);
    if (typeof first === 'object') {
      if (first.ok && isEnded(first.answer)) return first.answer;
      if (await seenLanded(o, mine)) return { landed: true };
      if (first.ok)
        return o.chain === undefined ? { landed: true } : await finalisedAndSeen(watch.answered, noAnswerAfterMs);
      if (first.error instanceof MayStillLand || first.error instanceof FailedOnTheChain) throw first.error;
      const refusal = refusalOf(first.error);
      if (refusal !== null) return await refusedUnlessSeen(refusal, watch.answered, noAnswerAfterMs);
      if (o.chain === undefined) throw new MayStillLand(said(first.error), { cause: first.error });
    }
    const why = typeof first === 'object' && !first.ok ? whySending(first.error) : null;
    if (why !== null) {
      console.warn(`sending a call ended in an error, so the chain is watched a little longer: ${why}`);
      clearTimeout(timer);
      timer = setTimeout(() => stopWatching('late'), Math.min(WATCHED_AFTER_AN_ERROR_MS, noAnswerAfterMs));
    }
    const then = typeof first === 'object' ? await Promise.race([watch.answered, late]) : first;
    if (then === 'failed') throw new FailedOnTheChain();
    if (then === 'landed') return { landed: true };
    throw new MayStillLand(
      why === null
        ? 'the network has not said whether it took this call'
        : `the network does not show this call, and sending it ended in an error (${why})`
    );
  } finally {
    clearTimeout(timer);
    watch.stop();
  }
}

/** What the network said when it refused a transaction. */
export const networkSaid = (refusal: { readonly text: string }): string =>
  `the network did not take it (${refusal.text})`;
