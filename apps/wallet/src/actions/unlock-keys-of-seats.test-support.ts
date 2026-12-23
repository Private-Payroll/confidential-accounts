/** The unlock keys a test company's seats hold: each seat signed its directory entry for a records key made from a fixed
 * secret, so its wallet must give that key. Loads nothing at run time, so any harness can mock with it before all else. */
import type { committeeKeyFor } from 'midnight-identity/profile/committee-key';
import type * as Unlock from 'midnight-identity/profile/unlock';

/** Each seat's fixed secret, by its committee key. */
export const keysOfSeats = new Map<string, Uint8Array>();

/** The unlock module giving a seat named above its own key, and any other wallet the key its identity gives. */
export const unlockAsSeated = (actual: typeof Unlock, committeeKeyOf: typeof committeeKeyFor) => ({
  ...actual,
  unlockKeyFor: (...[identity, ask]: Parameters<typeof actual.unlockKeyFor>) => {
    const seat = keysOfSeats.get(committeeKeyOf(identity, ask.company).value);
    return seat === undefined ? actual.unlockKeyFor(identity, ask) : Uint8Array.from(seat);
  }
});
