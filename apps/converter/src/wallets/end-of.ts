/** How a conversion ended, with what may be offered next. */
import { allKept, AnotherUnfinished, isNotRead, type Place } from '../kept.js';
import type { Asked, ConversionEnd, EndState, Next } from './wallet.js';

/** An end, with nothing more to say of it unless `more` does. */
export const endOf = (
  state: EndState,
  why: ConversionEnd['why'],
  next: readonly Next[],
  more: Partial<Pick<ConversionEnd, 'landed' | 'says'>> = {}
): ConversionEnd => ({ state, why, next, landed: null, says: null, ...more });

/** Why a new payment was not begun, where this browser would not keep it: nothing was asked of any wallet. */
export async function notBegun(place: Place, cause: unknown): Promise<Asked> {
  if (cause instanceof AnotherUnfinished) {
    const kept = await allKept().catch(() => {
      /* The payment is refused all the same, only without naming the one that is there. */
      return null;
    });
    const open = kept?.unfinished.find(
      ({ wallet, way, token }) => wallet === place.wallet && way === place.way && token === place.token
    );
    /* The one that is there is what the person is told of, and what they can look for. */
    if (open !== undefined) return { conversion: open, end: endOf('another-open', 'unfinished-here', ['look']) };
  }
  return isNotRead(cause)
    ? { conversion: null, end: endOf('not-sent', 'record-not-read', []) }
    : { conversion: null, end: endOf('not-sent', 'not-saved', ['new']) };
}
